import { describe, expect, it } from 'vitest';
import { MonoJS } from '../monojs';
import { InvalidBundleError, VersionMismatchError } from '../errors';
import type { ProgramBundle } from '../types';

const SOURCE = [
  "import { add, log } from 'host';",
  '',
  'fun template(name) {',
  '  return `hi ${name} ${1 + 1}`;',
  '}',
  '',
  'fun destruct(arr) {',
  '  const [a, b, ...rest] = arr;',
  '  return [a, b, rest];',
  '}',
  '',
  'fun spread(obj) {',
  '  return { ...obj, extra: true };',
  '}',
  '',
  'fun caught() {',
  "  try { throw new Error('boom'); } catch (e) { return 'caught:' + e.message; }",
  '}',
  '',
  'fun loop(items) {',
  '  const out = [];',
  '  for (const item of items) { out.push(item * 2); }',
  '  return out;',
  '}',
  '',
  'class Base {',
  '  constructor(v) { this.v = v; }',
  '  value() { return this.v; }',
  '  static make(v) { return new Base(v); }',
  '}',
  '',
  'class Derived extends Base {',
  '  constructor(v) { super(v * 2); }',
  '  get doubledValue() { return this.value() * 2; }',
  '}',
  '',
  'fun classes() {',
  '  const d = new Derived(21);',
  '  return [Base.make(5).value(), d.value(), d.doubledValue];',
  '}',
  '',
  'fun added() {',
  '  return add(2, 3);',
  '}',
  '',
  'fun fib(n) {',
  '  return n < 2 ? n : fib(n - 1) + fib(n - 2);',
  '}',
  '',
  'async fun wait() {',
  '  const v = await Promise.resolve(7);',
  '  return v + 1;',
  '}',
  '',
  'async fun startup() {',
  "  log('startup');",
  "  return 'ready';",
  '}',
  '',
  'async fun shutdown() {',
  "  return 'bye';",
  '}',
  '',
  'fun fin() {',
  '  try { return 1; } finally { log("fin"); }',
  '}',
  '',
  'export { template, destruct, spread, caught, loop, classes, added, fib, wait, startup, shutdown, fin };',
].join('\n');

function createInstance(logs: string[]): MonoJS {
  const vm = new MonoJS();
  vm.registerHostModule('host')
    .function('add', (a: number, b: number) => a + b)
    .function('log', (message: string) => {
      logs.push(String(message));
    });
  return vm;
}

const CASES: Array<[string, any[]]> = [
  ['template', ['world']],
  ['destruct', [[1, 2, 3, 4]]],
  ['spread', [{ a: 1 }]],
  ['caught', []],
  ['loop', [[1, 2, 3]]],
  ['classes', []],
  ['added', []],
  ['fib', [10]],
  ['wait', []],
  ['startup', []],
  ['shutdown', []],
  ['fin', []],
];

describe('program bundles', () => {
  it('round-trips through JSON and executes equivalently', async () => {
    const logsA: string[] = [];
    const source = createInstance(logsA);
    source.registerVirtualModule('program.us', SOURCE);
    const nsA = source.run('program.us');

    const bundle = source.compileBundle(SOURCE, {
      path: 'program.us',
      hostManifest: [{ module: 'host', exports: ['add', 'log'] }],
    });

    expect(bundle.path).toBe('program.us');
    expect(bundle.requires).toEqual([
      { source: 'host', exportName: 'add', importType: 'named' },
      { source: 'host', exportName: 'log', importType: 'named' },
    ]);
    expect(bundle.constants.some((value) => value.type === 'symbol')).toBe(true);

    const json = JSON.parse(JSON.stringify(bundle)) as ProgramBundle;

    const logsB: string[] = [];
    const target = createInstance(logsB);

    expect(target.isCompiled('program.us')).toBe(false);
    target.verifyBundle(json);

    const nsB = target.loadBundle(json);

    expect(target.isCompiled('program.us')).toBe(true);

    for (const [name, args] of CASES) {
      const expected = await nsA[name](...args);
      const actual = await nsB[name](...args);
      expect(actual, name).toEqual(expected);
    }

    expect(await nsB.wait()).toBe(8);
    expect(await nsB.template('world')).toBe('hi world 2');
    expect(logsB).toEqual(logsA);
  });

  it('rejects bundles with mismatched versions', () => {
    const source = createInstance([]);
    source.registerVirtualModule('program.us', SOURCE);
    const bundle = source.compileBundle(SOURCE, {
      path: 'program.us',
      hostManifest: [{ module: 'host', exports: ['add', 'log'] }],
    });

    const mismatched = JSON.parse(JSON.stringify(bundle)) as ProgramBundle;
    mismatched.formatVersion = 999;

    const target = createInstance([]);
    expect(() => target.loadBundle(mismatched)).toThrow(VersionMismatchError);
    expect(() => target.loadBundle(mismatched)).toThrow(/formatVersion/);
  });

  it('rejects malformed code', () => {
    const source = createInstance([]);
    source.registerVirtualModule('program.us', SOURCE);
    const bundle = source.compileBundle(SOURCE, {
      path: 'program.us',
      hostManifest: [{ module: 'host', exports: ['add', 'log'] }],
    });

    const truncated = JSON.parse(JSON.stringify(bundle)) as any;
    truncated.template.initFunction.code = 'AAAAAA==';

    expect(() => createInstance([]).verifyBundle(truncated)).toThrow(InvalidBundleError);
  });

  it('rejects unknown opcodes', () => {
    const source = createInstance([]);
    source.registerVirtualModule('program.us', SOURCE);
    const bundle = source.compileBundle(SOURCE, {
      path: 'program.us',
      hostManifest: [{ module: 'host', exports: ['add', 'log'] }],
    });

    const corrupted = JSON.parse(JSON.stringify(bundle)) as any;
    const buf = Buffer.alloc(20);
    new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setInt32(0, 0x7fffffff, true);
    corrupted.template.initFunction.code = buf.toString('base64');

    expect(() => createInstance([]).verifyBundle(corrupted)).toThrow(InvalidBundleError);
    expect(() => createInstance([]).verifyBundle(corrupted)).toThrow(/Unknown opcode/);
  });

  it('rejects host imports missing from the manifest', () => {
    const source = createInstance([]);
    source.registerVirtualModule('program.us', SOURCE);

    expect(() =>
      source.compileBundle(SOURCE, {
        path: 'program.us',
        hostManifest: [{ module: 'host', exports: ['add'] }],
      })
    ).toThrow(InvalidBundleError);
  });

  it('compiles and loads an `export fun` declaration', async () => {
    const code = 'export fun ping() { return 1; }';
    const bundle = new MonoJS().compileBundle(code, { path: 'ping.us' });

    const ns = new MonoJS().loadBundle(JSON.parse(JSON.stringify(bundle)) as ProgramBundle);

    expect(await ns.ping()).toBe(1);
  });

  it('compiles and loads an `export async fun` declaration', async () => {
    const code = "export async fun startup(ctx) { return 'ok'; }";
    const bundle = new MonoJS().compileBundle(code, { path: 'startup.us' });

    const ns = new MonoJS().loadBundle(JSON.parse(JSON.stringify(bundle)) as ProgramBundle);

    expect(await ns.startup({})).toBe('ok');
  });
});
