import { ModuleEnvironment, ModuleLinker } from '../module';
import { Runtime } from './runtime';

export class ModuleExecutor {

  constructor(private runtime: Runtime, private linker: ModuleLinker) { }

  executeModule(env: ModuleEnvironment): void {
    if (env.isEvaluated() || env.isEvaluating()) return;

    env.markEvaluating();

    for (const imp of env.compiled.template.imports!) {
      const depCompiled = env.compiled.dependencies.get(imp.source);
      if (!depCompiled) continue;
      const depEnv = this.linker.getEnvironment(depCompiled.path);
      if (depEnv) this.executeModule(depEnv);
    }

    const template = env.compiled.template.initFunction;
    env.main()
    // this.runtime.execute(template!, env.cells, []);

    env.markEvaluated();
  }

  executeScript(env: ModuleEnvironment): any {
    // if (env.isEvaluated() || env.isEvaluating()) return;

    // env.markEvaluating();

    for (const imp of env.compiled.template.imports!) {
      const depCompiled = env.compiled.dependencies.get(imp.source);
      if (!depCompiled) continue;
      const depEnv = this.linker.getEnvironment(depCompiled.path);
      if (depEnv) this.executeModule(depEnv);
    }

    const template = env.compiled.template.initFunction;
    const result = env.main();
    // const result = this.runtime.execute(template!, [], []);

    // env.markEvaluated();
    return result
  }

  executeEntry(env: ModuleEnvironment): Record<string, any> {
    this.executeModule(env);
    return env.getNamespace();
  }
}