import { Compiler, CompileContext, InstructionEmitter, Opcode } from '../codegen';
import { parse } from '../parser';
import { SourcePreprocessor, SourcePreprocessorManager } from '../source-preprocessors';
import { CompiledModule, ImportInfo } from '../types';
import { Runtime } from '../vm';
import { ModuleLoader } from './loader';
import { ModuleCellTable } from './cell-table';
import { ModuleRegistry } from './registry';

export class ModuleManager {
  private readonly compiledModules = new Map<string, CompiledModule>();
  private readonly sourcePreprocessors = new SourcePreprocessorManager();
  private readonly compiler: Compiler;

  constructor(
    private readonly loader: ModuleLoader,
    private readonly hostRegistry: ModuleRegistry,
    private readonly runtime: Runtime
  ) {
    this.compiler = new Compiler(runtime.getConstants());
  }

  useSourcePreprocessor(preprocessor: SourcePreprocessor): this {
    this.sourcePreprocessors.use(preprocessor);
    return this;
  }

  useSourcePreprocessors(preprocessors: SourcePreprocessor[]): this {
    for (const p of preprocessors) {
      this.sourcePreprocessors.use(p);
    }
    return this;
  }

  compileScript(code: string, path: string = '<eval>'): CompiledModule {
    const processedSource = this.sourcePreprocessors.process(code, {
      modulePath: path,
      compiler: this,
    });
    const program = parse(processedSource);

    const context = new CompileContext('module');
    const emitter = new InstructionEmitter();
    context.globals = this.runtime.globalScope;
    context.source = path;
    context.moduleCells = new ModuleCellTable();

    const resolvedImports = this.resolveImports(program.imports, path);
    for (const imp of resolvedImports) {
      imp.cellIndex = context.moduleCells.allocImport(imp.localName);
    }

    this.compiler.compileScript(program, context, emitter);

    const compiled = new CompiledModule({
      name: '<eval>',
      path,
      initFunction: {
        name: '<main>',
        maxRegs: context.allocator.getMaxRegs(),
        numParams: 0,
        hasRest: false,
        capturedVars: [],
        capturedLocalsCount: 0,
        upvalueCount: context.moduleCells.count(),
        source: path,
        sourceMap: emitter.getSourceMap(),
        code: emitter.finalize(),
        functions: context.functions,
        flags: 0,
        keyReg: -1,
        classes: context.classes,
      },
      exports: new Map(),
      functions: context.functions,
      imports: resolvedImports,

      moduleCellCount: context.moduleCells.count(),
      moduleCellEntries: [...context.moduleCells.cells],
      localNameToCellIdx: new Map(context.moduleCells.byName),
      exportMap: new Map(),
    });

    for (const imp of resolvedImports) {
      const depModule = this.compileModule(imp.source, path);
      compiled.dependencies.set(imp.source, depModule);
    }
    return compiled;
  }

  compileModule(specifier, parentPath = '<entry>'): CompiledModule {
    if (this.hostRegistry.has(specifier)) {
      return new CompiledModule({
        path: specifier,
        name: specifier,
        moduleCellCount: 0,
        moduleCellEntries: [],
        localNameToCellIdx: new Map(),
      });
    }

    const resolvedPath = this.loader.resolvePath(specifier, parentPath);
    const cached = this.compiledModules.get(resolvedPath);
    if (cached) return cached;

    const source = this.loader.loadModule(resolvedPath);
    const processedSource = this.sourcePreprocessors.process(source.code, {
      modulePath: resolvedPath,
      compiler: this,
    });
    const program = parse(processedSource);

    const context = new CompileContext('module');
    const emitter = new InstructionEmitter();
    context.globals = this.runtime.globalScope;
    context.source = source.path;
    context.moduleCells = new ModuleCellTable();

    const resolvedImports = this.resolveImports(program.imports, resolvedPath);
    for (const imp of resolvedImports) {
      imp.cellIndex = context.moduleCells.allocImport(imp.localName);
    }

    this.compiler.compileModuleBody(program, context, emitter);
    emitter.emit(Opcode.ReturnVoid);

    const moduleCellEntries = [...context.moduleCells.cells];
    const localNameToCellIdx = new Map(context.moduleCells.byName);
    const exportMap = this.compiler.getLastExportMap();

    const compiledModule = new CompiledModule({
      name: '<module>',
      path: resolvedPath,
      initFunction: {
        name: '<main>',
        maxRegs: context.allocator.getMaxRegs(),
        numParams: 0,
        hasRest: false,
        capturedVars: [],
        capturedLocalsCount: 0,
        upvalueCount: context.moduleCells.count(),
        source: resolvedPath,
        sourceMap: emitter.getSourceMap(),
        code: emitter.finalize(),
        functions: context.functions,
        flags: 0,
        keyReg: -1,
        classes: context.classes,
      },
      exports: new Map(),
      functions: context.functions,
      imports: resolvedImports,

      moduleCellCount: context.moduleCells.count(),
      moduleCellEntries,
      localNameToCellIdx,
      exportMap,
    });

    for (const imp of resolvedImports) {
      const depModule = this.compileModule(imp.source, resolvedPath);
      compiledModule.dependencies.set(imp.source, depModule);
    }

    this.compiledModules.set(resolvedPath, compiledModule);
    return compiledModule;
  }

  private resolveImports(imports: any[], parentPath: string): ImportInfo[] {
    const resolved: ImportInfo[] = [];

    for (const imp of imports) {
      const source = imp.source.value as string;
      const isHost = this.hostRegistry.has(source);

      for (const spec of imp.specifiers) {
        if (spec.type === 'ImportSpecifier') {
          const exportName =
            spec.imported.type === 'Identifier' ? spec.imported.name : String(spec.imported.value);

          resolved.push({
            source: isHost ? source : this.loader.resolvePath(source, parentPath),
            exportName,
            localName: spec.local.name,
            importType: 'named',
            isHost,
          });
        } else if (spec.type === 'ImportDefaultSpecifier') {
          resolved.push({
            source: isHost ? source : this.loader.resolvePath(source, parentPath),
            exportName: 'default',
            localName: spec.local.name,
            importType: 'default',
            isHost,
          });
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          resolved.push({
            source: isHost ? source : this.loader.resolvePath(source, parentPath),
            exportName: '*',
            localName: spec.local.name,
            importType: 'namespace',
            isHost,
          });
        }
      }
    }

    return resolved;
  }

  getCompiledModule(path: string): CompiledModule | undefined {
    return this.compiledModules.get(path);
  }

  registerCompiled(module: CompiledModule): void {
    this.compiledModules.set(module.path, module);
  }

  clearCompiled(): void {
    this.compiledModules.clear();
  }

  getAllModules(): Map<string, CompiledModule> {
    return this.compiledModules;
  }

  getLoader() {
    return this.loader;
  }
}
