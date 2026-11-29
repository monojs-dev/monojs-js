import { ModuleResolver, ModuleSource } from "./resolver";

export class ModuleLoader {
  private cache = new Map<string, ModuleSource>();

  constructor(private resolvers: ModuleResolver[]) { }

  resolvePath(specifier: string, parentPath: string): string {
    for (const resolver of this.resolvers) {
      const resolvedPath = resolver.resolvePath(specifier, parentPath);
      if (resolvedPath) {
        return resolvedPath;
      }
    }

    throw new Error(`Cannot resolve module '${specifier}' from '${parentPath}'`);
  }

  loadModule(path: string): ModuleSource {
    const cached = this.cache.get(path);
    if (cached) {
      return cached;
    }

    for (const resolver of this.resolvers) {
      const code = resolver.getSource(path);
      if (code !== null) {
        const source: ModuleSource = {
          code,
          path,
          isHost: false
        };
        this.cache.set(path, source);
        return source;
      }
    }

    throw new Error(`Cannot load module '${path}'`);
  }

  getCachedPath(path: string): ModuleSource | undefined {
    return this.cache.get(path);
  }

  clearCache(): void {
    this.cache.clear();
  }

  getResolvers() {
    return this.resolvers;
  }
}