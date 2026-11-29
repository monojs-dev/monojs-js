# MonoJS

> A portable, register-based bytecode VM for safely running untrusted JavaScript.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#status)

MonoJS compiles a JavaScript subset to portable bytecode and executes it in a sandboxed register-based VM. Guest code never sees host globals (`window`, `document`, `globalThis`, `process`, the filesystem or the network) — it can only call functions the host explicitly binds.

- **Node.js and browser** — one API, two builds.
- **Portable bytecode** — a serialized program bundle you can store and ship.
- **Host-driven capabilities** — the host decides exactly which modules and exports a program may use.
- **Practical language** — classes, `async`/`await`, `try`/`catch`/`finally`, `for-of`/`for-await`, modules, destructuring, spread, optional chaining and template literals.

---

## Why

Any system that runs code it did not write needs isolation: plugin systems, multi-tenant apps, server-generated UI, ETL pipelines, rule engines, spreadsheet formulas, GIS processing, and more. In-process `eval` and Node's `vm` module are escape hatches, not sandboxes. MonoJS provides a small, auditable interpreter with explicit capability boundaries.

---

## Install

```bash
npm install monojs
```

From source:

```bash
git clone https://github.com/monojs-dev/monojs-js.git
cd monojs-js
npm install
npm run build
npm test
```

## Quick start

```ts
import { MonoJS } from 'monojs';

const vm = new MonoJS();

const result = vm.evaluate(`
  const greet = (name) => 'hello, ' + name;
  greet('world');
`);

console.log(result); // 'hello, world'
```

Programs can also be linked as modules:

```ts
import { MonoJS } from 'monojs';

const vm = new MonoJS();

vm.registerVirtualModule('greet.js', `export const greet = (name) => 'hello, ' + name;`);

const { greet } = vm.run('greet.js');
console.log(greet('world')); // 'hello, world'
```

---

## Host bindings

Guest code has **no** ambient capabilities. The host registers modules and decides what the program can reach:

```ts
import { MonoJS } from 'monojs';

const vm = new MonoJS();

// Register a host module; only the exports you add are reachable.
const db = vm.registerHostModule('db');
db.function('find', async (id: string) => ({ id, name: 'example' }));

vm.registerVirtualModule(
  'lookup.js',
  `
  import { find } from 'db';
  export const run = (id) => find(id);
  `
);

const { run } = vm.run('lookup.js');
console.log(await run('42')); // { id: '42', name: 'example' }
```

### Compiled bundles

For stored or shipped programs, compile once and pin the allowed surface with a host manifest:

```ts
const bundle = vm.compileBundle(source, {
  path: 'lookup',
  hostManifest: [{ module: 'db', exports: ['find'] }],
});

// later, in another process or host:
const { run } = vm.loadBundle(bundle);
```

Bundles carry `formatVersion`, `opcodesVersion`, `builtinsVersion` and `compilerVersion`. A bundle compiled against a different version is rejected (`VersionMismatchError`) and must be recompiled from source. Use `vm.verifyBundle(bundle)` to validate without executing.

---

## Options

| Option                   | Default                 | Meaning                                       |
| ------------------------ | ----------------------- | --------------------------------------------- |
| `maxCallDepth`           | `5000`                  | Maximum call-stack depth.                     |
| `maxLoopIterations`      | `10_000_000`            | Loop-iteration budget.                        |
| `maxExecutionMs`         | `0` (unlimited)         | Wall-clock budget in milliseconds.            |
| `printBytecode`          | `false`                 | Disassemble compiled programs to the console. |
| `allowImportExpressions` | `false`                 | Allow dynamic `import()` expressions.         |
| `resolver`               | virtual-module resolver | Custom module resolver.                       |

```ts
const vm = new MonoJS({ maxCallDepth: 2000, maxExecutionMs: 5000 });
```

---

## Language subset

MonoJS implements a practical JavaScript subset, not the entire language:

- `fun name(args) { ... }` is shorthand for a function declaration; `async fun` for async ones. Regular `function` declarations, arrow functions and function expressions also work.
- `export fun`, `export const`, `export default` and `export { ... }` are supported.
- Rejected at compile or run time: `__proto__` / `prototype` / `constructor` abuse, undefined variables, assignment to `const`, and use before initialization (TDZ).

**Known limitations (alpha):** private class fields (`#x`), some `Object` / `Promise` APIs, `WeakMap` / `WeakSet`. See `src/vm/builtin.ts` for the exact builtin surface.

---

## Security model

- Guest code runs on a custom interpreter with its own registers and stack — not `eval`, not Node's `vm`.
- No ambient `globalThis`, `process`, `require`, DOM, filesystem or network.
- Every capability is an explicit host binding; nothing is reachable unless the host exposed it.
- Compile-time checks reject unsafe constructs; runtime checks enforce call-depth, loop and time limits.

The VM isolates the interpreter, but the **host bindings define the real attack surface**. Expose the minimum and validate inputs on the host side.

To report a vulnerability, see [SECURITY.md](https://github.com/monojs-dev/monojs-js/blob/main/SECURITY.md).

---

## Architecture

```mermaid
flowchart LR
    SRC["JS / TS source"] --> C["Compiler"]
    C --> BC["Bytecode bundle"]
    BC --> VM["Register-based VM"]
    VM --> H["Host bindings"]
    H --> APP["Host application"]
```

---

## Status

**Alpha — the API may change.**

- ✅ Core language, classes, `async`/`await`, modules, sandboxed builtins.
- ✅ Serialized program bundles with version checks and host manifests.
- 🚧 Planned: broader language coverage, benchmarks, documentation, ports (Go / C VM).

---

## Integrations

The VM is host-agnostic. Typical uses:

- Server-side logic and rule engines (e.g. the **DS Engine** program runtime).
- ETL / GIS transformation pipelines.
- Plugin systems and multi-tenant sandboxes.
- Server-generated UI component models (Vue / React / Svelte) — one use case among many.

---

## Contributing

Issues and PRs are welcome. See [CONTRIBUTING.md](https://github.com/monojs-dev/monojs-js/blob/main/CONTRIBUTING.md) for setup and guidelines. The project is in alpha, so please open an issue before large changes.

## License

MIT © Dmitriy Martyushev
