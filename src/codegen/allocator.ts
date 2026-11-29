import { RegisterInfo, Scope } from "../types";

export class RegisterAllocator {
  private registers: Map<number, RegisterInfo>;

  private numParams: number;
  private maxRegs: number;

  private parent?: RegisterAllocator;

  private thisReg?: number;
  private superReg?: number;
  private staticReg?: number;
  private homeReg?: number;
  private scopes: Scope[];

  constructor(numParams: number, parent?: RegisterAllocator) {
    this.registers = new Map();
    this.scopes = [];
    this.numParams = numParams;
    this.maxRegs = numParams;
    this.parent = parent;
    this.enterScope();
  }

  enterScope(): Scope {
    const parent = this.scopes[this.scopes.length - 1] || null;
    const scope: Scope = {
      parent,
      depth: parent ? parent.depth + 1 : 0,
      locals: new Map(),
      registerEnd: this.maxRegs,
      registerStart: this.maxRegs,
    };

    this.scopes.push(scope);
    return scope;
  }

  exitScope(): void {
    const scope = this.scopes[this.scopes.length - 1];

    if (!scope) {
      throw new Error('No scope to exit');
    }

    for (const [name, info] of scope.locals) {
      if (info.index >= 0) {
        const regInfo = this.registers.get(info.index);
        if (regInfo && regInfo.status === 'reserved') {
          regInfo.status = 'free';
        }
      }
    }
    scope.locals.clear();
    this.scopes.pop();
  }


  registerParam(name: string, index: number): void {
    const scope = this.scopes[this.scopes.length - 1];
    if (scope.locals.has(name)) {
      throw new Error(`Parameter "${name}" already registered`);
    }

    const info: RegisterInfo = {
      index,
      status: 'reserved',
      owner: name,
      isParam: true
    };

    this.registers.set(index, info);
    this.maxRegs = Math.max(this.maxRegs, index + 1);
    scope.locals.set(name, info);
  }


  allocLocal(name: string, kind?: 'let' | 'const' | 'using' | 'await using'): number {
    return this.allocLocalAt(name, this.scopes.length - 1, kind)
  }

  getLocalReg(name: string): number | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const info = this.scopes[i].locals.get(name);
      if (info) return info.index;
    }
    return undefined;
  }

  getLocalInfo(name: string): RegisterInfo | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const info = this.scopes[i].locals.get(name);
      if (info) return info;
    }
    return undefined;
  }

  allocTemp(): number {
    const info = this.allocateRegister();
    return info.index;
  }

  reserveReg(reg: number) {
    const info = this.registers.get(reg);
    if (info) {
      info.status = 'reserved';
    }
  }

  freeTemp(reg: number): void {
    const info = this.registers.get(reg);
    this.releaseRegister(reg);
  }

  allocCallBlockAt(base: number, nargs: number): number {
    if (base == -1) {
      return this.allocCallBlock(nargs)
    }

    let ok = true
    for (let i = 0; i < nargs; i++) {
      const reg = base + i

      let info: RegisterInfo | undefined
      if ((info = this.registers.get(reg)) !== undefined) {
        if (info.status !== 'free') {
          ok = false
          break
        }
      }
    }

    if (!ok) {
      return this.allocCallBlock(nargs)
    }

    for (let i = 0; i < nargs; i++) {
      const reg = base + i;
      const info: RegisterInfo = { index: reg, status: 'temp' };
      this.registers.set(reg, info);
    }

    if (this.maxRegs < base + nargs) {
      this.maxRegs = base + nargs
    }

    return base
  }

  allocCallBlock(nargs: number): number {
    const size = nargs;

    const block = this.findSequentialBlock(size);
    if (block !== -1) {
      return block;
    }

    const base = this.maxRegs;
    for (let i = 0; i < size; i++) {
      const reg = base + i;
      const info: RegisterInfo = { index: reg, status: 'temp' };
      this.registers.set(reg, info);
    }

    this.maxRegs = base + size;

    return base;
  }

  releaseCallBlock(base: number, size: number): void {
    for (let i = 0; i < size; i++) {
      this.freeTemp(base + i);
    }
  }

  setThisContext(value: boolean): void {
    if (value && this.thisReg === undefined) {
      this.thisReg = this.allocLocalAt('[[This]]', 0);
    }
  }

  getThisReg(): number {
    if (this.thisReg === undefined) {
      throw new Error('Function does not have this context');
    }
    return this.thisReg;
  }

  setHomeContext(value: boolean): void {
    if (value && this.homeReg === undefined) {
      this.homeReg = this.allocLocalAt('[[HomeObject]]', 0);
    }
  }

  getHomeReg(): number {
    if (this.homeReg === undefined) {
      throw new Error('Function does not have this context');
    }
    return this.homeReg;
  }

  setSuperContext(value: boolean): void {
    if (value && this.superReg === undefined) {
      this.superReg = this.allocLocalAt('[[Super]]', 0);
    }
  }

  getSuperReg(): number {
    if (this.superReg === undefined) {
      throw new Error('Function does not have super context');
    }
    return this.superReg;
  }

  setStaticContext(value: boolean): void {
    if (value && this.staticReg === undefined) {
      this.staticReg = this.allocLocalAt('[[Static]]', 0);
    }
  }

  getStaticReg(): number {
    if (this.staticReg === undefined) {
      throw new Error('Function does not have static context');
    }
    return this.staticReg;
  }

  getMaxRegs(): number {
    return this.maxRegs;
  }

  private allocLocalAt(name: string, depth: number, kind?: 'let' | 'const' | 'using' | 'await using'): number {
    const scope = this.scopes[depth];

    const existing = scope.locals.get(name);
    if (existing) {
      throw new SyntaxError(`Identifier '${name}' has already been declared`)
    }

    const info = this.allocateRegister();

    info.status = 'reserved';
    info.owner = name;
    info.isConst = kind === 'const';
    info.isLocal = true;

    scope.locals.set(name, info);
    scope.registerEnd = Math.max(scope.registerEnd, info.index + 1);

    return info.index;
  }

  private allocateRegister(): RegisterInfo {
    for (const [index, info] of this.registers) {
      if (info.status === 'free') {
        info.status = 'temp';
        return info;
      }
    }

    const reg = this.maxRegs;
    const info: RegisterInfo = { index: reg, status: 'temp' };
    this.registers.set(reg, info);
    this.maxRegs = reg + 1;
    return info;
  }

  private releaseRegister(reg: number): void {
    const info = this.registers.get(reg);

    if (!info || info.status !== 'temp') {
      return;
    }

    info.status = 'free'
  }

  private findSequentialBlock(size: number): number {
    const freeRegs: number[] = [];
    for (const [index, info] of this.registers) {
      if (info.status === 'free') {
        freeRegs.push(index);
      }
    }

    if (freeRegs.length < size) return -1;

    freeRegs.sort((a, b) => a - b);

    for (let i = 0; i <= freeRegs.length - size; i++) {
      let isSequential = true;
      for (let j = 1; j < size; j++) {
        if (freeRegs[i + j] !== freeRegs[i] + j) {
          isSequential = false;
          break;
        }
      }

      if (isSequential) {
        const block = freeRegs[i];

        for (let j = 0; j < size; j++) {
          const reg = block + j;
          const info: RegisterInfo = { index: reg, status: 'temp' };
          this.registers.set(reg, info);
        }

        return block;
      }
    }

    return -1;
  }
}