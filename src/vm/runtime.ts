import { Opcode } from '../codegen';
import { RuntimeError } from '../errors';
import {
  ClassTemplate,
  FL_STATIC,
  FunctionTemplate,
  RuntimeOptions,
  SourceMapEntry,
} from '../types';
import { initBuiltin } from './builtin';
import { installGuestFunctionToStringGuard, markGuestFunction } from './guest-function';
import { CallFrame, ExceptionHandler, FunctionScope } from './call-frame';
import { Cell, makeCell } from './cell';
import { GlobalScope } from './global-scope';

const INITIAL_REGS_CAPACITY = 32 * 1024;
export const DEFAULT_TRY_CATCH_DEPTH = 2_000;
export const DEFAULT_MAX_CALL_DEPTH = 5_000;
export const DEFAULT_MAX_LOOPITERATIONS = 10_000_000;

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'eval',
  'prototype',
  'constructor',
  'caller',
  'callee',
  'arguments',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

function isForbiddenKey(key: unknown): key is string {
  return typeof key === 'string' && FORBIDDEN_KEYS.has(key);
}

const obj_has_spread = Symbol('[[Spread]]');
const initialize_fields = Symbol('[[InitializeFields]]');
const function_scope = Symbol('[[Scope]]');

export class Runtime {
  public regs: any[];
  public r_ptr: number = 0;

  public c_stack: CallFrame[];
  public c_ptr: number = 0;

  /** try/catch  */
  public t_stack: ExceptionHandler[];
  public t_ptr: number = 0;

  private maxLoopIterations: number;
  private maxCallDepth: number;
  private allowImportExpressions: boolean;
  private maxExecutionMs: number;

  private constants: any[];

  private _globalScope = new GlobalScope();

  private buf = new ArrayBuffer(8);
  private u32 = new Uint32Array(this.buf);
  private f64 = new Float64Array(this.buf);

  private emptyArray = [];

  constructor(
    options: RuntimeOptions = {
      allowImportExpressions: false,
      maxCallDepth: DEFAULT_MAX_CALL_DEPTH,
      maxLoopIterations: DEFAULT_MAX_LOOPITERATIONS,
    },
    public readonly importHandler: (path: string) => any
  ) {
    this.allowImportExpressions = options.allowImportExpressions;
    this.maxCallDepth = options.maxCallDepth ?? DEFAULT_MAX_CALL_DEPTH;
    this.maxLoopIterations = options.maxLoopIterations ?? DEFAULT_MAX_LOOPITERATIONS;
    this.maxExecutionMs = options.maxExecutionMs ?? 0;

    this.constants = [];

    this.init();
    initBuiltin(this._globalScope);
    installGuestFunctionToStringGuard();
  }

  get globalScope() {
    return this._globalScope;
  }

  init() {
    this.regs = new Array(INITIAL_REGS_CAPACITY);
    this.r_ptr = 0;

    this.c_stack = Array.from({ length: this.maxCallDepth ?? DEFAULT_MAX_CALL_DEPTH }, () => ({
      currentIp: -1,
      scope: undefined,
      tryPtrAtEntry: -1,
      returnCompletion: undefined,
      jumpCompletion: undefined,
      pendingError: undefined,
      loopIterations: 0,
      deadline: 0,
    }));
    this.c_ptr = 0;

    this.t_stack = Array.from({ length: DEFAULT_TRY_CATCH_DEPTH }, () => ({
      catchIp: 0,
      catchReg: 0,
      finallyIp: 0,
      hasCatch: false,
      hasFinally: false,
      inCatch: false,
      base: -1,
      maxRegs: -1,
      callPtr: -1,
    }));
    this.t_ptr = 0;
  }

  getConstants(): any[] {
    return this.constants;
  }

  setConstants(list: any[]): void {
    this.constants.length = 0;
    this.constants.push(...list);
  }

  allocate(size: number): number {
    const base = this.r_ptr;
    this.r_ptr += size;

    if (this.r_ptr >= this.regs.length) {
      this.regs.length = this.regs.length * 2;
    }

    return base;
  }

  deallocate(base: number, size: number): void {
    this.r_ptr = base;
  }

  getReg(index: number): any {
    return this.regs[index];
  }

  setReg(index: number, value: any): void {
    this.regs[index] = value;
  }

  captureStackTrace(error: any): string {
    const lines: string[] = [`Error: ${error?.message || String(error)}`];

    for (let i = this.c_ptr - 1; i >= 0; i--) {
      const frame = this.c_stack[i];

      const pos = this.getSourcePosition(frame, frame.currentIp);

      if (pos) {
        lines.push(
          `    at ${frame.scope!.template!.name || '<anonymous>'} (${frame.scope!.template!.source || '<unknown>'}:${pos.line}:${pos.column})`
        );
      } else {
        lines.push(
          `    at ${frame.scope!.template!.name || '<anonymous>'} (${frame.scope!.template!.source || '<unknown>'})`
        );
      }
    }

    return lines.join('\n');
  }

  private getSourcePosition(frame: CallFrame, ip: number): { line: number; column: number } | null {
    const sourceMap = frame.scope!.template!.sourceMap;
    if (!sourceMap || sourceMap.length === 0) return null;

    let closest: SourceMapEntry | null = null;

    for (const entry of sourceMap) {
      if (entry.ip <= ip) {
        closest = entry;
      } else {
        break;
      }
    }

    return closest ? { line: closest.line, column: closest.column } : null;
  }

  unwindStack(frame: CallFrame, ip: number, error: any): ExceptionHandler {
    let stackTrace: string;

    const descriptor = {
      value: error.stackTrace,
      enumerable: true,
      writable: true,
      configurable: true,
    };

    Object.defineProperty(error, 'stack', descriptor);
    Object.defineProperty(error, 'stackTrace', { ...descriptor, enumerable: false });

    while (this.t_ptr > 0) {
      const handler = this.t_stack[--this.t_ptr];
      if (handler.callPtr === this.c_ptr) {
        this.regs[handler.base + handler.catchReg] = error;
        return handler;
      }
    }

    throw error;
  }

  private findEnclosingHandler(): ExceptionHandler | null {
    for (let i = this.t_ptr - 1; i >= 0; i--) {
      const h = this.t_stack[i];
      if (h.callPtr === this.c_ptr) return h;
    }
    return null;
  }

  private invoke(scope: FunctionScope, klass: any) {
    const regs = this.regs;

    if (this.c_ptr + 1 >= this.maxCallDepth) {
      throw new RuntimeError('Maximum call stack size exceeded');
    }

    const frame = this.c_stack[this.c_ptr];
    frame.tryPtrAtEntry = this.t_ptr;
    frame.scope = scope;
    this.c_ptr++;

    const base = this.r_ptr;
    this.r_ptr += scope.template.maxRegs;

    if (this.r_ptr >= this.regs.length) {
      this.regs.length = this.regs.length * 2;
    }

    if (scope.template.homeReg! >= 0) {
      regs[base + scope.template.homeReg!] = Object.getPrototypeOf(klass);
    }

    if (scope.template.superReg! >= 0) {
      regs[base + scope.template.superReg!] = Object.getPrototypeOf(klass);
    }

    if (scope.template.staticReg! >= 0) {
      regs[base + scope.template.staticReg!] = Object.getPrototypeOf(klass);
    }

    let upvalues: any[];
    if (scope.template.capturedLocalsCount === 0) {
      upvalues = scope.closure;
    } else {
      upvalues = new Array(scope.template.upvalueCount);
      for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
        upvalues[i] = new Cell(undefined, false, true);
      }
      for (let i = 0; i < scope.template.capturedVars.length; i++) {
        const capture = scope.template.capturedVars[i];
        upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
      }
    }

