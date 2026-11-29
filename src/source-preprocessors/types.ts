export interface SourcePreprocessor {
  name: string;

  priority?: number;

  extensions?: string[];

  shouldProcess?(source: string, modulePath: string): boolean;

  process(source: string, context: SourcePreprocessContext): string;
}

export interface SourcePreprocessContext {
  modulePath: string;

  compiler?: any;

  [key: string]: any;
}