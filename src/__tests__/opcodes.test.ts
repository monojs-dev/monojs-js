import { describe, expect, it } from 'vitest';
import { MonoJS } from '../monojs';

/**
 * Opcode-correctness regression tests.
 *
 * All snippets are wrapped in functions on purpose: inside a function the
 * register `base` is non-zero, which is exactly what exposed the bugs where
 * `constants[r3]` / `regs[r3]` were used instead of `constants[rc]` /
 * `regs[r2]`.
 */
function evaluate(code: string): any {
  return new MonoJS().evaluate(code);
}

function run(fn: string, call: string): any {
  return evaluate(`${fn}\n${call}`);
}

describe('binary opcodes with a constant operand', () => {
  it('Andk reads the constant, not a register', () => {
    expect(run('fun f(x) { return x & 3.5; }', 'f(6)')).toBe(6 & 3.5);
  });

  it('Ork reads the constant, not a register', () => {
    expect(run('fun f(x) { return x | 0.5; }', 'f(6)')).toBe(6 | 0.5);
  });

  it('Xork reads the constant, not a register', () => {
    expect(run('fun f(x) { return x ^ 2.5; }', 'f(6)')).toBe(6 ^ 2.5);
  });

  it('Shlk reads the constant, not a register', () => {
    expect(run('fun f(x) { return x << 1.5; }', 'f(1)')).toBe(1 << 1.5);
  });

  it('Shrk reads the constant, not a register', () => {
    expect(run('fun f(x) { return x >> 1.5; }', 'f(-8)')).toBe(-8 >> 1.5);
  });

  it('Ushrk reads the constant, not a register', () => {
    expect(run('fun f(x) { return x >>> 1.5; }', 'f(-1)')).toBe(-1 >>> 1.5);
  });

  it('Eqsk compares against the constant', () => {
    expect(run('fun f(x) { return x === 1.5; }', 'f(1.5)')).toBe(true);
    expect(run('fun f(x) { return x === 1.5; }', 'f(2)')).toBe(false);
  });

  it('Neqsk compares against the constant', () => {
    expect(run('fun f(x) { return x !== 3.5; }', 'f(3.5)')).toBe(false);
    expect(run('fun f(x) { return x !== 1.5; }', 'f(2)')).toBe(true);
  });
});

describe('`in` opcodes', () => {
  it('HasNamedProp (string literal key)', () => {
    expect(run("fun f(o) { return 'a' in o; }", 'f({ a: 1 })')).toBe('a' in { a: 1 });
    expect(run("fun f(o) { return 'b' in o; }", 'f({ a: 1 })')).toBe('b' in { a: 1 });
  });

  it('HasKeyedProp (dynamic key)', () => {
    expect(run('fun f(o, k) { return k in o; }', "f({ a: 1 }, 'a')")).toBe(true);
    expect(run('fun f(o, k) { return k in o; }', "f({ a: 1 }, 'b')")).toBe(false);
  });

  it('HasKeyedPropImm (numeric literal key)', () => {
    expect(run('fun f(o) { return 0 in o; }', "f({ 0: 'x' })")).toBe(true);
    expect(run('fun f(o) { return 1 in o; }', "f({ 0: 'x' })")).toBe(false);
  });
});

describe('`delete` opcodes', () => {
  it("DelNamedProp deletes the object's property by name", () => {
    const result = run(
      "fun f(o) { const had = 'a' in o; const del = delete o.a; return [had, del, 'a' in o]; }",
      'f({ a: 1 })'
    );

    expect(result).toEqual([true, true, false]);
  });

  it('DelKeyedProp deletes by dynamic key', () => {
    const result = run(
      'fun f(o, k) { const had = k in o; const del = delete o[k]; return [had, del, k in o]; }',
      "f({ a: 1 }, 'a')"
    );

    expect(result).toEqual([true, true, false]);
  });

  it('DelKeyedPropImm deletes by numeric literal key', () => {
    const result = run(
      'fun f(o) { const had = 0 in o; const del = delete o[0]; return [had, del, 0 in o]; }',
      "f({ 0: 'x' })"
    );

    expect(result).toEqual([true, true, false]);
  });
});

describe('super method calls', () => {
  it('CallSuperKeyedMethod resolves `super[key]()`', () => {
    const code = [
      'class A { m() { return 1; } }',
      "class B extends A { m() { return super['m'](); } }",
      'new B().m()',
    ].join('\n');

    expect(evaluate(code)).toBe(1);
  });

  it('CallSuperNamedMethod resolves `super.m()`', () => {
    const code = [
      'class A { m() { return 2; } }',
      'class B extends A { m() { return super.m() + 1; } }',
      'new B().m()',
    ].join('\n');

    expect(evaluate(code)).toBe(3);
  });
});

describe('`new` binds tighter than the trailing postfix chain', () => {
  it('parses `new A().m()` as `(new A()).m()`', () => {
    const code = ['class A { m() { return 5; } }', 'new A().m()'].join('\n');

    expect(evaluate(code)).toBe(5);
  });

  it('keeps constructor arguments when a method is called', () => {
    const code = [
      'class A { constructor(v) { this.v = v; } m() { return this.v; } }',
      'new A(7).m()',
    ].join('\n');

    expect(evaluate(code)).toBe(7);
  });
});
