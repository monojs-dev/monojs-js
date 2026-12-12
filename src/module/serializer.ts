import type { SourceLocation } from '../parser';
import type {
  AccessorTemplate,
  CapturedVar,
  ClassTemplate,
  FieldInfo,
  FunctionTemplate,
  ImportInfo,
  ModuleCellEntry,
  ModuleTemplate,
  SourceMapEntry,
} from '../types';
import type {
  EncodedAccessorTemplate,
  EncodedCapturedVar,
  EncodedClassTemplate,
  EncodedFieldInfo,
  EncodedFunctionTemplate,
  EncodedImportInfo,
  EncodedModuleCellEntry,
  EncodedModuleTemplate,
  EncodedSourceLocation,
  EncodedSourceMapEntry,
  EncodedValue,
  ProgramBundle,
  WellKnownSymbolName,
} from '../types';
import { InvalidBundleError } from '../errors';
import {
  BUILTINS_VERSION,
  COMPILER_VERSION,
  FORMAT_VERSION,
  OPCODES_VERSION,
} from '../codegen/version';

export interface EncodeBundleInput {
  template: ModuleTemplate;
  constants: any[];
  source: string;
}

export interface DecodedBundle {
  template: ModuleTemplate;
  constants: any[];
}

// ---------------------------------------------------------------------------
// well-known symbols
// ---------------------------------------------------------------------------

const SYMBOLS: Record<WellKnownSymbolName, symbol | undefined> = {
  iterator: typeof Symbol !== 'undefined' ? Symbol.iterator : undefined,
  asyncIterator: typeof Symbol !== 'undefined' ? Symbol.asyncIterator : undefined,
  toStringTag: typeof Symbol !== 'undefined' ? Symbol.toStringTag : undefined,
  dispose: typeof Symbol !== 'undefined' ? (Symbol as any).dispose : undefined,
  asyncDispose: typeof Symbol !== 'undefined' ? (Symbol as any).asyncDispose : undefined,
};

const SYMBOL_NAMES = new Map<symbol, WellKnownSymbolName>();
for (const [name, sym] of Object.entries(SYMBOLS)) {
  if (sym) SYMBOL_NAMES.set(sym, name as WellKnownSymbolName);
}

// ---------------------------------------------------------------------------
// base64
// ---------------------------------------------------------------------------

function getNodeBuffer(): any {
  return typeof globalThis !== 'undefined' ? (globalThis as any).Buffer : undefined;
}

function bytesToBase64(bytes: Uint8Array): string {
  const BufferCtor = getNodeBuffer();
  if (BufferCtor) {
    return BufferCtor.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }

  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return (globalThis as any).btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const BufferCtor = getNodeBuffer();
  if (BufferCtor) {
    const buf = BufferCtor.from(base64, 'base64');
    const out = new Uint8Array(buf.length);
    out.set(buf);
    return out;
  }

  const binary = (globalThis as any).atob(base64) as string;
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function encodeCode(code: Int32Array): string {
  const bytes = new Uint8Array(code.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < code.length; i++) {
    view.setInt32(i * 4, code[i], true);
  }
  return bytesToBase64(bytes);
}

function decodeCode(base64: string): Int32Array {
  const bytes = base64ToBytes(base64);
  const count = Math.floor(bytes.length / 4);
  const out = new Int32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    out[i] = view.getInt32(i * 4, true);
  }
  return out;
}

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

function encodeValue(value: unknown): EncodedValue {
  switch (typeof value) {
    case 'string':
      return { type: 'string', value };
    case 'number':
      if (Number.isNaN(value)) return { type: 'number', value: 0, special: 'NaN' };
      if (value === Infinity) return { type: 'number', value: 0, special: 'Infinity' };
      if (value === -Infinity) return { type: 'number', value: 0, special: '-Infinity' };
      if (Object.is(value, -0)) return { type: 'number', value: 0, special: '-0' };
      return { type: 'number', value };
    case 'boolean':
      return { type: 'boolean', value };
    case 'undefined':
      return { type: 'undefined' };
    case 'symbol': {
      const name = SYMBOL_NAMES.get(value);
      if (!name) throw new Error(`Cannot encode constant symbol: ${String(value)}`);
      return { type: 'symbol', name };
    }
    case 'object': {
      if (value === null) return { type: 'null' };
      if (Array.isArray(value)) {
        return { type: 'array', items: value.map(encodeValue) };
      }
      const entries: Array<[string, EncodedValue]> = [];
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        entries.push([key, encodeValue(item)]);
      }
      return { type: 'object', entries };
    }
    default:
      throw new Error(`Cannot encode constant of type ${typeof value}`);
  }
}

