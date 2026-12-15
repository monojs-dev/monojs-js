import { describe, expect, it } from 'vitest';
import { MonoJS } from '../monojs';

function evaluate(code: string): any {
  return new MonoJS().evaluate(code);
}

describe('captured bindings re-initialised per iteration', () => {
  // Regression: a `const`/`let` declared inside a loop body that is captured by
  // a closure used to throw "Variable already initialized" on the 2nd iteration.
  it('a captured const inside a for-of loop does not throw on re-iteration', () => {
    expect(
      evaluate(
        '(() => { const out=[]; for (const x of [1,2,3]) { const y = x * 2; const f = () => y; out.push(f()); } return out; })()'
      )
    ).toEqual([2, 4, 6]);
  });
});

describe('arrow expression body in argument position', () => {
  // Regression: an unparenthesised arrow as a call/method argument must stop at
  // the argument separator `,` — the trailing argument is NOT part of the body.
  it('reduce with an inline expression-bodied reducer and initial value', () => {
    expect(evaluate('[5, 6].reduce((a, b) => a + b, 0)')).toBe(11);
  });

  it('reduce builds an object with an inline spread reducer', () => {
    expect(
      evaluate(
        '[{ id: 1, title: "A" }, { id: 2, title: "B" }].reduce((acc, r) => ({ ...acc, [r.title]: r.id }), {})'
      )
    ).toEqual({ A: 1, B: 2 });
  });

  it('a plain call keeps the trailing argument out of the arrow body', () => {
    // `(a, b) => a + b` is arg 1 (ignored), `5` is arg 2 (returned).
    expect(evaluate('const second = (fn, value) => value; second((a, b) => a + b, 5)')).toBe(5);
  });
});

/**
 * Living spec for known dialect restrictions. These are deliberate limits, not
 * regressions: if one of these tests starts failing, the restriction changed and
 * the docs must be updated with it.
 */
describe('dialect limits', () => {
  it('fun is declaration-only: no function expressions', () => {
    expect(() => evaluate('const f = fun () { return 1; }; f()')).toThrow(/Unexpected token "fun"/);
  });

  it('var is not supported', () => {
    expect(() => evaluate('var x = 1; x')).toThrow(/var is not defined/);
  });

  it('exported functions have no local name', () => {
    expect(() => evaluate('export fun f() { return 1; } f()')).toThrow(/f is not defined/);
  });

  it('a top-level block declaration used by a nested function is rejected', () => {
    expect(() =>
      evaluate('if (true) { const x = 1; } fun caller() { return x; } caller()')
    ).toThrow(/Cannot capture|is not defined/);
  });
});

describe('function declaration order (hoisting)', () => {
  it('can call a helper declared above the caller', () => {
    expect(evaluate('fun helper() { return 1; } fun caller() { return helper(); } caller()')).toBe(
      1
    );
  });

  it('can call a helper declared below the caller', () => {
    expect(evaluate('fun caller() { return helper(); } fun helper() { return 1; } caller()')).toBe(
      1
    );
  });

  it('supports mutual recursion regardless of order', () => {
    expect(
      evaluate(
        [
          'fun even(n) { return n === 0 ? true : odd(n - 1); }',
          'fun odd(n) { return n === 0 ? false : even(n - 1); }',
          'even(4)',
        ].join('\n')
      )
    ).toBe(true);
  });

  it('supports a helper chain declared above the entry point', () => {
    expect(
      evaluate(
        [
          'fun normalize(r) { return { id: r.id }; }',
          'fun mapAll(rs) { return rs.map((r) => normalize(r)); }',
          'fun run(rs) { return mapAll(rs); }',
          'run([{ id: 7 }])',
        ].join('\n')
      )
    ).toEqual([{ id: 7 }]);
  });

  it('allows a class method to call a module-level helper', () => {
    expect(
      evaluate(
        ['fun helper() { return 3; }', 'class A { m() { return helper(); } }', 'new A().m()'].join(
          '\n'
        )
      )
    ).toBe(3);
  });

  it('works with an arrow helper declared above the caller', () => {
    expect(evaluate('const helper = () => 1; fun caller() { return helper(); } caller()')).toBe(1);
  });
});

/**
 * Locals, parameters and captures must shadow module-level names (ordinary JS
 * scoping). `moduleCells` is only a fallback in function scope.
 */
