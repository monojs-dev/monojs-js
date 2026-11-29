import { DEFAULT_MAX_CALL_DEPTH, DEFAULT_MAX_LOOPITERATIONS, Runtime } from './vm/runtime';
import { ModuleExecutor } from './vm/executor';
import {
  ModuleManager,
  ModuleLinker,
  ModuleEnvironment,
  ModuleResolver,
  VirtualModuleResolver,
  ModuleLoader,
  ModuleRegistry,
} from './module';
import { SourcePreprocessor } from './source-preprocessors';
import {
  ClassTemplate,
  CompiledModule,
  FunctionTemplate,
  ModuleTemplate,
  ProgramBundle,
} from './types';
import { disassemble, disassembleEnv } from './vm';
import { Opcode } from './codegen';
import { decodeBundle, encodeBundle } from './module/serializer';
import {
  BUILTINS_VERSION,
  COMPILER_VERSION,
  FORMAT_VERSION,
  OPCODES_VERSION,
} from './codegen/version';
import { InvalidBundleError, VersionMismatchError } from './errors';

export interface CompileBundleOptions {
  path: string;
  hostManifest?: Array<{ module: string; exports: string[] }>;
}

const KNOWN_OPCODES = new Set<number>();
for (const value of Object.values(Opcode)) {
  if (typeof value === 'number') KNOWN_OPCODES.add(value);
}

const RELATIVE_JUMPS = new Set<number>([
  Opcode.Jump,
  Opcode.JumpIfTrue,
  Opcode.JumpIfFalse,
  Opcode.JumpNullish,
  Opcode.JumpIfNullish,
  Opcode.JumpThrough,
  Opcode.ReturnThrough,
]);

// Opcodes whose first operand (`a`) is not a register: a module cell index, an
// upvalue index, a jump/completion field or a flag. The register bound check in
// `#verifyFunction` must not reject these.
const NON_REGISTER_A_OPS = new Set<number>([
  Opcode.SetUpval,
  Opcode.InitUpval,
  Opcode.SetCell,
  Opcode.InitCell,
  Opcode.Jump,
  Opcode.JumpIfTrue,
  Opcode.JumpIfFalse,
  Opcode.JumpNullish,
  Opcode.JumpIfNullish,
  Opcode.JumpThrough,
  Opcode.SetJumpCompletion,
  Opcode.Try,
  Opcode.PopTry,
  Opcode.EndTry,
  Opcode.Loop,
  Opcode.ReturnVoid,
  Opcode.ReturnThrough,
]);

function isConstantOpcode(op: number): boolean {
  return op >= Opcode.Addk && op <= Opcode.Ushrk;
}

export interface MonoJSOptions {
  resolver?: ModuleResolver;
  maxCallDepth?: number;
  maxLoopIterations?: number;
  maxExecutionMs?: number;
  printBytecode?: boolean;
  allowImportExpressions?: boolean;
}

export class MonoJS {
  #moduleManager: ModuleManager;
  #moduleLinker: ModuleLinker;
  #moduleExecutor: ModuleExecutor;
  #hostRegistry: ModuleRegistry;
  #runtime: Runtime;

  constructor(private readonly options: MonoJSOptions = {}) {
    this.#hostRegistry = new ModuleRegistry();
    this.#runtime = new Runtime(
      {
        allowImportExpressions: options.allowImportExpressions ?? false,
        maxCallDepth: options.maxCallDepth ?? DEFAULT_MAX_CALL_DEPTH,
        maxLoopIterations: options.maxLoopIterations ?? DEFAULT_MAX_LOOPITERATIONS,
        maxExecutionMs: options.maxExecutionMs,
      },
      (path: string) => this.run(path)
    );