function decodeValue(value: EncodedValue): any {
  switch (value.type) {
    case 'string':
      return value.value;
    case 'number':
      switch (value.special) {
        case 'NaN':
          return NaN;
        case 'Infinity':
          return Infinity;
        case '-Infinity':
          return -Infinity;
        case '-0':
          return -0;
        default:
          return value.value;
      }
    case 'boolean':
      return value.value;
    case 'null':
      return null;
    case 'undefined':
      return undefined;
    case 'array':
      return value.items.map(decodeValue);
    case 'object': {
      const obj: Record<string, any> = {};
      for (const [key, item] of value.entries) {
        obj[key] = decodeValue(item);
      }
      return obj;
    }
    case 'symbol': {
      const sym = SYMBOLS[value.name];
      if (!sym) throw new InvalidBundleError(`Unknown encoded symbol '${value.name}'`);
      return sym;
    }
    default:
      throw new InvalidBundleError(`Unknown encoded value type '${(value as any).type}'`);
  }
}

// ---------------------------------------------------------------------------
// template encoding
// ---------------------------------------------------------------------------

function encodeLoc(loc: SourceLocation): EncodedSourceLocation {
  return {
    source: loc.source,
    start: { line: loc.start.line, column: loc.start.column },
    end: { line: loc.end.line, column: loc.end.column },
  };
}

function decodeLoc(loc: EncodedSourceLocation): SourceLocation {
  return {
    source: loc.source,
    start: { line: loc.start.line, column: loc.start.column },
    end: { line: loc.end.line, column: loc.end.column },
  };
}

function encodeCapturedVar(v: CapturedVar): EncodedCapturedVar {
  return {
    name: v.name,
    localReg: v.localReg,
    mutable: v.mutable,
    parentIndex: v.parentIndex,
    localIndex: v.localIndex,
    isThis: v.isThis,
  };
}

function decodeCapturedVar(v: EncodedCapturedVar): CapturedVar {
  return {
    name: v.name,
    localReg: v.localReg,
    mutable: v.mutable,
    parentIndex: v.parentIndex,
    localIndex: v.localIndex,
    isThis: v.isThis,
  };
}

function encodeSourceMapEntry(e: SourceMapEntry): EncodedSourceMapEntry {
  return { ip: e.ip, kind: e.kind, name: e.name, line: e.line, column: e.column };
}

function decodeSourceMapEntry(e: EncodedSourceMapEntry): SourceMapEntry {
  return { ip: e.ip, kind: e.kind, name: e.name, line: e.line, column: e.column };
}

function encodeField(f: FieldInfo): EncodedFieldInfo {
  return { name: f.name, keyIndex: f.keyIndex, keyReg: f.keyReg, flags: f.flags };
}

function decodeField(f: EncodedFieldInfo): FieldInfo {
  return { name: f.name, keyIndex: f.keyIndex, keyReg: f.keyReg, flags: f.flags };
}

function encodeAccessor(a: AccessorTemplate): EncodedAccessorTemplate {
  return {
    name: a.name,
    flags: a.flags,
    keyReg: a.keyReg,
    setter: a.setter ? encodeFunction(a.setter) : undefined,
    getter: a.getter ? encodeFunction(a.getter) : undefined,
  };
}

function decodeAccessor(a: EncodedAccessorTemplate): AccessorTemplate {
  return {
    name: a.name,
    flags: a.flags,
    keyReg: a.keyReg,
    setter: a.setter ? decodeFunction(a.setter) : undefined,
    getter: a.getter ? decodeFunction(a.getter) : undefined,
  };
}

