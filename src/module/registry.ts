import { Type } from "../types";

export class ModuleBuilder {
  constructor(
    private readonly registry: ModuleRegistry,
    private readonly moduleName: string
  ) { }

  function(name: string, fn: Function): this {
    this.registry.set(this.moduleName, name, fn);
    return this;
  }

  class(name: string, fn: Function | Type): this {
    this.registry.set(this.moduleName, name, fn);
    return this;
  }

  sym(name: string, sym: any): this {
    this.registry.set(this.moduleName, name, sym);
    return this;
  }
}

export class ModuleRegistry {
  private modules = new Map<string, Map<string, any>>()

  registerModule(moduleName: string): ModuleBuilder {
    return new ModuleBuilder(this, moduleName);
  }

  set(moduleName: string, entryName: string, value: any) {
    let hostModule = this.modules.get(moduleName);
    if (hostModule === undefined) {
      this.modules.set(moduleName, hostModule = new Map())
    }

    hostModule.set(entryName, value)
  }

  get(moduleName: string, entryName: string): any {
    return this.modules.get(moduleName)?.get(entryName)
  }

  has(moduleName: string): boolean {
    return this.modules.has(moduleName)
  }
} 