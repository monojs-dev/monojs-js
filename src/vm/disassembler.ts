import { FunctionTemplate } from '../types/function-template.types';
import { Opcode } from '../codegen/opcodes';
import { ModuleEnvironment } from '../module';
import { ClassTemplate, ModuleTemplate } from '../types';

export class Disassembler {

  private static buf = new ArrayBuffer(8);
  private static u32 = new Uint32Array(this.buf);
  private static f64 = new Float64Array(this.buf);

  static disassemble(template: FunctionTemplate, constants: any[]): string {
    const lines: string[] = [];
    const code = template.code;

    lines.push(`.function ${template.name || '<anonymous>'} (maxRegs=${template.maxRegs}, params=${template.numParams})`);

    if (template.capturedVars && template.capturedVars.length > 0) {
      lines.push('  capturedVars:');
      for (const cv of template.capturedVars) {
        lines.push(`    ${cv.name}: localIndex=${cv.localIndex}, parentIndex=${cv.parentIndex}`);
      }
    }

    const instructionCount = template.code.length / 5;

    for (let ip = 0; ip < instructionCount; ip++) {
      const offset = ip * 5;
      const op = template.code[offset];
      const a = template.code[offset + 1];
      const b = template.code[offset + 2];
      const c = template.code[offset + 3];
      const d = template.code[offset + 4];

      const opName = Opcode[op] || `UNKNOWN(${op})`;
      let comment = this.getComment(op, a, b, c, constants);

      lines.push(`  ${ip.toString().padStart(4, '0')}: ${opName.padEnd(22)} A=${a}, B=${b}, C=${c}${comment}, D=${d}`);
    }

    return lines.join('\n');
  }

  private static getComment(op: number, a: number, b: number, c: number, constants: any[]): string {
    switch (op) {
      case Opcode.LoadK:
        return `; R${a} = ${JSON.stringify(constants[b])}`;

      case Opcode.LoadFloat:
        this.u32[0] = b
        this.u32[1] = c
        return `; R${a} = ${this.f64[0]}`;

      case Opcode.LoadInt:
        return `; R${a} = ${b}`;

      case Opcode.Return:
        return `; return R${a}`;


      case Opcode.Call:
      case Opcode.CallWithSpread:
        return `; R${a}(argc=${c})`;

      case Opcode.CallNamedMethod:
        return `; R${a}.${constants[b]}(argc=${c})`;

      case Opcode.CallKeyedMethod:
        return `; R${a}.[computed$R${b}](argc=${c})`;

      case Opcode.CallSuper:
        return `; R${a}.super(argc=${c})`;

      case Opcode.Jump:
        return `; ip += ${b}`;

      case Opcode.JumpIfFalse:
        return `; if !R${a} ip += ${b}`;

      case Opcode.JumpIfTrue:
        return `; if R${a} ip += ${b}`;

      case Opcode.CreateClosure:
        return `; R${a} = closure(funcs[${b}])`;

      case Opcode.InitUpval:
        return `; upvalues[${a}] = R${b}`;

      case Opcode.GetUpval:
        return `; R${a} = upvalues[${b}]`;

      case Opcode.SetUpval:
        return `; upvalues[${a}] = R${b}`;

      case Opcode.GetCell:
        return `; R${a} = cells[${b}]`;

      case Opcode.SetCell:
        return `; cells[${b}] = R${a}`;

      case Opcode.DefineClass:
        return `; R${a} = new Class(classes[${b}], super=R${c})`;

      case Opcode.InitializeFields:
        return `; R${a}.<init>()`;

      case Opcode.GetNamedProp:
        return `; R${a} = R${b}.${JSON.stringify(constants[c])}`;

      case Opcode.SetNamedProp:
        return `; R${a}.${JSON.stringify(constants[b])} = R${c}`;


      default:
        return '';
    }
  }
}


export function disassemble(environments: Map<string, ModuleEnvironment>, constants: any[]) {
  for (const [name, env] of environments) {
    disassembleEnv(env, constants)
  }
}

export function disassembleEnv(env: ModuleEnvironment, constants: any[]) {
  disassembleModule(env.compiled.template, constants)
}


export function disassembleModule(template: ModuleTemplate, constants: any[]) {
  console.log(`\n=== Module: ${template.path} ===`);
  if (template.initFunction) {
    console.log(Disassembler.disassemble(template.initFunction, constants));
    if (template.initFunction.classes) {
      disassembleClasses(template.initFunction.classes, constants)
    }

    if (template.functions) {
      disassembleFunctions(template.functions, constants);
    }
  }
}

export function disassembleClasses(classes: ClassTemplate[], constants: any[]) {
  for (const klass of classes) {
    console.log(`\n=== Class: ${klass.name || (klass.keyReg !== -1 ? 'computed' : '<anonymous>')} ===`);

    console.log(`\n=== Constructor: ${klass.ctor.name} ===`);
    console.log(Disassembler.disassemble(klass.ctor, constants));

    console.log(`\n=== <init> ===`);
    console.log(Disassembler.disassemble(klass.init, constants));
    if (klass.init.functions) {
      disassembleFunctions(klass.init.functions, constants)
    }

    console.log(`\n=== <sinit> ===`);
    console.log(Disassembler.disassemble(klass.sinit, constants));
    if (klass.sinit.functions) {
      disassembleFunctions(klass.sinit.functions, constants)
    }
    if (klass.sinit.classes) {
      disassembleClasses(klass.sinit.classes, constants)
    }

    for (const fn of klass.methods) {
      console.log(`\n=== Function: ${fn.name || (fn.keyReg !== -1 ? 'computed' : '<anonymous>')} ===`);
      console.log(Disassembler.disassemble(fn, constants));

      if (fn.functions) {
        disassembleFunctions(fn.functions, constants)
      }

      if (fn.classes) {
        disassembleClasses(fn.classes, constants)
      }
    }
  }
}

export function disassembleFunctions(functions: FunctionTemplate[], constants: any[]) {
  for (const fn of functions) {
    console.log(`\n=== Function: ${fn.name || '<anonymous>'} ===`);
    console.log(Disassembler.disassemble(fn, constants));
    if (fn.classes) {
      disassembleClasses(fn.classes, constants)
    }

    if (fn.functions) {
      disassembleFunctions(fn.functions, constants)
    }
  }
}