function encodeFunction(fn: FunctionTemplate): EncodedFunctionTemplate {
  return {
    name: fn.name,
    flags: fn.flags,
    keyReg: fn.keyReg,
    thisReg: fn.thisReg,
    homeReg: fn.homeReg,
    superReg: fn.superReg,
    staticReg: fn.staticReg,
    maxRegs: fn.maxRegs,
    numParams: fn.numParams,
    hasRest: fn.hasRest,
    restIndex: fn.restIndex,
    upvalueCount: fn.upvalueCount,
    capturedLocalsCount: fn.capturedLocalsCount,
    capturedVars: fn.capturedVars.map(encodeCapturedVar),
    source: fn.source,
    sourceMap: fn.sourceMap ? fn.sourceMap.map(encodeSourceMapEntry) : undefined,
    code: encodeCode(fn.code),
    functions: (fn.functions ?? []).map(encodeFunction),
    classes: (fn.classes ?? []).map(encodeClass),
    loc: fn.loc ? encodeLoc(fn.loc) : fn.loc,
  };
}

function decodeFunction(fn: EncodedFunctionTemplate): FunctionTemplate {
  return {
    name: fn.name,
    flags: fn.flags,
    keyReg: fn.keyReg,
    thisReg: fn.thisReg,
    homeReg: fn.homeReg,
    superReg: fn.superReg,
    staticReg: fn.staticReg,
    maxRegs: fn.maxRegs,
    numParams: fn.numParams,
    hasRest: fn.hasRest,
    restIndex: fn.restIndex,
    upvalueCount: fn.upvalueCount,
    capturedLocalsCount: fn.capturedLocalsCount,
    capturedVars: fn.capturedVars.map(decodeCapturedVar),
    source: fn.source,
    sourceMap: fn.sourceMap ? fn.sourceMap.map(decodeSourceMapEntry) : undefined,
    code: decodeCode(fn.code),
    functions: (fn.functions ?? []).map(decodeFunction),
    classes: (fn.classes ?? []).map(decodeClass),
    loc: fn.loc === null ? undefined : fn.loc ? decodeLoc(fn.loc) : undefined,
  };
}

function encodeClass(k: ClassTemplate): EncodedClassTemplate {
  return {
    name: k.name,
    flags: k.flags,
    keyReg: k.keyReg,
    superClassReg: k.superClassReg,
    innerName: k.innerName,
    innerIndex: k.innerIndex,
    upvalueCount: k.upvalueCount,
    capturedLocalsCount: k.capturedLocalsCount,
    capturedVars: k.capturedVars.map(encodeCapturedVar),
    ctor: encodeFunction(k.ctor),
    init: encodeFunction(k.init),
    sinit: encodeFunction(k.sinit),
    methods: (k.methods ?? []).map(encodeFunction),
    accessors: (k.accessors ?? []).map(encodeAccessor),
    computedCount: k.computedCount,
    fields: (k.fields ?? []).map(encodeField),
    loc: k.loc ? encodeLoc(k.loc) : k.loc,
  };
}

function decodeClass(k: EncodedClassTemplate): ClassTemplate {
  return {
    name: k.name,
    flags: k.flags,
    keyReg: k.keyReg,
    superClassReg: k.superClassReg,
    innerName: k.innerName,
    innerIndex: k.innerIndex,
    upvalueCount: k.upvalueCount,
    capturedLocalsCount: k.capturedLocalsCount,
    capturedVars: k.capturedVars.map(decodeCapturedVar),
    ctor: decodeFunction(k.ctor),
    init: decodeFunction(k.init),
    sinit: decodeFunction(k.sinit),
    methods: (k.methods ?? []).map(decodeFunction),
    accessors: (k.accessors ?? []).map(decodeAccessor),
    computedCount: k.computedCount,
    fields: (k.fields ?? []).map(decodeField),
    loc: k.loc === null ? null : k.loc ? decodeLoc(k.loc) : undefined,
  };
}

