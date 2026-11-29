import { Cell } from '.';
import { FunctionTemplate } from '../types/function-template.types';

interface ReturnCompletion {
  value: any;
  postLabel?: number;
}

interface JumpCompletion {
  targetIp: number;
  postLabel?: number;
}

export interface FunctionScope {
  template: FunctionTemplate;
  cells: Cell[];
  closure: Cell[];
}

export interface CallFrame {
  scope: FunctionScope | undefined;
  tryPtrAtEntry: number;
  currentIp: number;
  returnCompletion?: ReturnCompletion;
  jumpCompletion?: JumpCompletion;
  pendingError?: any;
  loopIterations?: number;
  deadline?: number;
}

export interface ExceptionHandler {
  hasFinally: boolean;
  hasCatch: boolean;
  catchIp: number;
  catchReg: number;
  finallyIp: number;
  base: number;
  frame?: CallFrame;
  maxRegs: number;
  inCatch: boolean;
  callPtr: number;
}
