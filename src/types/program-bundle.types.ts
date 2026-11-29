import type { ModuleCellKind } from './module.types';

export type WellKnownSymbolName =
  | 'iterator'
  | 'asyncIterator'
  | 'toStringTag'
  | 'dispose'
  | 'asyncDispose';

export type EncodedValue =
  | { type: 'string'; value: string }
  | {
      type: 'number';
      value: number;
      special?: 'NaN' | 'Infinity' | '-Infinity' | '-0';
    }
  | { type: 'boolean'; value: boolean }
  | { type: 'null' }
  | { type: 'undefined' }
  | { type: 'array'; items: EncodedValue[] }
  | { type: 'object'; entries: Array<[string, EncodedValue]> }
  | { type: 'symbol'; name: WellKnownSymbolName };

export interface HostImport {
  source: string;
  exportName: string;
  importType: 'named' | 'default' | 'namespace';
}

export interface EncodedPosition {
  line: number;
  column: number;
}

export interface EncodedSourceLocation {
  source?: string | null;
  start: EncodedPosition;
  end: EncodedPosition;
}

export interface EncodedCapturedVar {
  name: string;
  localReg?: number;
  mutable: boolean;
  parentIndex: number;
  localIndex: number;
  isThis?: boolean;
}

export interface EncodedSourceMapEntry {
  ip: number;
  kind: 'declaration' | 'call' | 'throw' | 'return';
  name?: string;
  line: number;
  column: number;
}

export interface EncodedFieldInfo {
  name?: string;
  keyIndex?: number;
  keyReg?: number;
  flags: number;
}

export interface EncodedAccessorTemplate {
  name?: string;
  flags: number;
  keyReg: number;
  setter?: EncodedFunctionTemplate;
  getter?: EncodedFunctionTemplate;
}

export interface EncodedFunctionTemplate {
  name?: string;
  flags: number;
  keyReg: number;
  thisReg?: number;
  homeReg?: number;
  superReg?: number;
  staticReg?: number;
  maxRegs: number;
  numParams: number;
  hasRest: boolean;
  restIndex?: number;
  upvalueCount: number;
  capturedLocalsCount: number;
  capturedVars: EncodedCapturedVar[];
  source?: string;
  sourceMap?: EncodedSourceMapEntry[];
  /** Int32Array words encoded as base64. */
  code: string;
  functions: EncodedFunctionTemplate[];
  classes: EncodedClassTemplate[];
  loc?: EncodedSourceLocation | null;
}

export interface EncodedClassTemplate {
  name?: string;
  flags?: number;
  keyReg?: number;
  superClassReg?: number;
  innerName?: string;
  innerIndex?: number;
  upvalueCount: number;
  capturedLocalsCount: number;
  capturedVars: EncodedCapturedVar[];
  ctor: EncodedFunctionTemplate;
  init: EncodedFunctionTemplate;
  sinit: EncodedFunctionTemplate;
  methods: EncodedFunctionTemplate[];
  accessors: EncodedAccessorTemplate[];
  computedCount: number;
  fields: EncodedFieldInfo[];
  loc?: EncodedSourceLocation | null;
}

export interface EncodedModuleCellEntry {
  name: string;
  kind: ModuleCellKind;
  mutable: boolean;
}

export interface EncodedImportInfo {
  source: string;
  exportName: string;
  localName: string;
  importType: 'named' | 'default' | 'namespace';
  cellIndex?: number;
  isHost?: boolean;
}

export interface EncodedModuleTemplate {
  name: string;
  path: string;
  initFunction?: EncodedFunctionTemplate;
  exports?: Array<[string, number]>;
  functions?: EncodedFunctionTemplate[];
  imports?: EncodedImportInfo[];
  loc?: EncodedSourceLocation | null;
  moduleCellCount: number;
  moduleCellEntries: EncodedModuleCellEntry[];
  localNameToCellIdx: Array<[string, number]>;
  exportMap?: Array<[string, string]>;
}

export interface ProgramBundle {
  formatVersion: number;
  opcodesVersion: number;
  builtinsVersion: number;
  compilerVersion: string;
  path: string;
  sourceHash: string;
  requires: HostImport[];
  constants: EncodedValue[];
  template: EncodedModuleTemplate;
}
