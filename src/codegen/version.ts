// Increment when the enum in `opcodes.ts` changes in an incompatible way.
//
// v2: the operand order of the `in`/`delete` property opcodes was corrected to
// the canonical `dest, obj, key/const`. Bundles produced by v1 encode the old
// order, so they must be recompiled from `source` via self-heal.
export const OPCODES_VERSION = 2;

// Increment when the order/semantics of `initBuiltin` changes.
//
// v2: JSON/Math/Date, parseInt/parseFloat/isNaN/isFinite and Infinity/NaN were
// added to the protected global scope (new slots). Older bundles must be
// recompiled from `source` via self-heal.
export const BUILTINS_VERSION = 2;

// Increment when the encoded template shape changes.
export const FORMAT_VERSION = 1;

// Mirrors package.json "version". Kept as a literal because importing JSON
// from `src` has no single cross-target (node/browser) safe form here.
export const COMPILER_VERSION = '0.1.0-alpha.0';
