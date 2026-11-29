import { CompiledModule } from "../types";
import { ModuleEnvironment } from "./environment";
import { Cell, makeCell, Runtime } from "../vm";
import { ModuleRegistry } from "./registry";

export class ModuleLinker {
  private environments = new Map<string, ModuleEnvironment>();

  constructor(private hostRegistry: ModuleRegistry) { }

  link(compiled: CompiledModule, rt: Runtime): ModuleEnvironment {
    let env: ModuleEnvironment | undefined
    if ((env = this.environments.get(compiled.path)) !== undefined) {
      return env;
    }

    env = new ModuleEnvironment(compiled, this.hostRegistry);
    this.environments.set(compiled.path, env);


    env.status = 'linking';
    env.initCells()

    for (const imp of compiled.template.imports!) {
      if (imp.isHost) {
        const value = this.hostRegistry.get(imp.source, imp.exportName)
        env.cells[imp.cellIndex!] = makeCell(value, true, false)
        continue;
      }

      const depCompiled = compiled.dependencies.get(imp.source);
      if (depCompiled === undefined) {
        throw new Error(`Module "${imp.source}" not found in dependencies of '${compiled.path}'`)
      }
      const depEnv = this.link(depCompiled, rt);

      if (imp.importType === 'namespace') {
        env.cells[imp.cellIndex!] = new Cell(depEnv.getNamespace(), true, false);
      } else {
        const sourceCell = depEnv.resolveExport(imp.exportName);
        env.cells[imp.cellIndex!] = sourceCell;
      }
    }

    env.initMain(rt)
    env.status = 'linked';
    return env;
  }

  linkAll(compiledModules: Map<string, CompiledModule>, rt: Runtime): Map<string, ModuleEnvironment> {
    for (const compiled of compiledModules.values()) {
      this.link(compiled, rt);
    }
    return this.environments;
  }

  getEnvironment(path: string): ModuleEnvironment | undefined {
    return this.environments.get(path);
  }

  getAllEnvironments(): Map<string, ModuleEnvironment> {
    return this.environments;
  }

  clear(): void {
    this.environments.clear();
  }
}