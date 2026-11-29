import { RegisterAllocator } from './allocator';
import type { FunctionTemplate } from '../types/function-template.types';
import type { CapturedVar } from '../types/captured-var.types';
import { ClassContext, ClassTemplate, ImportInfo } from '../types';
import { ModuleCellTable } from '../module/cell-table';
import { GlobalScope } from '../vm/global-scope';

interface ActiveForOf {
  iteratorReg: number;
  finallyDepth: number;
}

export class CompileContext {
  mode: 'module' | 'function' | 'class' | 'method' | 'static_method' | 'static_block';
  allocator: RegisterAllocator;
  classes: ClassTemplate[];
  functions: FunctionTemplate[];
  imports: Map<string, ImportInfo>;
  classContext?: ClassContext;
  capturedVars: CapturedVar[];
  source?: string;

  moduleCells?: ModuleCellTable | null = null;
  globals: GlobalScope | undefined;

  capturedLocals: Map<string, { idx: number; mutable: boolean; initialized?: boolean }>;
  capturedLocalsCount: number; // N
  upvalueCount: number; // N + M

  inTopLevel: boolean = false;

  inFinally: boolean = false;
  activeFinally: Array<{ finallyLabel: string; tryIp: number; depth: number }> = [];
  activeForOf: Array<{ iteratorReg: number; depth: number }> = [];
  exitDepth: number = 0;

  isAsync?: boolean = false;
  isAwaitable?: boolean = false;
  inAssignment?: boolean = false;

  parent?: CompileContext;

  constructor(mode: CompileContext['mode'], numParams: number = 0, parent?: CompileContext) {
    this.mode = mode;
    this.parent = parent;
    this.allocator = new RegisterAllocator(numParams);
    this.classes = [];
    this.functions = [];
    this.imports = parent?.imports || new Map();
    this.capturedVars = [];
    this.source = parent?.source;
    this.capturedLocals = new Map();
    this.capturedLocalsCount = 0;
    this.upvalueCount = 0;
    this.moduleCells = parent?.moduleCells;
    this.globals = parent?.globals;
    this.isAsync = parent?.isAsync ?? false;
    this.isAwaitable = parent?.isAwaitable ?? false;
    this.inAssignment = parent?.inAssignment ?? false;
  }

  addFunction(fn: FunctionTemplate): number {
    this.functions.push(fn);
    return this.functions.length - 1;
  }

  addClass(template: ClassTemplate): number {
    const id = this.classes.length;
    this.classes.push(template);
    return id;
  }
}
