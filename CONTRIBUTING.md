# Contributing

Thanks for your interest in MonoJS!

## Prerequisites

- Node.js >= 18
- npm

## Setup

```bash
git clone https://github.com/monojs-dev/monojs-js.git
cd monojs-js
npm install
```

## Build and test

```bash
npm run build   # dist/node, dist/browser, dist/types
npm test        # vitest run
npm run format  # prettier
```

Please make sure `npm run build` and `npm test` are green before opening a PR.

## Project layout

- `src/parser` — tokenizer and parser producing the AST.
- `src/codegen` — bytecode compiler (opcodes, allocator, emitter).
- `src/vm` — register-based interpreter, builtins, call frames.
- `src/module` — module resolver/linker/loader and bundle (de)serializer.
- `src/source-preprocessors` — source-to-source passes (dialect sugar, etc.).

## Guidelines

- Keep the public API stable where possible. This is alpha, but avoid gratuitous
  breaking changes.
- Add a test for new opcodes, language features, or security-relevant behavior.
- Security-sensitive changes (isolation, capability boundaries, builtins) get
  extra scrutiny — describe the threat model in the PR.
- Run `npm run format` before committing.

## License of contributions

By submitting a pull request you agree that your contribution is licensed under
the MIT license, the same as the project.
