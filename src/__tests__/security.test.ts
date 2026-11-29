import { describe, expect, it } from 'vitest';
import { MonoJS } from '../monojs';
import { Opcode } from '../codegen';
import { InvalidBundleError } from '../errors';
import type { ProgramBundle } from '../types';

function evaluate(code: string): any {
  return new MonoJS().evaluate(code);
}

function encodeWords(words: number[]): string {
  const buf = Buffer.alloc(words.length * 4);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < words.length; i++) {
    view.setInt32(i * 4, words[i], true);
  }
  return buf.toString('base64');
}

function cloneBundle(bundle: ProgramBundle): any {
  return JSON.parse(JSON.stringify(bundle));
}

describe('protected builtins', () => {
  it('JSON.stringify serializes plain data', () => {
    expect(evaluate("JSON.stringify({ a: 1, b: [1, 'x', null] })")).toBe(
      '{"a":1,"b":[1,"x",null]}'
    );
  });

  it('JSON.parse parses text', () => {
    expect(evaluate('JSON.parse(\'{"a":1}\').a')).toBe(1);
    expect(evaluate("JSON.parse('[1,2,3]')[2]")).toBe(3);
  });

  it('JSON.stringify rejects circular structures', () => {
    expect(() =>
      evaluate('fun f() { const o = {}; o.self = o; return JSON.stringify(o); } f()')
    ).toThrow(/circular/i);
  });

  it('JSON.stringify does not invoke getters', () => {
    const code = [
      "class A { get bad() { throw new Error('boom'); } }",
      'JSON.stringify(new A())',
    ].join('\n');

    expect(() => evaluate(code)).not.toThrow();
    expect(evaluate(code)).toBe('{}');
  });

  it('Date is available and behaves like the native Date', () => {
    expect(evaluate('new Date(0).getTime()')).toBe(0);
    expect(evaluate("Date.parse('1970-01-01T00:00:00Z')")).toBe(0);
    expect(evaluate("typeof Date.now() === 'number'")).toBe(true);
  });

  it('Math is available', () => {
    expect(evaluate('Math.max(1, 5, 3)')).toBe(5);
    expect(evaluate('Math.min(4, 2, 8)')).toBe(2);
  });

  it('number helpers are available', () => {
    expect(evaluate("parseInt('12px')")).toBe(12);
    expect(evaluate("parseFloat('1.5x')")).toBe(1.5);
    expect(evaluate('isNaN(NaN)')).toBe(true);
    expect(evaluate('isFinite(Infinity)')).toBe(false);
  });

  it('Infinity and NaN are available', () => {
    expect(evaluate('Infinity > 1e300')).toBe(true);
    expect(evaluate('NaN !== NaN')).toBe(true);
  });
});

describe('forbidden member keys', () => {
  it('rejects `.caller`', () => {
    expect(() => evaluate('fun f(o) { return o.caller; } f({})')).toThrow();
  });

  it("rejects `['callee']`", () => {
    expect(() => evaluate("fun f(o) { return o['callee']; } f({})")).toThrow();
  });

  it("rejects `'__defineGetter__' in {}` at runtime", () => {
    expect(() => evaluate("'__defineGetter__' in {}")).toThrow(/is not allowed/);
  });

  it('rejects `delete o.__lookupGetter__`', () => {
    expect(() => evaluate('fun f(o) { return delete o.__lookupGetter__; } f({})')).toThrow();
  });

  it('rejects dynamic keyed lookups of forbidden keys', () => {
    expect(() => evaluate("fun f(o, k) { return o[k]; } f({}, 'caller')")).toThrow(
      /is not allowed/
    );
    expect(() => evaluate("fun f(o, k) { return k in o; } f({}, 'arguments')")).toThrow(
      /is not allowed/
    );
    expect(() => evaluate("fun f(o, k) { return delete o[k]; } f({}, 'callee')")).toThrow(
      /is not allowed/
    );
  });
});

describe('resource limits', () => {
  it('keeps the loop budget across awaits', async () => {
    const vm = new MonoJS({ maxLoopIterations: 5 });

    await expect(
      vm.evaluate(
        'async fun f() { let i = 0; while (i < 100) { i = i + 1; await Promise.resolve(); } return i; } f()'
      )
    ).rejects.toThrow(/loop iterations/);
  });

  it('aborts execution after maxExecutionMs', () => {
    const vm = new MonoJS({
      maxExecutionMs: 30,
      maxLoopIterations: 1_000_000_000,
    });

    expect(() => vm.evaluate('fun f() { let x = 0; while (true) { x = x + 1; } } f()')).toThrow(
      /execution time/
    );
  });
});

describe('function source exposure', () => {
  it('redacts the source of guest functions', () => {
    expect(evaluate('fun f() { return 1; } f.toString()')).toBe('function () { [guest code] }');
  });

  it('redacts the source of guest class constructors', () => {
    expect(evaluate('class A { m() { return 1; } } A.toString()')).toBe(
      'function () { [guest code] }'
    );
  });

  it('keeps the native source for host functions', () => {
    // Constructing a VM installs the guard process-wide.
    new MonoJS();

    const host = function hostFunction() {
      return 1;
    };

    expect(host.toString()).toContain('hostFunction');
  });
});

describe('bundle verification', () => {
  const SOURCE = 'fun noop() { return 1; }';

  function makeBundle(): ProgramBundle {
    return new MonoJS().compileBundle(SOURCE, { path: 'security-test.us' });
  }

  it('rejects an absolute completion target outside the code', () => {
    const bundle = cloneBundle(makeBundle());
    bundle.template.initFunction!.code = encodeWords([Opcode.SetCompletion, 0, 0, 9999, 0]);

    expect(() => new MonoJS().verifyBundle(bundle)).toThrow(InvalidBundleError);
  });

  it('rejects an out-of-range register operand', () => {
    const bundle = cloneBundle(makeBundle());
    bundle.template.initFunction!.code = encodeWords([Opcode.Mov, 9999, 0, 0, 0]);

    expect(() => new MonoJS().verifyBundle(bundle)).toThrow(InvalidBundleError);
  });
});