function encodeImport(imp: ImportInfo): EncodedImportInfo {
  return {
    source: imp.source,
    exportName: imp.exportName,
    localName: imp.localName,
    importType: imp.importType,
    cellIndex: imp.cellIndex,
    isHost: imp.isHost,
  };
}

function decodeImport(imp: EncodedImportInfo): ImportInfo {
  return {
    source: imp.source,
    exportName: imp.exportName,
    localName: imp.localName,
    importType: imp.importType,
    cellIndex: imp.cellIndex,
    isHost: imp.isHost,
  };
}

function encodeCellEntry(e: ModuleCellEntry): EncodedModuleCellEntry {
  return { name: e.name, kind: e.kind, mutable: e.mutable };
}

function decodeCellEntry(e: EncodedModuleCellEntry): ModuleCellEntry {
  return { name: e.name, kind: e.kind, mutable: e.mutable };
}

function encodeTemplate(t: ModuleTemplate): EncodedModuleTemplate {
  return {
    name: t.name,
    path: t.path,
    initFunction: t.initFunction ? encodeFunction(t.initFunction) : undefined,
    exports: t.exports ? [...t.exports.entries()] : undefined,
    functions: t.functions ? t.functions.map(encodeFunction) : undefined,
    imports: t.imports ? t.imports.map(encodeImport) : undefined,
    loc: t.loc ? encodeLoc(t.loc) : t.loc,
    moduleCellCount: t.moduleCellCount,
    moduleCellEntries: t.moduleCellEntries.map(encodeCellEntry),
    localNameToCellIdx: [...t.localNameToCellIdx.entries()],
    exportMap: t.exportMap ? [...t.exportMap.entries()] : undefined,
  };
}

function decodeTemplate(t: EncodedModuleTemplate): ModuleTemplate {
  return {
    name: t.name,
    path: t.path,
    initFunction: t.initFunction ? decodeFunction(t.initFunction) : undefined,
    exports: t.exports ? new Map(t.exports) : undefined,
    functions: t.functions ? t.functions.map(decodeFunction) : undefined,
    imports: t.imports ? t.imports.map(decodeImport) : undefined,
    loc: t.loc === null ? null : t.loc ? decodeLoc(t.loc) : undefined,
    moduleCellCount: t.moduleCellCount,
    moduleCellEntries: t.moduleCellEntries.map(decodeCellEntry),
    localNameToCellIdx: new Map(t.localNameToCellIdx),
    exportMap: t.exportMap ? new Map(t.exportMap) : undefined,
  };
}

// ---------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------

export function hashSource(source: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function encodeBundle(input: EncodeBundleInput): ProgramBundle {
  const { template, constants, source } = input;

  return {
    formatVersion: FORMAT_VERSION,
    opcodesVersion: OPCODES_VERSION,
    builtinsVersion: BUILTINS_VERSION,
    compilerVersion: COMPILER_VERSION,
    path: template.path,
    sourceHash: hashSource(source),
    requires: (template.imports ?? [])
      .filter((imp) => imp.isHost === true)
      .map((imp) => ({
        source: imp.source,
        exportName: imp.exportName,
        importType: imp.importType,
      })),
    constants: constants.map(encodeValue),
    template: encodeTemplate(template),
  };
}

export function decodeBundle(bundle: ProgramBundle): DecodedBundle {
  if (!bundle || typeof bundle !== 'object') {
    throw new InvalidBundleError('Bundle must be an object');
  }
  if (!bundle.template) {
    throw new InvalidBundleError('Bundle is missing a template');
  }
  if (!Array.isArray(bundle.constants)) {
    throw new InvalidBundleError('Bundle constants must be an array');
  }

  try {
    return {
      template: decodeTemplate(bundle.template),
      constants: bundle.constants.map(decodeValue),
    };
  } catch (err) {
    if (err instanceof InvalidBundleError) throw err;
    throw new InvalidBundleError(`Malformed bundle: ${(err as Error).message}`);
  }
}