    this.#moduleManager = new ModuleManager(
      new ModuleLoader([options.resolver || new VirtualModuleResolver()]),
      this.#hostRegistry,
      this.#runtime
    );
    this.#moduleLinker = new ModuleLinker(this.#hostRegistry);
    this.#moduleExecutor = new ModuleExecutor(this.#runtime, this.#moduleLinker);
  }

  useSourcePreprocessor(preprocessor: SourcePreprocessor): this {
    this.#moduleManager.useSourcePreprocessor(preprocessor);
    return this;
  }

  useSourcePreprocessors(preprocessors: SourcePreprocessor[]): this {
    this.#moduleManager.useSourcePreprocessors(preprocessors);
    return this;
  }

  registerHostModule(moduleName: string) {
    return this.#hostRegistry.registerModule(moduleName);
  }

  registerVirtualModule(path: string, code: string): void {
    const loader = this.#moduleManager.getLoader();

    for (const resolver of loader.getResolvers()) {
      if (resolver instanceof VirtualModuleResolver) {
        resolver.register(path, code);
        return;
      }
    }

    throw new Error('No VirtualModuleResolver configured');
  }

  compile(specifier: string, parentPath?: string) {
    return this.#moduleManager.compileModule(specifier, parentPath);
  }

  run(specifier: string, parentPath?: string): Record<string, any> {
    this.#runtime.init();

    const compiled = this.#moduleManager.compileModule(specifier, parentPath);
    const allModules = this.#moduleManager.getAllModules();

    const environments = this.#moduleLinker.linkAll(allModules, this.#runtime);

    if (this.options.printBytecode) {
      disassemble(environments, this.#runtime.getConstants());
    }

    const env = environments.get(compiled.path)!;

    return this.#moduleExecutor.executeEntry(env);
  }

  evaluate(code: string, path: string = '<eval>') {
    this.#runtime.init();

    const compiled = this.#moduleManager.compileScript(code, path);

    const env = this.#moduleLinker.link(compiled, this.#runtime);

    if (this.options.printBytecode) {
      disassembleEnv(env, this.#runtime.getConstants());
    }

    return this.#moduleExecutor.executeScript(env);
  }

  compileScript(code: string, path: string = '<eval>') {
    const compiled = this.#moduleManager.compileScript(code, path);

    return this.#moduleLinker.link(compiled, this.#runtime);
  }

  evalCompiled(env: ModuleEnvironment) {
    this.#runtime.init();

    return this.#moduleExecutor.executeScript(env);
  }

  runCompiled(compiledModule: CompiledModule): Record<string, any> {
    const env = this.#moduleLinker.link(compiledModule, this.#runtime);
    return this.#moduleExecutor.executeEntry(env);
  }

  compileBundle(source: string, opts: CompileBundleOptions): ProgramBundle {
    // compileBundle is a build operation that assumes a "clean" compilation:
    // drop modules already compiled by this instance and reset the constant pool
    // (setConstants mutates the array in place, so the Compiler keeps its reference).
    // Do not mix bundling with already-executed modules in the same instance.
    this.#moduleManager.clearCompiled();
    this.#runtime.setConstants([]);

    this.registerVirtualModule(opts.path, source);

    const compiled = this.compile(opts.path);
    const imports = compiled.template.imports ?? [];

    for (const imp of imports) {
      if (!imp.isHost) {
        throw new InvalidBundleError(
          `Cannot create a bundle for '${compiled.path}': non-host import '${imp.source}' is not supported`
        );
      }
    }

    if (opts.hostManifest) {
      const manifest = new Map(
        opts.hostManifest.map((entry) => [entry.module, new Set(entry.exports)])
      );

      for (const imp of imports) {
        const exported = manifest.get(imp.source);

        if (!exported) {
          throw new InvalidBundleError(
            `Host module '${imp.source}' required by '${compiled.path}' is missing from the host manifest`
          );
        }

        if (imp.importType !== 'namespace' && !exported.has(imp.exportName)) {
          throw new InvalidBundleError(
            `Host export '${imp.exportName}' of '${imp.source}' is missing from the host manifest`
          );
        }
      }
    }

    return encodeBundle({
      template: compiled.template,
      constants: this.#runtime.getConstants(),
      source,
    });
  }

  loadBundle(bundle: ProgramBundle): Record<string, any> {
    this.#assertBundleVersions(bundle);

    const decoded = decodeBundle(bundle);
    this.#verifyDecodedBundle(decoded.template, decoded.constants);

    this.#runtime.setConstants(decoded.constants);

    const compiled = new CompiledModule(decoded.template);
    this.#moduleManager.registerCompiled(compiled);

    this.#runtime.init();

    const env = this.#moduleLinker.link(compiled, this.#runtime);

    return this.#moduleExecutor.executeEntry(env);
  }

  verifyBundle(bundle: ProgramBundle): void {
    const decoded = decodeBundle(bundle);
    this.#verifyDecodedBundle(decoded.template, decoded.constants);
  }

  isCompiled(path: string): boolean {
    return this.#moduleManager.getCompiledModule(path) !== undefined;
  }

  dispose(): void {
    this.#moduleManager.clearCompiled();
    this.#moduleLinker.clear();
  }

  #assertBundleVersions(bundle: ProgramBundle): void {
    if (!bundle || typeof bundle !== 'object') {
      throw new InvalidBundleError('Bundle must be an object');
    }

    if (bundle.formatVersion !== FORMAT_VERSION) {
      throw new VersionMismatchError('formatVersion', FORMAT_VERSION, bundle.formatVersion);
    }
    if (bundle.opcodesVersion !== OPCODES_VERSION) {
      throw new VersionMismatchError('opcodesVersion', OPCODES_VERSION, bundle.opcodesVersion);
    }
    if (bundle.builtinsVersion !== BUILTINS_VERSION) {
      throw new VersionMismatchError('builtinsVersion', BUILTINS_VERSION, bundle.builtinsVersion);
    }
    if (bundle.compilerVersion !== COMPILER_VERSION) {
      throw new VersionMismatchError('compilerVersion', COMPILER_VERSION, bundle.compilerVersion);
    }
  }

  #verifyDecodedBundle(template: ModuleTemplate, constants: any[]): void {
    if (!template || typeof template !== 'object') {
      throw new InvalidBundleError('Bundle template is missing or invalid');
    }
    if (!template.initFunction) {
      throw new InvalidBundleError('Bundle template is missing an init function');
    }
    if (!Array.isArray(template.moduleCellEntries)) {
      throw new InvalidBundleError('Bundle template is missing module cell entries');
    }
    if (!(template.localNameToCellIdx instanceof Map)) {
      throw new InvalidBundleError('Bundle template is missing a local name mapping');
    }

    const constantCount = constants.length;

    this.#verifyFunction(template.initFunction, constantCount);

    for (const fn of template.functions ?? []) {
      this.#verifyFunction(fn, constantCount);
    }

    for (const imp of template.imports ?? []) {
      if (!imp.isHost) {
        throw new InvalidBundleError(
          `Bundle '${template.path}' contains an unsupported non-host import '${imp.source}'`
        );
      }
    }
  }

  #verifyFunction(fn: FunctionTemplate, constantCount: number): void {
    const code = fn.code;

    if (!(code instanceof Int32Array)) {
      throw new InvalidBundleError('Function code must be an Int32Array');
    }
    if (code.length % 5 !== 0) {
      throw new InvalidBundleError(`Function code length ${code.length} is not a multiple of 5`);
    }

    const instructionCount = code.length / 5;

    for (let ip = 0; ip < instructionCount; ip++) {
      const offset = ip * 5;
      const op = code[offset];

      if (!KNOWN_OPCODES.has(op)) {
        throw new InvalidBundleError(`Unknown opcode 0x${op.toString(16)} at ip ${ip}`);
      }

      const a = code[offset + 1];
      const b = code[offset + 2];
      const c = code[offset + 3];

      if (!NON_REGISTER_A_OPS.has(op) && (a < -1 || a > fn.maxRegs)) {
        throw new InvalidBundleError(
          `Opcode 0x${op.toString(16)} at ip ${ip} references register ${a} outside [0, ${fn.maxRegs}]`
        );
      }

      if (op === Opcode.LoadK || op === Opcode.Template) {
        this.#verifyConstantIndex(b, constantCount, ip);
      } else if (isConstantOpcode(op)) {
        this.#verifyConstantIndex(c, constantCount, ip);
      }

      if (RELATIVE_JUMPS.has(op)) {
        this.#verifyJumpTarget(ip, b, instructionCount);
      } else if (op === Opcode.Try) {
        if (a !== -1) this.#verifyJumpTarget(ip, b, instructionCount);
        if (c !== 0) this.#verifyJumpTarget(ip, c, instructionCount);
      }

      if (op === Opcode.SetCompletion) {
        this.#verifyAbsoluteTarget(c, instructionCount, ip);
      } else if (op === Opcode.SetJumpCompletion) {
        this.#verifyAbsoluteTarget(b, instructionCount, ip);
        this.#verifyAbsoluteTarget(c, instructionCount, ip);
      }
    }

    for (const sub of fn.functions ?? []) {
      this.#verifyFunction(sub, constantCount);
    }

    for (const klass of fn.classes ?? []) {
      this.#verifyClass(klass, constantCount);
    }
  }

  #verifyClass(klass: ClassTemplate, constantCount: number): void {
    this.#verifyFunction(klass.ctor, constantCount);
    this.#verifyFunction(klass.init, constantCount);
    this.#verifyFunction(klass.sinit, constantCount);

    for (const method of klass.methods ?? []) {
      this.#verifyFunction(method, constantCount);
    }

    for (const accessor of klass.accessors ?? []) {
      if (accessor.getter) this.#verifyFunction(accessor.getter, constantCount);
      if (accessor.setter) this.#verifyFunction(accessor.setter, constantCount);
    }
  }

  #verifyConstantIndex(index: number, constantCount: number, ip: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= constantCount) {
      throw new InvalidBundleError(
        `Opcode at ip ${ip} references constant ${index} outside the pool (${constantCount})`
      );
    }
  }

  // Best effort: jump offsets are relative and may legitimately point one past
  // the last instruction. Absolute completion targets are checked against the
  // instruction count so a corrupt bundle cannot resume outside the code array.
  #verifyJumpTarget(ip: number, offset: number, instructionCount: number): void {
    const target = ip + offset;

    if (!Number.isInteger(offset) || target < 0 || target > instructionCount) {
      throw new InvalidBundleError(`Jump at ip ${ip} targets out-of-range instruction ${target}`);
    }
  }

  #verifyAbsoluteTarget(index: number, instructionCount: number, ip: number): void {
    if (!Number.isInteger(index) || index < 0 || index > instructionCount) {
      throw new InvalidBundleError(`Opcode at ip ${ip} targets out-of-range instruction ${index}`);
    }
  }

  getModuleManager(): ModuleManager {
    return this.#moduleManager;
  }

  getModuleLinker(): ModuleLinker {
    return this.#moduleLinker;
  }
}

export { parse } from './parser';
export { Compiler } from './codegen';
export { ModuleManager, ModuleLinker, ModuleEnvironment, ModuleLoader } from './module';
export { Runtime, ModuleExecutor } from './vm';

export * from './types';
export * from './vm/disassembler';