    return this.execute(scope, upvalues, frame, base, 0);
  }

  private execute(
    scope: FunctionScope,
    upvalues: Cell[],
    frame: CallFrame,
    base: number,
    ip: number
  ) {
    const regs = this.regs;
    const constants = this.constants;

    const code = scope.template.code;

    if (ip === 0) {
      frame.loopIterations = 0;
      frame.deadline = this.maxExecutionMs > 0 ? Date.now() + this.maxExecutionMs : 0;
    }
    let deadlineCheck = 0;

    while (true) {
      const offset = ip * 5;
      const op = code[offset];

      if (frame.deadline && (++deadlineCheck & 1023) === 0 && Date.now() > frame.deadline) {
        throw new RuntimeError('Maximum execution time exceeded');
      }
      const ra = code[offset + 1];
      const rb = code[offset + 2];
      const rc = code[offset + 3];

      const r1 = base + ra;
      const r2 = base + rb;
      const r3 = base + rc;

      switch (op) {
        case Opcode.Mov:
          regs[r1] = regs[r2];
          ip++;
          continue;

        case Opcode.LoadK:
          regs[r1] = constants[rb];
          ip++;
          continue;

        case Opcode.LoadBool:
          regs[r1] = rb !== 0;
          ip++;
          continue;

        case Opcode.LoadUndef:
          regs[r1] = undefined;
          ip++;
          continue;

        case Opcode.LoadHole:
          regs[r1] = undefined;
          ip++;
          continue;

        case Opcode.LoadNull:
          regs[r1] = null;
          ip++;
          continue;

        case Opcode.LoadGlobal:
          regs[r1] = this._globalScope.values[rb];
          ip++;
          continue;

        case Opcode.LoadInt:
          regs[r1] = rb;
          ip++;
          continue;

        case Opcode.LoadFloat:
          this.u32[0] = rb;
          this.u32[1] = rc;
          regs[r1] = this.f64[0];
          ip++;
          continue;

        case Opcode.GetUpval: {
          const cell = upvalues[rb];
          if (!cell.initialized) {
            throw new RuntimeError('Cannot access before initialization');
          }
          regs[r1] = cell.value;
          ip++;
          continue;
        }

        case Opcode.SetUpval: {
          const cell = upvalues[ra];
          if (!cell.mutable) {
            throw new RuntimeError('Assignment to constant variable');
          }
          if (!cell.initialized) {
            throw new RuntimeError('Cannot access before initialization');
          }
          cell.value = regs[r2];
          ip++;
          continue;
        }

        case Opcode.InitUpval: {
          const cell = upvalues[ra];
          // A captured binding is (re)initialised once per scope entry. Loop
          // bodies and async resumption can legitimately re-run the same
          // declaration with a fresh binding, so a second `InitUpval` must
          // overwrite rather than throw (previously crashed valid programs with
          // a misleading "Variable already initialized").
          cell.value = regs[r2];
          cell.initialized = true;
          ip++;
          continue;
        }

        case Opcode.GetCell: {
          const cell = scope.cells[rb];
          if (!cell.initialized) {
            throw new RuntimeError('Cannot access before initialization');
          }
          regs[r1] = cell.value;
          ip++;
          continue;
        }

        case Opcode.SetCell: {
          const cell = scope.cells[ra];
          if (!cell.mutable) {
            throw new RuntimeError('Assignment to constant variable');
          }
          if (!cell.initialized) {
            throw new RuntimeError('Cannot access before initialization');
          }
          cell.value = regs[r2];
          ip++;
          continue;
        }

        case Opcode.InitCell: {
          const cell = scope.cells[ra];
          // See `InitUpval`: re-initialisation of an existing cell is legal
          // (loop scope / async resumption) and overwrites the binding.
          cell.value = regs[r2];
          cell.initialized = true;
          ip++;
          continue;
        }

        // ============ Arithmetic Int32 Const ============
        case Opcode.Addi:
          regs[r1] = regs[r2] + rc;
          ip++;
          continue;

        case Opcode.Subi:
          regs[r1] = regs[r2] - rc;
          ip++;
          continue;

        case Opcode.Muli:
          regs[r1] = regs[r2] * rc;
          ip++;
          continue;

        case Opcode.Divi:
          regs[r1] = regs[r2] / rc;
          ip++;
          continue;

        case Opcode.Modi:
          regs[r1] = regs[r2] % rc;
          ip++;
          continue;

        case Opcode.Powi:
          regs[r1] = regs[r2] ** rc;
          ip++;
          continue;

        case Opcode.Eqi:
          regs[r1] = regs[r2] == rc;
          ip++;
          continue;

        case Opcode.Neqi:
          regs[r1] = regs[r2] != rc;
          ip++;
          continue;

        case Opcode.Eqsi:
          regs[r1] = regs[r2] === rc;
          ip++;
          continue;

        case Opcode.Neqsi:
          regs[r1] = regs[r2] !== rc;
          ip++;
          continue;

        case Opcode.Lti:
          regs[r1] = regs[r2] < rc;
          ip++;
          continue;

        case Opcode.Lei:
          regs[r1] = regs[r2] <= rc;
          ip++;
          continue;

        case Opcode.Gti:
          regs[r1] = regs[r2] > rc;
          ip++;
          continue;

        case Opcode.Gei:
          regs[r1] = regs[r2] >= rc;
          ip++;
          continue;

        case Opcode.Andi:
          regs[r1] = regs[r2] & rc;
          ip++;
          continue;

        case Opcode.Ori:
          regs[r1] = regs[r2] | rc;
          ip++;
          continue;

        case Opcode.Xori:
          regs[r1] = regs[r2] ^ rc;
          ip++;
          continue;

        case Opcode.Shli:
          regs[r1] = regs[r2] << rc;
          ip++;
          continue;

        case Opcode.Shri:
          regs[r1] = regs[r2] >> rc;
          ip++;
          continue;

        case Opcode.Ushri:
          regs[r1] = regs[r2] >>> rc;
          ip++;
          continue;

        // ============ Arithmetic ============
        case Opcode.Add:
          regs[r1] = regs[r2] + regs[r3];
          ip++;
          continue;

        case Opcode.Sub:
          regs[r1] = regs[r2] - regs[r3];
          ip++;
          continue;

        case Opcode.Mul:
          regs[r1] = regs[r2] * regs[r3];
          ip++;
          continue;

        case Opcode.Div:
          regs[r1] = regs[r2] / regs[r3];
          ip++;
          continue;

        case Opcode.Mod:
          regs[r1] = regs[r2] % regs[r3];
          ip++;
          continue;

        case Opcode.Pow:
          regs[r1] = regs[r2] ** regs[r3];
          ip++;
          continue;

        case Opcode.And:
          regs[r1] = regs[r2] & regs[r3];
          ip++;
          continue;

        case Opcode.Or:
          regs[r1] = regs[r2] | regs[r3];
          ip++;
          continue;

        case Opcode.Xor:
          regs[r1] = regs[r2] ^ regs[r3];
          ip++;
          continue;

        case Opcode.Shl:
          regs[r1] = regs[r2] << regs[r3];
          ip++;
          continue;

        case Opcode.Shr:
          regs[r1] = regs[r2] >> regs[r3];
          ip++;
          continue;

        case Opcode.Ushr:
          regs[r1] = regs[r2] >>> regs[r3];
          ip++;
          continue;

        case Opcode.Eq:
          regs[r1] = regs[r2] == regs[r3];
          ip++;
          continue;

        case Opcode.Neq:
          regs[r1] = regs[r2] != regs[r3];
          ip++;
          continue;

        case Opcode.Eqs:
          regs[r1] = regs[r2] === regs[r3];
          ip++;
          continue;

        case Opcode.Neqs:
          regs[r1] = regs[r2] !== regs[r3];
          ip++;
          continue;

        case Opcode.Lt:
          regs[r1] = regs[r2] < regs[r3];
          ip++;
          continue;

        case Opcode.Le:
          regs[r1] = regs[r2] <= regs[r3];
          ip++;
          continue;

        case Opcode.Gt:
          regs[r1] = regs[r2] > regs[r3];
          ip++;
          continue;

        case Opcode.Ge:
          regs[r1] = regs[r2] >= regs[r3];
          ip++;
          continue;

        // ============ Arithmetr3 with constant ============
        case Opcode.Addk:
          regs[r1] = regs[r2] + constants[rc];
          ip++;
          continue;

        case Opcode.Subk:
          regs[r1] = regs[r2] - constants[rc];
          ip++;
          continue;

        case Opcode.Mulk:
          regs[r1] = regs[r2] * constants[rc];
          ip++;
          continue;

        case Opcode.Divk:
          regs[r1] = regs[r2] / constants[rc];
          ip++;
          continue;

        case Opcode.Modk:
          regs[r1] = regs[r2] % constants[rc];
          ip++;
          continue;

        case Opcode.Powk:
          regs[r1] = regs[r2] ** constants[rc];
          ip++;
          continue;

        case Opcode.Andk:
          regs[r1] = regs[r2] & constants[rc];
          ip++;
          continue;

        case Opcode.Ork:
          regs[r1] = regs[r2] | constants[rc];
          ip++;
          continue;

        case Opcode.Xork:
          regs[r1] = regs[r2] ^ constants[rc];
          ip++;
          continue;

        case Opcode.Shlk:
          regs[r1] = regs[r2] << constants[rc];
          ip++;
          continue;

        case Opcode.Shrk:
          regs[r1] = regs[r2] >> constants[rc];
          ip++;
          continue;

        case Opcode.Ushrk:
          regs[r1] = regs[r2] >>> constants[rc];
          ip++;
          continue;

        case Opcode.Eqk:
          regs[r1] = regs[r2] == constants[rc];
          ip++;
          continue;

        case Opcode.Eqsk:
          regs[r1] = regs[r2] === constants[rc];
          ip++;
          continue;

        case Opcode.Neqk:
          regs[r1] = regs[r2] != constants[rc];
          ip++;
          continue;

        case Opcode.Neqsk:
          regs[r1] = regs[r2] !== constants[rc];
          ip++;
          continue;

        case Opcode.Ltk:
          regs[r1] = regs[r2] < constants[rc];
          ip++;
          continue;

        case Opcode.Lek:
          regs[r1] = regs[r2] <= constants[rc];
          ip++;
          continue;

        case Opcode.Gtk:
          regs[r1] = regs[r2] > constants[rc];
          ip++;
          continue;

        case Opcode.Gek:
          regs[r1] = regs[r2] >= constants[rc];
          ip++;
          continue;

        // ============ Jumps ============
        case Opcode.Jump:
          ip += rb;
          continue;

        case Opcode.JumpIfTrue: {
          if (regs[r1]) {
            ip += rb;
          } else {
            ip++;
          }
          continue;
        }

        case Opcode.JumpIfFalse: {
          // ip = ip + (!regs[r1] && rb || 1)
          if (!regs[r1]) {
            ip += rb;
          } else {
            ip++;
          }
          continue;
        }

        case Opcode.JumpNullish: {
          const val = regs[r1];
          if (val !== null && val !== undefined) {
            ip += rb;
          } else {
            ip++;
          }
          continue;
        }

        case Opcode.JumpIfNullish:
          const val = regs[r1];
          if (val === null || val === undefined) {
            ip += rb;
          } else {
            ip++;
          }
          continue;

        case Opcode.JumpThrough: {
          ip = ip + rb;
          continue;
        }

        case Opcode.SetCompletion: {
          const value = regs[r1];
          const postLabel = rc;
          frame.returnCompletion = { value, postLabel };
          ip++;
          continue;
        }

        case Opcode.SetJumpCompletion: {
          const targetIp = rb;
          const postLabel = rc;
          frame.jumpCompletion = { targetIp, postLabel };
          ip++;
          continue;
        }

        case Opcode.Reserved2:
        case Opcode.Reserved3:
        case Opcode.Reserved4:
        case Opcode.Reserved5:
        case Opcode.Reserved6:
        case Opcode.Reserved7:
        case Opcode.Reserved8:
        case Opcode.Reserved9:
        case Opcode.Reserved10:
          ip++;
          continue;

        case Opcode.CreateClosure: {
          const template = scope.template.functions[rb];
          const closure = this.createClosure(template, upvalues);

          let fn: Function | undefined;
          if (rc === 1) {
            if (template.hasRest) {
              fn = this.createRestMethod(Object, { template, closure, cells: scope.cells });
            } else {
              fn = this.createMethod(Object, { template, closure, cells: scope.cells });
            }
          } else {
            if (template.hasRest) {
              fn = this.createRestFunction({ template, closure, cells: scope.cells });
            } else {
              if (template.numParams === 1) {
                fn = this.createFunction1({ template, closure, cells: scope.cells });
              } else {
                fn = this.createFunction({ template, closure, cells: scope.cells });
              }
            }
          }
          if (template.name) {
            Object.defineProperty(fn, 'name', { value: template.name });
          }

          if (template.capturedVars) {
            for (const capture of template.capturedVars) {
              if (capture.name === template.name) {
                const cell = upvalues[capture.localIndex];
                if (cell) {
                  cell.value = fn;
                  cell.initialized = false;
                  cell.mutable = false;
                }
              }
            }
          }

          regs[r1] = fn;
          ip++;
          continue;
        }

        case Opcode.DefineClass: {
          const classTemplate = scope.template.classes[rb];

          let closure = this.createClosure(classTemplate.ctor, upvalues);
          const constructor = this.createConstructor(classTemplate.name, {
            template: classTemplate.ctor,
            closure,
            cells: scope.cells,
          });

          constructor.prototype = { constructor };

          // const innerNameCell = classTemplate.innerIndex !== undefined
          //   ? makeCell(constructor, true, false)
          //   : undefined;

          const classClosure = this.createClassClosure(classTemplate, constructor, upvalues);

          closure = this.createClosure(classTemplate.init, classClosure);
          for (const field of classTemplate.fields) {
            if (field.keyReg && field.keyReg !== -1 && (field.flags & FL_STATIC) === 0) {
              const computedValue = regs[base + field.keyReg];
              closure[field.keyIndex!] = makeCell(computedValue, true, false);
            }
          }

          const init = this.createMethod(constructor.prototype, {
            template: classTemplate.init,
            closure,
            cells: scope.cells,
          });
          Object.defineProperty(init, 'name', { value: classTemplate.init.name });
          constructor[initialize_fields] = init;

          for (let i = 0; i < classTemplate.methods.length; i++) {
            const template = classTemplate.methods[i];
            let name: string;
            if (template.keyReg === -1) {
              name = template.name!;
            } else {
              name = regs[base + template.keyReg];
            }

            closure = this.createClosure(template, classClosure);

            let target = constructor.prototype;
            if ((template.flags & FL_STATIC) !== 0) {
              target = constructor;
            }
            const method = template.hasRest
              ? this.createRestMethod(target, { template, closure, cells: scope.cells })
              : this.createMethod(target, { template, closure, cells: scope.cells });
            Object.defineProperty(method, 'name', { value: name });
            Object.defineProperty(target, name, {
              value: method,
            });
          }

          for (let i = 0; i < classTemplate.accessors.length; i++) {
            const {
              keyReg,
              name: accessorName,
              setter,
              getter,
              flags,
            } = classTemplate.accessors[i];

            let name: string;
            if (keyReg === -1) {
              name = accessorName!;
            } else {
              name = regs[base + keyReg!];
            }

            let target = constructor.prototype;
            if ((flags & FL_STATIC) !== 0) {
              target = constructor;
            }

            let descriptor = Object.getOwnPropertyDescriptor(target, name);
            if (descriptor === undefined) {
              descriptor = { configurable: true };
            }

            if (getter) {
              closure = this.createClosure(getter, classClosure);
              // if (innerNameCell) {
              //   const innerCapture = accessorTemplate.getter.capturedVars.find(
              //     cv => cv.name === classTemplate.innerName
              //   );
              //   if (innerCapture) {
              //     __upvalues[innerCapture.localIndex] = innerNameCell;
              //   }
              // }

              const get = this.createGetter(target, {
                template: getter,
                closure,
                cells: scope.cells,
              });
              Object.defineProperty(get, 'name', { value: name });
              descriptor.get = get;
            }
            if (setter) {
              closure = this.createClosure(setter, classClosure);
              // if (innerNameCell) {
              //   const innerCapture = accessorTemplate.setter.capturedVars.find(
              //     cv => cv.name === classTemplate.innerName
              //   );
              //   if (innerCapture) {
              //     upvalues[innerCapture.localIndex] = innerNameCell;
              //   }
              // }

              const set = this.createSetter(target, {
                template: setter,
                closure,
                cells: scope.cells,
              });
              Object.defineProperty(set, 'name', { value: name });
              descriptor.set = set;
            }

            Object.defineProperty(target, name, descriptor);
          }

          if (rc !== -1) {
            const superClass = regs[r3];
            Object.setPrototypeOf(constructor, superClass);
            Object.setPrototypeOf(constructor.prototype, superClass.prototype);
          }

          closure = this.createClosure(classTemplate.sinit, classClosure);
          for (const field of classTemplate.fields) {
            if (field.keyReg && field.keyReg !== -1 && (field.flags & FL_STATIC) !== 0) {
              const computedValue = regs[base + field.keyReg];
              closure[field.keyIndex!] = makeCell(computedValue, true, false);
            }
          }
          this.invoke({ template: classTemplate.sinit, closure, cells: scope.cells }, constructor);

          regs[r1] = constructor;
          ip++;
          continue;
        }

        case Opcode.InitializeFields: {
          const thisObj = regs[r1];
          const ctor = regs[r2];
          ctor[initialize_fields].apply(thisObj);
          ip++;
          continue;
        }

        case Opcode.Call1: {
          const callee = regs[r2];
          frame.currentIp = ip;
          let result: any;
          try {
            result = callee(regs[r1 + 1]);
          } catch (error) {
            if (error instanceof RuntimeError) {
              throw error;
            }
            const handler = this.unwindStack(frame, ip, error);

            if (handler) {
              ip = handler.catchIp;
              base = handler.base;
              regs[base + handler.catchReg] = error;
              continue;
            }

            throw error;
          }

          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.Call: {
          const callee = regs[r2];
          frame.currentIp = ip;
          let result: any;
          try {
            const args = new Array(rc);
            for (let i = 0; i < rc; i++) {
              args[i] = regs[r1 + i + 1];
            }

            result = callee.apply(undefined, args);
          } catch (error) {
            if (error instanceof RuntimeError) {
              throw error;
            }
            const handler = this.unwindStack(frame, ip, error);

            if (handler) {
              ip = handler.catchIp;
              base = handler.base;
              regs[base + handler.catchReg] = error;
              continue;
            }

            throw error;
          }

          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.CallWithSpread: {
          const callee = regs[r2];
          frame.currentIp = ip;
          let result: any;
          try {
            const args: any[] = [];
            for (let i = 0; i < rc; i++) {
              const arg = regs[r1 + i + 1];
              if (arg?.[obj_has_spread]) {
                for (let j = 0; j < arg.length; j++) {
                  args[args.length] = arg[j];
                }
              } else {
                args[args.length] = arg;
              }
            }

            result = callee.apply(undefined, args);
          } catch (error) {
            if (error instanceof RuntimeError) {
              throw error;
            }
            const handler = this.unwindStack(frame, ip, error);

            if (handler) {
              ip = handler.catchIp;
              base = handler.base;
              regs[base + handler.catchReg] = error;
              continue;
            }

            throw error;
          }

          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.CallNamedMethod: {
          const obj = regs[r1 + rc + 1];
          const methodKey = constants[rb];
          frame.currentIp = ip;

          let result: any;
          try {
            const args: any[] = [];
            for (let i = 0; i < rc; i++) {
              const arg = regs[r1 + i + 1];
              if (arg?.[obj_has_spread]) {
                for (let j = 0; j < arg.length; j++) {
                  args[args.length] = arg[j];
                }
              } else {
                args[args.length] = arg;
              }
            }

            result = obj[methodKey].apply(obj, args);
          } catch (error) {
            if (error instanceof RuntimeError) {
              throw error;
            }

            const handler = this.unwindStack(frame, ip, error);

            if (handler) {
              ip = handler.catchIp;
              base = handler.base;
              regs[base + handler.catchReg] = error;
              continue;
            }

            throw error;
          }

          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.CallKeyedMethod: {
          const obj = regs[r1 + 1 + rc];
          const methodKey = regs[r2];
          frame.currentIp = ip;

          let result: any;
          try {
            const args = new Array(rc);
            for (let i = 0; i < rc; i++) {
              const arg = regs[r1 + i + 1];
              if (arg?.[obj_has_spread]) {
                args.push(...arg);
              } else {
                args[i] = arg;
              }
            }

            result = obj[methodKey].apply(obj, args);
          } catch (error) {
            if (error instanceof RuntimeError) {
              throw error;
            }

            const handler = this.unwindStack(frame, ip, error);

            if (handler) {
              ip = handler.catchIp;
              base = handler.base;
              regs[base + handler.catchReg] = error;
              continue;
            }

            throw error;
          }

          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.CallSuperNamedMethod: {
          const proto = regs[r1 + rc + 1];
          const methodKey = constants[rb];
          frame.currentIp = ip;

          let result: any;
          try {
            const args: any[] = [];
            for (let i = 0; i < rc; i++) {
              const arg = regs[r1 + i + 1];
              if (arg?.[obj_has_spread]) {
                for (let j = 0; j < arg.length; j++) {
                  args[args.length] = arg[j];
                }
              } else {
                args[args.length] = arg;
              }
            }

            let thisObj: any;
            if (scope.template.thisReg! >= 0) {
              thisObj = regs[base + scope.template.thisReg!];
            } else if (scope.template.staticReg! >= 0) {
              thisObj = regs[base + scope.template.staticReg!]; // static — класс B
            } else {
              throw new RuntimeError('super called outside of method');
            }

            result = proto[methodKey].apply(thisObj, args);
          } catch (error) {
            if (error instanceof RuntimeError) {
              throw error;
            }

            const handler = this.unwindStack(frame, ip, error);

            if (handler) {
              ip = handler.catchIp;
              base = handler.base;
              regs[base + handler.catchReg] = error;
              continue;
            }

            throw error;
          }

          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.CallSuperKeyedMethod: {
          const proto = regs[r1 + rc + 1];
          const methodKey = regs[r2];
          frame.currentIp = ip;

          let result: any;
          try {
            const args: any[] = [];
            for (let i = 0; i < rc; i++) {
              const arg = regs[r1 + i + 1];
              if (arg?.[obj_has_spread]) {
                for (let j = 0; j < arg.length; j++) {
                  args[args.length] = arg[j];
                }
              } else {
                args[args.length] = arg;
              }
            }

            let thisObj: any;
            if (scope.template.thisReg! >= 0) {
              thisObj = regs[base + scope.template.thisReg!];
            } else if (scope.template.staticReg! >= 0) {
              thisObj = regs[base + scope.template.staticReg!]; // static — класс B
            } else {
              throw new RuntimeError('super called outside of method');
            }

            result = proto[methodKey].apply(thisObj, args);
          } catch (error) {
            if (error instanceof RuntimeError) {
              throw error;
            }

            const handler = this.unwindStack(frame, ip, error);

            if (handler) {
              ip = handler.catchIp;
              base = handler.base;
              regs[base + handler.catchReg] = error;
              continue;
            }

            throw error;
          }

          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.CallSuper: {
          const proto = regs[r1 + 1 + rc];
          const thisObj = regs[r2];
          frame.currentIp = ip;

          const args: any[] = [];
          for (let i = 0; i < rc; i++) {
            const arg = regs[r1 + i + 1];
            if (arg?.[obj_has_spread]) {
              for (let j = 0; j < arg.length; j++) {
                args[args.length] = arg[j];
              }
            } else {
              args[args.length] = arg;
            }
          }

          proto.constructor.apply(thisObj, args);

          ip++;
          continue;
        }

        case Opcode.Return: {
          const result = regs[r1];
          this.c_ptr--;
          this.r_ptr = base;
          this.t_ptr = frame.tryPtrAtEntry;
          return result;
        }

        case Opcode.ReturnVoid: {
          this.c_ptr--;
          this.r_ptr = base;
          this.t_ptr = frame.tryPtrAtEntry;
          return undefined;
        }

        case Opcode.ReturnThrough: {
          ip = ip + rb;
          continue;
        }

        case Opcode.NewArray:
          const arr: any[] = [];
          for (let i = 0; i < rc; i++) {
            const elm = regs[r2 + i];

            if (elm != null && elm[obj_has_spread]) {
              arr.push(...elm);
              // Don't leak the spread marker onto the (reused) source array.
              delete (elm as any)[obj_has_spread];
            } else {
              arr.push(elm);
            }
          }
          regs[r1] = arr;
          ip++;
          continue;

        case Opcode.NewObject: {
          let obj = {};

          for (let i = 0; i < rc; i += 2) {
            const key = regs[r2 + i];
            const value = regs[r2 + i + 1];

            if (typeof key === 'object' && key?.[obj_has_spread]) {
              obj = Object.assign(obj, key);
              // Don't leak the spread marker onto either side: the result object
              // and the (reused) source object must stay clean.
              delete (obj as any)[obj_has_spread];
              delete (key as any)[obj_has_spread];
            } else {
              obj[key] = value;
            }
          }

          regs[r1] = obj;
          ip++;
          continue;
        }

        case Opcode.NewObjectWithoutProp: {
          const source = regs[r2 + rc + 1];
          let obj = {};

          const keys: any[] = new Array(rc);
          for (let i = 0; i < rc; i++) {
            keys[i] = regs[r2 + i];
          }

          for (const key of Reflect.ownKeys(source)) {
            if (!keys.includes(key)) {
              obj[key] = source[key];
            }
          }

          regs[r1] = obj;
          ip++;
          continue;
        }

        case Opcode.NewInstance: {
          const klass = regs[r2];
          // const args = new Array(rc);
          // for (let i = 0; i < rc; i++) {
          //   args[i] = regs[r1 + i + 1];
          // }

          const args: any[] = [];
          for (let i = 0; i < rc; i++) {
            const arg = regs[r1 + i + 1];
            if (arg?.[obj_has_spread]) {
              for (let j = 0; j < arg.length; j++) {
                args[args.length] = arg[j];
              }
            } else {
              args[args.length] = arg;
            }
          }

          regs[r1] = new klass(...args);
          ip++;
          continue;
        }

        case Opcode.GetNamedProp: {
          const obj = regs[r2];
          const key = constants![rc];
          if (typeof key === 'string' && FORBIDDEN_KEYS.has(key)) {
            throw new RuntimeError(`"${key}" is not allowed`);
          }
          regs[r1] = obj[key];
          ip++;
          continue;
        }

        case Opcode.SetNamedProp: {
          const obj = regs[r1];
          const key = constants![rb];
          if (typeof key === 'string' && FORBIDDEN_KEYS.has(key)) {
            throw new RuntimeError(`"${key}" is not allowed`);
          }
          obj[key] = regs[r3];
          ip++;
          continue;
        }

        case Opcode.HasNamedProp: {
          const key = constants[rc];
          if (isForbiddenKey(key)) {
            throw new RuntimeError(`\`${key}\` is not allowed`);
          }
          regs[r1] = key in regs[r2];
          ip++;
          continue;
        }

        case Opcode.DelNamedProp: {
          const obj = regs[r2];
          const key: string = constants[rc];
          if (isForbiddenKey(key)) {
            throw new RuntimeError(`\`${key}\` is not allowed`);
          }
          regs[r1] = delete obj?.[key];
          ip++;
          continue;
        }

        case Opcode.GetKeyedProp: {
          const idx = regs[r3];
          if (typeof idx === 'string' && FORBIDDEN_KEYS.has(idx)) {
            throw new RuntimeError(`${idx} is not allowed`);
          }
          regs[r1] = regs[r2][idx];
          ip++;
          continue;
        }

        case Opcode.SetKeyedProp: {
          const obj = regs[r1];
          const k = regs[r2];
          if (typeof k === 'string' && FORBIDDEN_KEYS.has(k)) {
            throw new RuntimeError(`${k} is not allowed`);
          }
          obj[k] = regs[r3];
          ip++;
          continue;
        }

        case Opcode.DelKeyedProp: {
          const obj = regs[r2];
          const key = regs[r3];
          if (isForbiddenKey(key)) {
            throw new RuntimeError(`\`${key}\` is not allowed`);
          }
          regs[r1] = delete obj?.[key];
          ip++;
          continue;
        }

        case Opcode.HasKeyedProp: {
          const key = regs[r3];
          if (isForbiddenKey(key)) {
            throw new RuntimeError(`\`${key}\` is not allowed`);
          }
          regs[r1] = key in regs[r2];
          ip++;
          continue;
        }

        case Opcode.SetKeyedPropImm: {
          const obj = regs[r1];
          obj[rb] = regs[r3];
          ip++;
          continue;
        }

        case Opcode.GetKeyedPropImm: {
          const obj = regs[r2];
          regs[r1] = obj[rc];
          ip++;
          continue;
        }

        case Opcode.HasKeyedPropImm: {
          if (isForbiddenKey(rc)) {
            throw new RuntimeError(`\`${rc}\` is not allowed`);
          }
          regs[r1] = rc in regs[r2];
          ip++;
          continue;
        }

        case Opcode.DelKeyedPropImm: {
          const obj = regs[r2];
          if (isForbiddenKey(rc)) {
            throw new RuntimeError(`\`${rc}\` is not allowed`);
          }
          regs[r1] = delete obj?.[rc];
          ip++;
          continue;
        }

        case Opcode.Throw: {
          const error = regs[r1];
          frame.currentIp = ip;
          if (error instanceof RuntimeError) {
            throw error;
          }

          let errorObj = error;
          if (
            typeof error === 'string' ||
            typeof error === 'number' ||
            typeof error === 'boolean'
          ) {
            errorObj = new Error(String(error));
            // Сохраняем оригинал
            errorObj.originalValue = error;
          } else if (error === null || error === undefined) {
            errorObj = new Error(String(error));
            errorObj.originalValue = error;
          }

          if (!errorObj.stackTrace) {
            const stackTrace = this.captureStackTrace(error);

            Object.defineProperty(errorObj, 'stackTrace', {
              value: stackTrace,
              enumerable: false,
              writable: true,
              configurable: true,
            });
          }
          const handler = this.findEnclosingHandler();
          if (handler) {
            if (handler.hasCatch && !handler.inCatch) {
              handler.inCatch = true;
              regs[handler.base + handler.catchReg] = errorObj;
              ip = handler.catchIp;
              base = handler.base;
              continue;
            }
            if (handler.hasFinally) {
              frame.pendingError = errorObj;
              ip = handler.finallyIp;
              base = handler.base;
              continue;
            }
          }

          this.c_ptr--;
          this.r_ptr = base;
          this.t_ptr = frame.tryPtrAtEntry;
          throw errorObj;
        }

        case Opcode.Try: {
          const handler = this.t_stack[this.t_ptr];
          handler.catchReg = ra;
          handler.catchIp = ip + rb;
          handler.finallyIp = rc === 0 ? 0 : ip + rc;
          handler.hasCatch = ra !== -1;
          handler.hasFinally = rc !== 0;
          handler.inCatch = false;
          handler.base = base;
          handler.frame = frame;
          handler.callPtr = this.c_ptr;
          this.t_ptr++;
          ip++;
          continue;
        }

        case Opcode.EndTry: {
          this.t_ptr--;
          if (frame.returnCompletion) {
            const completion = frame.returnCompletion;
            frame.returnCompletion = undefined;

            const outer = this.findEnclosingHandler();
            if (outer && outer.hasFinally) {
              frame.returnCompletion = completion;
              ip = outer.finallyIp;
              base = outer.base;
              continue;
            }

            if (completion.postLabel !== undefined) {
              frame.returnCompletion = { value: completion.value };
              ip = completion.postLabel;
              continue;
            }

            const result = completion.value;
            this.c_ptr--;
            this.r_ptr = base;
            this.t_ptr = frame.tryPtrAtEntry;
            return result;
          }

          if (frame.jumpCompletion) {
            const completion = frame.jumpCompletion;
            frame.jumpCompletion = undefined;

            const outer = this.findEnclosingHandler();
            if (outer && outer.hasFinally) {
              frame.jumpCompletion = completion;
              ip = outer.finallyIp;
              base = outer.base;
              continue;
            }

            if (completion.postLabel !== undefined) {
              frame.jumpCompletion = { targetIp: completion.targetIp };
              ip = completion.postLabel;
              continue;
            }

            ip = completion.targetIp;
            continue;
          }

          if (frame.pendingError !== undefined) {
            const error = frame.pendingError;
            frame.pendingError = undefined;
            const outer = this.findEnclosingHandler();
            if (outer) {
              if (outer.hasCatch && !outer.inCatch) {
                outer.inCatch = true;
                regs[outer.base + outer.catchReg] = error;
                ip = outer.catchIp;
                base = outer.base;
                continue;
              }
              if (outer.hasFinally) {
                frame.pendingError = error;
                ip = outer.finallyIp;
                base = outer.base;
                continue;
              }
            }
            this.c_ptr--;
            this.r_ptr = base;
            this.t_ptr = frame.tryPtrAtEntry;
            throw error;
          }

          ip++;
          continue;
        }

        case Opcode.PopTry: {
          if (this.t_ptr > 0 && this.t_stack[this.t_ptr - 1].callPtr === this.c_ptr) {
            this.t_ptr--;
          }
          ip++;
          continue;
        }

        case Opcode.Neg:
          regs[r1] = -regs[r2];
          ip++;
          continue;

        case Opcode.Plus:
          regs[r1] = +regs[r2];
          ip++;
          continue;

        case Opcode.Not:
          regs[r1] = !regs[r2];
          ip++;
          continue;

        case Opcode.Bnot:
          regs[r1] = ~regs[r2];
          ip++;
          continue;

        case Opcode.Inc: {
          regs[r1] = regs[r2] + 1;
          ip++;
          continue;
        }

        case Opcode.Dec: {
          regs[r1] = regs[r2] - 1;
          ip++;
          continue;
        }

        case Opcode.TypeOf:
          regs[r1] = typeof regs[r2];
          ip++;
          continue;

        case Opcode.Instanceof: {
          regs[r1] = regs[r2] instanceof regs[r3];
          ip++;
          continue;
        }

        case Opcode.Loop:
          frame.loopIterations = (frame.loopIterations ?? 0) + 1;
          if (frame.loopIterations > this.maxLoopIterations) {
            throw new RuntimeError('Maximum loop iterations exceeded — possible infinite loop');
          }
          ip++;
          continue;

        case Opcode.Await: {
          const result = regs[r2];
          if (result && typeof result.then === 'function') {
            const savedIp = ip;
            return (result as Promise<any>)
              .then((value: any) => {
                regs[r1] = value;

                return this.execute(scope, upvalues, frame, base, savedIp + 1);
              })
              .catch((error: any) => {
                if (error instanceof RuntimeError) {
                  throw error;
                }

                const handler = this.findEnclosingHandler();
                if (handler) {
                  if (handler.hasCatch && !handler.inCatch) {
                    handler.inCatch = true;
                    regs[handler.base + handler.catchReg] = error;
                    return this.execute(scope, upvalues, frame, handler.base, handler.catchIp);
                  }

                  if (handler.hasFinally) {
                    frame.pendingError = error;
                    return this.execute(scope, upvalues, frame, handler.base, handler.finallyIp);
                  }
                }

                throw error;
              });
          }
          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.Import: {
          if (!this.allowImportExpressions) {
            throw new RuntimeError('Dynamic import() is not supported in this context');
          }
          regs[r1] = this.importHandler(regs[r2]);
          ip++;
          continue;
        }

        case Opcode.Template: {
          const parts = constants![rb];
          const numExprs = rc;

          let result = parts[0] || '';
          for (let i = 0; i < numExprs; i++) {
            result += String(regs[r1 + 1 + i]); // ← r1 + 1 + i?
            result += parts[i + 1] || '';
          }
          regs[r1] = result;
          ip++;
          continue;
        }

        case Opcode.SpreadObject: {
          const value = regs[r2];
          value[obj_has_spread] = true;
          regs[r1] = value;
          ip++;
          continue;
        }

        case Opcode.SpreadArray: {
          const value = regs[r2];
          value[obj_has_spread] = true;
          regs[r1] = value;
          ip++;
          continue;
        }

        case Opcode.CheckIterable: {
          const value = regs[r1];
          if (
            value &&
            !Array.isArray(value) &&
            !value[Symbol.iterator] &&
            !value[Symbol.asyncIterator]
          ) {
            throw new RuntimeError('Value is not iterable');
          }
          ip++;
          continue;
        }

        case Opcode.GetIterator: {
          const obj = regs[r1];
          const isAsync = rb === 1;

          let iterFn: Function;
          if (isAsync) {
            iterFn = obj?.[Symbol.asyncIterator];
            if (typeof iterFn !== 'function') {
              iterFn = obj?.[Symbol.iterator];
            }
          } else {
            iterFn = obj?.[Symbol.iterator];
          }

          if (typeof iterFn !== 'function') {
            throw new RuntimeError(
              isAsync ? 'Object is not async iterable' : 'Object is not iterable'
            );
          }

          regs[r1] = iterFn.call(obj);
          ip++;
          continue;
        }
      }
    }
  }

  private createConstructor(name: string | undefined, scope: FunctionScope) {
    const rt = this;
    const ctor = function (...args: any[]) {
      const regs = rt.regs;
      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      frame.returnCompletion = undefined;
      frame.jumpCompletion = undefined;
      frame.pendingError = undefined;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      const numParams = scope.template.numParams;
      if (scope.template.hasRest) {
        const restIndex = scope.template.restIndex!;

        switch (numParams) {
          case 1:
            regs[base] = args;
            break;
          case 2:
            regs[base] = args[0];
            regs[base + 1] = args.slice(restIndex);
            break;
          default:
            const copyCount = args.length < restIndex ? args.length : restIndex;
            for (let i = 0; i < copyCount; i++) {
              regs[base + i] = args[i];
            }
            regs[base + restIndex] = args.slice(restIndex);
            break;
        }
      } else {
        switch (numParams) {
          case 1:
            regs[base] = args[0];
            break;
          case 2:
            regs[base] = args[0];
            regs[base + 1] = args[1];
            break;
          default:
            const copyCount = args.length < numParams ? args.length : numParams;
            for (let i = 0; i < copyCount; i++) {
              regs[base + i] = args[i];
            }
            break;
        }
      }

      if (scope.template.thisReg! >= 0) {
        regs[base + scope.template.thisReg!] = this;
      }
      if (scope.template.homeReg! >= 0) {
        regs[base + scope.template.homeReg!] = ctor.prototype;
      }
      if (scope.template.superReg! >= 0) {
        regs[base + scope.template.superReg!] = Object.getPrototypeOf(ctor.prototype);
      }
      if (scope.template.staticReg! >= 0) {
        regs[base + scope.template.staticReg!] = ctor;
      }

      let upvalues: any[];
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };
    if (name !== undefined) {
      Object.defineProperty(ctor, 'name', { value: name, configurable: false });
    }
    return markGuestFunction(ctor);
  }

  private createMethod(homeObject: any, scope: FunctionScope) {
    const rt = this;

    const fun = function (...args: any[]) {
      const regs = rt.regs;
      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      frame.returnCompletion = undefined;
      frame.jumpCompletion = undefined;
      frame.pendingError = undefined;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      const numParams = scope.template.numParams;

      switch (numParams) {
        case 1:
          regs[base] = args[0];
          break;
        case 2:
          regs[base] = args[0];
          regs[base + 1] = args[1];
          break;
        default:
          const copyCount = args.length < numParams ? args.length : numParams;
          for (let i = 0; i < copyCount; i++) {
            regs[base + i] = args[i];
          }
          break;
      }

      if (scope.template.thisReg! >= 0) {
        regs[base + scope.template.thisReg!] = this;
      }
      if (scope.template.homeReg! >= 0) {
        regs[base + scope.template.homeReg!] = homeObject;
      }
      if (scope.template.superReg! >= 0) {
        regs[base + scope.template.superReg!] = Object.getPrototypeOf(homeObject);
      }
      if (scope.template.staticReg! >= 0) {
        if ((scope.template.flags & FL_STATIC) === 0) {
          regs[base + scope.template.staticReg!] = this.constructor;
        } else {
          regs[base + scope.template.staticReg!] = this;
        }
      }

      let upvalues: any[];
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };

    fun[function_scope] = scope;
    return markGuestFunction(fun);
  }

  private createRestMethod(homeObject: any, scope: FunctionScope) {
    const rt = this;

    const fun = function (...args: any[]) {
      const regs = rt.regs;
      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      frame.returnCompletion = undefined;
      frame.jumpCompletion = undefined;
      frame.pendingError = undefined;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      const numParams = scope.template.numParams;
      const restIndex = scope.template.restIndex!;

      switch (numParams) {
        case 1:
          regs[base] = args;
          break;
        case 2:
          regs[base] = args[0];
          regs[base + 1] = args.slice(restIndex);
          break;
        default:
          const copyCount = args.length < restIndex ? args.length : restIndex;
          for (let i = 0; i < copyCount; i++) {
            regs[base + i] = args[i];
          }
          regs[base + restIndex] = args.slice(restIndex);
          break;
      }

      if (scope.template.thisReg! >= 0) {
        regs[base + scope.template.thisReg!] = this;
      }
      if (scope.template.homeReg! >= 0) {
        regs[base + scope.template.homeReg!] = homeObject;
      }
      if (scope.template.superReg! >= 0) {
        regs[base + scope.template.superReg!] = Object.getPrototypeOf(homeObject);
      }
      if (scope.template.staticReg! >= 0) {
        if ((scope.template.flags & FL_STATIC) === 0) {
          regs[base + scope.template.staticReg!] = this.constructor;
        } else {
          regs[base + scope.template.staticReg!] = this;
        }
      }

      let upvalues: any[];
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };

    fun[function_scope] = scope;
    return markGuestFunction(fun);
  }

  private createGetter(homeObject: any, scope: FunctionScope) {
    const rt = this;
    const fun = function () {
      const regs = rt.regs;

      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      frame.returnCompletion = undefined;
      frame.jumpCompletion = undefined;
      frame.pendingError = undefined;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      if (scope.template.thisReg! >= 0) {
        regs[base + scope.template.thisReg!] = this;
      }
      if (scope.template.homeReg! >= 0) {
        regs[base + scope.template.homeReg!] = homeObject;
      }
      if (scope.template.superReg! >= 0) {
        regs[base + scope.template.superReg!] = Object.getPrototypeOf(homeObject);
      }
      if (scope.template.staticReg! >= 0) {
        if ((scope.template.flags & FL_STATIC) === 0) {
          regs[base + scope.template.staticReg!] = this.constructor;
        } else {
          regs[base + scope.template.staticReg!] = this;
        }
      }

      let upvalues: any[];
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };

    // fun[function_scope] = scope;
    return markGuestFunction(fun);
  }

  private createSetter(homeObject: any, scope: FunctionScope) {
    const rt = this;
    const fun = function (value: any) {
      const regs = rt.regs;

      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      frame.returnCompletion = undefined;
      frame.jumpCompletion = undefined;
      frame.pendingError = undefined;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      regs[base] = value;

      if (scope.template.thisReg! >= 0) {
        regs[base + scope.template.thisReg!] = this;
      }
      if (scope.template.homeReg! >= 0) {
        regs[base + scope.template.homeReg!] = homeObject;
      }
      if (scope.template.superReg! >= 0) {
        regs[base + scope.template.superReg!] = Object.getPrototypeOf(homeObject);
      }
      if (scope.template.staticReg! >= 0) {
        if ((scope.template.flags & FL_STATIC) === 0) {
          regs[base + scope.template.staticReg!] = this.constructor;
        } else {
          regs[base + scope.template.staticReg!] = this;
        }
      }

      let upvalues: any[];
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };

    // fun[function_scope] = scope;
    return markGuestFunction(fun);
  }

  private createFunction1(scope: FunctionScope) {
    const rt = this;
    const fun = function (value: any) {
      const regs = rt.regs;

      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      frame.returnCompletion = undefined;
      frame.jumpCompletion = undefined;
      frame.pendingError = undefined;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      regs[base] = value;

      let upvalues: any[] = rt.emptyArray;
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else if (scope.template.upvalueCount > 0) {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };

    // fun[function_scope] = scope;
    return markGuestFunction(fun);
  }

  createFunction(scope: FunctionScope) {
    const rt = this;
    const fun = function (...args: Cell[]) {
      const regs = rt.regs;

      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      const numParams = scope.template.numParams;
      if (numParams === 1) {
        regs[base] = args[0];
      } else {
        const copyCount = args.length < numParams ? args.length : numParams;
        for (let i = 0; i < copyCount; i++) {
          regs[base + i] = args[i];
        }
      }

      let upvalues: any[];
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };

    // fun[function_scope] = scope;
    return markGuestFunction(fun);
  }

  private createRestFunction(scope: FunctionScope) {
    const rt = this;

    const fun = function (...args: any[]) {
      const regs = rt.regs;

      if (rt.c_ptr + 1 >= rt.maxCallDepth) {
        throw new RuntimeError('Maximum call stack size exceeded');
      }

      const frame = rt.c_stack[rt.c_ptr];
      frame.tryPtrAtEntry = rt.t_ptr;
      frame.scope = scope;
      frame.returnCompletion = undefined;
      frame.jumpCompletion = undefined;
      frame.pendingError = undefined;
      rt.c_ptr++;

      const base = rt.r_ptr;
      rt.r_ptr += scope.template.maxRegs;

      if (rt.r_ptr >= rt.regs.length) {
        rt.regs.length = rt.regs.length * 2;
      }

      const numParams = scope.template.numParams;
      const restIndex = scope.template.restIndex!;
      switch (numParams) {
        case 1:
          regs[base] = args;
          break;
        case 2:
          regs[base] = args[0];
          regs[base + 1] = args.slice(restIndex);
          break;
        default:
          const copyCount = args.length < restIndex ? args.length : restIndex;
          for (let i = 0; i < copyCount; i++) {
            regs[base + i] = args[i];
          }
          regs[base + restIndex] = args.slice(restIndex);
          break;
      }

      let upvalues: any[];
      if (scope.template.capturedLocalsCount === 0) {
        upvalues = scope.closure;
      } else {
        upvalues = new Array(scope.template.upvalueCount);
        for (let i = 0; i < scope.template.capturedLocalsCount; i++) {
          upvalues[i] = new Cell(undefined, false, true);
        }
        for (let i = 0; i < scope.template.capturedVars.length; i++) {
          const capture = scope.template.capturedVars[i];
          upvalues[capture.localIndex!] = scope.closure[capture.localIndex];
        }
      }

      return rt.execute(scope, upvalues, frame, base, 0);
    };

    // fun[function_scope] = scope;
    return markGuestFunction(fun);
  }

  private createClosure(template: FunctionTemplate, parentClosure: Cell[]) {
    const closure: Cell[] = [];
    if (template.capturedVars) {
      for (let i = 0; i < template.capturedVars.length; i++) {
        const capture = template.capturedVars[i];
        closure[capture.localIndex] = parentClosure[capture.parentIndex];
      }
    }
    return closure;
  }

  private createClassClosure(
    template: ClassTemplate,
    constructor: Function,
    parentClosure: Cell[]
  ) {
    const closure: Cell[] = [];

    for (let i = 0; i < (template.capturedLocalsCount ?? 0); i++) {
      closure[i] = makeCell(undefined, false, true);
    }

    if (template.capturedLocalsCount > 0 && template.name) {
      closure[0] = makeCell(constructor, true, false);
    }

    if (template.capturedVars) {
      for (let i = 0; i < template.capturedVars.length; i++) {
        const capture = template.capturedVars[i];
        closure[capture.localIndex] = parentClosure[capture.parentIndex];
      }
    }

    return closure;
  }

  private resolveDeclName(template: FunctionTemplate) {
    const source = template.sourceMap?.[0];
    return `<${source?.name ?? template.name ?? 'anon'}@${source?.line ?? 0}:${source?.column ?? 0}>`;
  }
}
