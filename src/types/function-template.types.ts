import type { SourceLocation } from '../parser';
import { CapturedVar } from './captured-var.types';
import { ClassTemplate } from './class-template.types';
import { SourceMapEntry } from './source-map.types';

export interface FunctionTemplate {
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
  capturedVars: CapturedVar[];
  source?: string;
  sourceMap?: SourceMapEntry[];
  code: Int32Array;
  functions: FunctionTemplate[];
  classes: ClassTemplate[];
  loc?: SourceLocation;
}
