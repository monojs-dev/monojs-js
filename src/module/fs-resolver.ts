import * as fs from 'fs';
import * as path from 'path';
import { ModuleResolver, PathUtils } from './resolver';

export class FsResolver implements ModuleResolver {
  constructor(private rootDir: string) { }

  resolvePath(specifier: string, parentPath: string): string | null {
    const candidates = this.getCandidatePaths(specifier, parentPath);

    for (const candidate of candidates) {
      if (this.fileExists(candidate)) {
        return path.relative(this.rootDir, candidate);
      }
    }

    return null;
  }

  getSource(relativePath: string): string | null {
    const fullPath = path.resolve(this.rootDir, relativePath);

    if (this.fileExists(fullPath)) {
      return fs.readFileSync(fullPath, 'utf-8');
    }

    return null;
  }

  private getCandidatePaths(specifier: string, parentPath: string): string[] {
    const resolvedPath = PathUtils.resolveRelative(specifier, parentPath);
    const fullPath = path.resolve(this.rootDir, resolvedPath);

    const candidates = [fullPath];

    for (const ext of ['js', 'us']) {
      candidates.push(`${fullPath}.${ext}`);
      candidates.push(path.join(fullPath, `index.${ext}`));
    }

    return candidates;
  }

  private fileExists(filePath: string): boolean {
    try {
      const stat = fs.statSync(filePath);
      return stat.isFile();
    } catch {
      return false;
    }
  }
}