describe('shadowing module-level names', () => {
  it('a local const shadows a module const', () => {
    expect(evaluate('const v = 1; fun f() { const v = 5; return v; } f()')).toBe(5);
    expect(evaluate('const v = 1; fun f() { const v = 5; return v; } f(); v')).toBe(1);
  });

  it('a parameter shadows a module const', () => {
    expect(evaluate('const x = 1; fun f(x) { return x; } f(2)')).toBe(2);
  });

  it('a parameter shadows a module function', () => {
    expect(evaluate('fun x() { return 1; } fun f(x) { return x; } f(2)')).toBe(2);
  });

  it('a local function shadows a module function', () => {
    expect(
      evaluate(
        'fun helper() { return 1; } fun f() { const helper = () => 2; return helper(); } f()'
      )
    ).toBe(2);
  });

  it('a shadowing parameter can be reassigned without touching the module value', () => {
    expect(evaluate('let n = 1; fun f(n) { n = n + 1; return n; } f(5)')).toBe(6);
    expect(evaluate('let n = 1; fun f(n) { n = n + 1; return n; } f(5); n')).toBe(1);
  });

  it('a nested helper sees the shadowing local, not the module value', () => {
    expect(
      evaluate(
        'const x = 1; fun outer() { const x = 2; fun inner() { return x; } return inner(); } outer()'
      )
    ).toBe(2);
  });

  it('destructuring shadows a module const', () => {
    expect(evaluate('const a = 1; fun f(o) { const { a } = o; return a; } f({ a: 7 })')).toBe(7);
  });

  it('a loop binding shadows a module const', () => {
    expect(
      evaluate(
        'const item = 100; fun f(xs) { let s = 0; for (const item of xs) { s = s + item; } return s; } f([1, 2])'
      )
    ).toBe(3);
  });

  it('a for-let binding shadows a module let', () => {
    expect(
      evaluate(
        'let i = 10; fun f() { let s = 0; for (let i = 0; i < 3; i = i + 1) { s = s + i; } return s; } f()'
      )
    ).toBe(3);
  });

  it('a destructured parameter shadows a module const', () => {
    expect(evaluate('const a = 1; fun f({ a }) { return a; } f({ a: 9 })')).toBe(9);
  });

  it('a default parameter shadows a module const', () => {
    expect(evaluate('const x = 1; fun f(x = 5) { return x; } f()')).toBe(5);
  });

  it('a method local and parameter shadow a module const', () => {
    expect(
      evaluate('const x = 1; class A { m(x) { const y = x + 1; return y; } } new A().m(7)')
    ).toBe(8);
  });

  it('module-level assignment still writes the module cell', () => {
    expect(evaluate('let counter = 0; fun bump() { counter = counter + 1; } bump(); counter')).toBe(
      1
    );
  });

  it('assignment to a module const is still rejected', () => {
    expect(() => evaluate('const c = 1; fun f() { c = 2; } f()')).toThrow(/constant/i);
  });
});

describe('captures inside nested helpers', () => {
  it('captures a function-local variable from a nested helper', () => {
    expect(
      evaluate('fun outer() { const v = 5; fun inner() { return v; } return inner(); } outer()')
    ).toBe(5);
  });

  it('captures a mutable function-local from a nested helper', () => {
    expect(
      evaluate(
        'fun outer() { let n = 0; fun bump() { n = n + 1; } bump(); bump(); return n; } outer()'
      )
    ).toBe(2);
  });

  it('assigns to a captured parameter from a nested helper', () => {
    expect(evaluate('fun outer(n) { fun inner() { n = 5; } inner(); return n; } outer(0)')).toBe(5);
  });
});

describe('nested control-flow labels are unique', () => {
  // Regression: compiler-internal labels were named from the instruction count
  // taken *before* sub-expressions were compiled, so nested constructs got the
  // same label name — "Label \"logical_end_N\" already exists".
  it('chained logical expressions compile and evaluate', () => {
    expect(
      evaluate('const f = (a, b, c) => a && b && c; [f(1, 2, 3), f(1, 0, 3), f(0, 2, 3)]')
    ).toEqual([true, 0, 0].map((v) => (v === true ? 3 : v)));
  });

  it('a logical expression inside an if condition with a return works', () => {
    const out = evaluate(`
      const f = (code) => {
        let depth = 0;
        for (let i = 0; i < 3; i++) {
          if (code === 40) { depth += 1; } else if (code === 41) { depth -= 1; } else if (depth === 0 && code >= 48 && code <= 57) { return 1; }
        }
        return 0;
      };
      f(53) + ',' + f(40);
    `);
    expect(out).toBe('1,0');
  });

  it('nested ifs inside a for loop with else branches compile', () => {
    expect(
      evaluate(`
        let n = 0;
        for (let i = 0; i < 3; i++) { if (i === 0) { n = 10; } else { n = n + i; } }
        n;
      `)
    ).toBe(13);
  });
});

describe('compound assignment on module-level bindings', () => {
  // Regression: a compound assignment (`i += 1`) on a module-level (cell)
  // binding wrote into the temp register returned by `compileIdentifier`
  // instead of the cell — the variable stayed unchanged (and `while (i < 3) {
  // i += 1 }` looped forever).
  it('updates a top-level let with +=', () => {
    expect(evaluate('let i = 0; i += 1; i;')).toBe(1);
  });

  it('accumulates in a top-level for loop', () => {
    expect(evaluate('let s = 0; for (let k = 0; k < 4; k++) { s += k; } s;')).toBe(6);
  });

  it('a top-level while loop with += terminates', () => {
    expect(evaluate('let i = 0; while (i < 3) { i += 1; } i;')).toBe(3);
  });

  it('still updates a local (fast path) and an upvalue', () => {
    expect(
      evaluate(`
        const f = () => { let x = 1; x += 2; return x; };
        let outer = 1;
        let bump = () => { outer += 5; };
        bump();
        f() + outer;
      `)
    ).toBe(9);
  });
});

describe('ASI after break/continue', () => {
  // Regression: `if (cond) continue` followed by a newline and an assignment
  // used to be parsed as `continue <identifier>` (a labelled continue), so the
  // next statement's `=` threw `Unexpected token "="`. A break/continue label
  // may only start on the same line as the keyword.
  it('an unbraced `if (...) continue` does not swallow the next statement', () => {
    expect(
      evaluate(`
        let s = 0;
        for (let i = 0; i < 4; i++) {
          if (i === 1) continue
          s = s + i;
        }
        s;
      `)
    ).toBe(5);
  });

  it('an unbraced `if (...) break` does not swallow the next statement', () => {
    expect(
      evaluate(`
        let s = 0;
        for (let i = 0; i < 4; i++) {
          if (i === 2) break
          s = s + i;
        }
        s;
      `)
    ).toBe(1);
  });
});
