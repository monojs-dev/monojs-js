/**
 * Guest functions are ordinary JS functions living in the same realm as the
 * host, so `Function.prototype.toString` would reveal the interpreter's own
 * closure source (internal names, host references in the closure comment
 * annotations) instead of the guest source.
 *
 * Guest functions are tracked in a `WeakSet` and only those are redacted; every
 * other function in the process keeps the native behaviour.
 */
const guestFunctions = new WeakSet<Function>();

let installed = false;

/** Register a function as guest code so its source is not exposed. */
export function markGuestFunction<T extends Function>(fn: T): T {
  guestFunctions.add(fn);
  return fn;
}

/**
 * Install a process-wide `Function.prototype.toString` guard (idempotent).
 * Guest functions return a placeholder; host functions are delegated to the
 * original implementation.
 */
export function installGuestFunctionToStringGuard(): void {
  if (installed) return;
  installed = true;

  const originalToString = Function.prototype.toString;

  const toString = function (this: unknown): string {
    if (typeof this === 'function' && guestFunctions.has(this)) {
      return 'function () { [guest code] }';
    }

    return originalToString.call(this);
  };

  Object.defineProperty(toString, 'name', { value: 'toString', configurable: true });
  Object.defineProperty(Function.prototype, 'toString', {
    value: toString,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}
