import { CompileContext } from "../codegen";
import { SourceLocation } from "../parser";
import { CapturedVar } from "./captured-var.types";
import { FunctionTemplate } from "./function-template.types";

export const FL_STATIC = 1 << 0;
export const FL_PRIVATE = 1 << 1;
export const FL_PROTECTED = 1 << 2;
export const FL_PUBLIC = 1 << 3;
export const FL_FINAL = 1 << 4;
// export const FL_COMPUTED = 1 << 5;

export interface CapturedContext {
  outerClass: string;
  thisRegister: number;
  upvalueIndex: number;
}

export interface FieldInfo {
  name?: string
  keyIndex?: number;
  keyReg?: number;
  flags: number;
}

export interface AccessorTemplate {
  name?: string;
  flags: number;
  keyReg: number;
  setter?: FunctionTemplate;
  getter?: FunctionTemplate;
}

export interface ClassTemplate {
  name?: string;
  flags?: number;
  keyReg?: number;
  superClassReg?: number;
  innerName?: string;
  innerIndex?: number;
  upvalueCount: number;
  capturedLocalsCount: number;
  capturedVars: CapturedVar[];
  ctor: FunctionTemplate;
  init: FunctionTemplate;
  sinit: FunctionTemplate;
  methods: FunctionTemplate[];
  accessors: AccessorTemplate[];
  computedCount: number;
  fields: FieldInfo[];
  loc?: SourceLocation | null;
}

export interface AccessorInfo {
  getter: boolean
  setter: boolean
}

export interface ClassContext {
  name: string;
  innerName?: string;
  context?: CompileContext;
  fields: Map<string, FieldInfo>;
  methods: Set<string>;
  staticFields: Map<string, FieldInfo>;
  staticMethods: Set<string>;
  accessors: Map<string, AccessorInfo>;
  staticAccessors: Map<string, AccessorInfo>;
  superClassReg: number;
  get hasSuperClass(): boolean;
  hasField(name: string): boolean;
  hasMethod(name: string): boolean;
  hasStaticField(name: string): boolean;
  hasStaticMethod(name: string): boolean;
  hasGetter(name: string): boolean;
  hasSetter(name: string): boolean;
}
