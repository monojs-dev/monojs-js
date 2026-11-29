import type { SourceLocation } from '../parser/ast';
import { ClassTemplate } from './class-template.types';
import { FunctionTemplate } from './function-template.types';

export type ModuleCellKind = 'import' | 'local';

export interface ModuleCellEntry {
  name: string;
  kind: ModuleCellKind;
  mutable: boolean;
}

export interface ModuleTemplate {
  name: string;
  path: string;
  initFunction?: FunctionTemplate;
  exports?: Map<string, number>;
  functions?: FunctionTemplate[];
  imports?: ImportInfo[];
  loc?: SourceLocation | null;
  moduleCellCount: number;
  moduleCellEntries: ModuleCellEntry[];
  localNameToCellIdx: Map<string, number>;
  exportMap?: Map<string, string>;
}

export interface ImportInfo {
  source: string;
  exportName: string;
  localName: string;
  importType: 'named' | 'default' | 'namespace';
  cellIndex?: number;
  isHost?: boolean;
}

export interface ModuleBinding {
  type: 'host' | 'module' | 'namespace';
  hostId?: number;
  module?: CompiledModule;
  exportName?: string;
  sourceReg?: number;
  localReg?: number;
}

export interface LinkedModule {
  compiled: CompiledModule;
  imports: Map<string, ModuleBinding>;
  dependencies: Map<string, LinkedModule>;
}


export class CompiledModule {
  public readonly path: string;
  public readonly template: ModuleTemplate;
  public readonly dependencies: Map<string, CompiledModule>;

  constructor(template: ModuleTemplate) {

    this.path = template.path;
    this.dependencies = new Map();
    this.template = template;
  }
}

