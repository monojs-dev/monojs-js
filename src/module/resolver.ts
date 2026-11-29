
export interface ModuleSource {
  code: string;
  path: string;
  isHost?: boolean;
}

export interface ModuleResolver {
  resolvePath(specifier: string, parentPath: string): string | null;
  getSource(path: string): string | null;
}

export class PathUtils {
  static normalize(pathStr: string): string {
    if (!pathStr) return '';

    const parts = pathStr.split('/');
    const result: string[] = [];

    const isAbsolute = pathStr.startsWith('/');

    for (const part of parts) {
      if (part === '' || part === '.') {
        continue;
      }

      if (part === '..') {
        if (result.length > 0 && result[result.length - 1] !== '..') {
          result.pop();
        } else if (!isAbsolute) {
          result.push('..');
        }
      } else {
        result.push(part);
      }
    }

    let normalized = result.join('/');

    if (isAbsolute) {
      normalized = '/' + normalized;
    }

    if (normalized === '' && pathStr === '.') {
      return '';
    }

    return normalized === '.' ? '' : normalized;
  }

  static join(...parts: any[]) {
    const joined = parts.join('/');

    const segments = joined.split('/');
    const result: string[] = [];

    for (const segment of segments) {
      if (segment === '' || segment === '.') {
        continue;
      }
      if (segment === '..') {
        if (result.length > 0 && result[result.length - 1] !== '..') {
          result.pop();
        } else {
          result.push('..');
        }
      } else {
        result.push(segment);
      }
    }

    let path = result.join('/');

    if (joined.startsWith('/')) {
      path = '/' + path;
    }

    return path || '.';
  }


  static resolveRelative(specifier: string, parentPath: string): string {
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      return specifier;
    }

    const lastSlash = parentPath.lastIndexOf('/');
    const dirname = lastSlash === -1 ? '.' : parentPath.slice(0, lastSlash);

    const joined = dirname === '.' ? specifier : `${dirname}/${specifier}`;

    return this.normalize(joined);
  }
}

export class VirtualModuleResolver implements ModuleResolver {
  private modules = new Map<string, string>();

  register(path: string, code: string): void {
    const normalizedPath = PathUtils.normalize(path);
    this.modules.set(normalizedPath, code);
  }


  private getCandidatePaths(specifier: string, parentPath: string): string[] {
    const resolvedPath = PathUtils.resolveRelative(specifier, parentPath);
    const normalizedPath = PathUtils.normalize(resolvedPath);

    const candidates = [normalizedPath];

    for (const ext of ['js', 'us']) {
      candidates.push(`${normalizedPath}.${ext}`);
      candidates.push(PathUtils.join(normalizedPath, `index.${ext}`));
    }

    return candidates;
  }


  resolvePath(specifier: string, parentPath: string): string | null {
    const candidates = this.getCandidatePaths(specifier, parentPath);

    for (const candidate of candidates) {
      if (this.modules.has(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  getSource(path: string): string | null {
    return this.modules.get(path) ?? null;
  }
}