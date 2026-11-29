import { SourcePreprocessor, SourcePreprocessContext } from './types';

export class SourcePreprocessorManager {
  private preprocessors: SourcePreprocessor[] = [];

  use(preprocessor: SourcePreprocessor): this {
    if (this.preprocessors.some(p => p.name === preprocessor.name)) {
      throw new Error(`Source preprocessor "${preprocessor.name}" already registered`);
    }

    this.preprocessors.push(preprocessor);
    this.preprocessors.sort((a, b) =>
      (a.priority ?? 100) - (b.priority ?? 100)
    );

    return this;
  }

  remove(name: string): this {
    this.preprocessors = this.preprocessors.filter(p => p.name !== name);
    return this;
  }

  has(name: string): boolean {
    return this.preprocessors.some(p => p.name === name);
  }

  process(source: string, context: SourcePreprocessContext): string {
    let currentSource = source;

    for (const preprocessor of this.preprocessors) {
      if (preprocessor.extensions &&
        !preprocessor.extensions.includes(getExtension(context.modulePath))) {
        continue;
      }

      if (preprocessor.shouldProcess &&
        !preprocessor.shouldProcess(currentSource, context.modulePath)) {
        continue;
      }

      currentSource = preprocessor.process(currentSource, context);
    }

    return currentSource;
  }

  list(): string[] {
    return this.preprocessors.map(p => p.name);
  }
}

function getExtension(modulePath: string): string {
  const match = modulePath.match(/\.[^.]+$/);
  return match ? match[0] : '';
}