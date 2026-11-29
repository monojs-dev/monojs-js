import { RuntimeError } from '../errors';
import { GlobalScope } from './global-scope';

export function initBuiltin(globalScope: GlobalScope) {
  const ObjectNative = class ObjectNative extends Object {
    static getPrototypeOf(o: any): any {
      throw new RuntimeError('This operation is forbidden.');
    }
    static setPrototypeOf(o: any): any {
      throw new RuntimeError('This operation is forbidden.');
    }
    static getOwnPropertyDescriptor(o: any, p: PropertyKey): PropertyDescriptor | undefined {
      throw new RuntimeError('This operation is forbidden.');
    }
    static getOwnPropertyNames(o: any): string[] {
      throw new RuntimeError('This operation is forbidden.');
    }
    static create(o: object | null): any {
      throw new RuntimeError('This operation is forbidden.');
    }
    static defineProperty<T>(
      o: T,
      p: PropertyKey,
      attributes: PropertyDescriptor & ThisType<any>
    ): T {
      throw new RuntimeError('This operation is forbidden.');
    }
    static defineProperties<T>(o: T, properties: PropertyDescriptorMap & ThisType<any>): T {
      throw new RuntimeError('This operation is forbidden.');
    }
    static seal<T>(o: T): T {
      throw new RuntimeError('This operation is forbidden.');
    }
    static freeze<T extends Function>(f: T): T {
      throw new RuntimeError('This operation is forbidden.');
    }
    static preventExtensions<T>(o: T): T {
      throw new RuntimeError('This operation is forbidden.');
    }
  };
  Object.defineProperty(ObjectNative, 'name', { value: 'Object' });
  Object.freeze(ObjectNative);

  globalScope.registerProtected('Object', ObjectNative);

  const ArrayNative = class ArrayNative extends Array {};
  Object.defineProperty(ArrayNative, 'name', { value: 'Array' });
  Object.freeze(ArrayNative);

  globalScope.registerProtected('Array', ArrayNative);

  const StringNative = class StringNative extends String {};
  Object.defineProperty(StringNative, 'name', { value: 'String' });
  Object.freeze(StringNative);

  globalScope.registerProtected('String', StringNative);

  const NumberNative = class NumberNative extends Number {};
  Object.defineProperty(NumberNative, 'name', { value: 'Number' });
  Object.freeze(NumberNative);

  globalScope.registerProtected('Number', NumberNative);

  const BooleanNative = class BooleanNative extends Boolean {};
  Object.defineProperty(BooleanNative, 'name', { value: 'Boolean' });
  Object.freeze(BooleanNative);

  globalScope.registerProtected('Boolean', BooleanNative);

  class ErrorNative extends Error {
    constructor(message?: string) {
      super(message);
    }

    get name() {
      return 'Error';
    }
  }
  Object.freeze(ErrorNative);
  globalScope.registerProtected('Error', ErrorNative);

  function SymbolNative(description?: string) {
    return Symbol(description);
  }
  Object.defineProperty(SymbolNative, 'name', { value: 'Symbol' });

  Object.defineProperty(SymbolNative, 'iterator', { value: Symbol.iterator });
  Object.defineProperty(SymbolNative, 'asyncIterator', { value: Symbol.asyncIterator });
  Object.defineProperty(SymbolNative, 'toStringTag', { value: Symbol.toStringTag });
  Object.defineProperty(SymbolNative, 'dispose', { value: Symbol.dispose });
  Object.defineProperty(SymbolNative, 'asyncDispose', { value: Symbol.asyncDispose });
  Object.freeze(SymbolNative);

  globalScope.registerProtected('Symbol', SymbolNative);

  globalScope.registerProtected('Map', Map);
  globalScope.registerProtected('Set', Set);

  const PromiseNative = class PromiseNative<T> extends Promise<T> {
    constructor(
      executor: (
        resolve: (value: T | PromiseLike<T>) => void,
        reject: (reason?: any) => void
      ) => void
    ) {
      super(executor);
    }
  };
  Object.defineProperty(PromiseNative, 'name', { value: 'Promise' });
  Object.freeze(PromiseNative);
  globalScope.registerProtected('Promise', PromiseNative);

  const consoleNative = Object.defineProperties(
    {},
    {
      assert: { value: (...args: any[]) => console.assert.apply(null, args as any) },
      clear: { value: () => console.clear() },
      count: { value: (...args: any[]) => console.count(...args) },
      countReset: { value: (...args: any[]) => console.countReset(...args) },
      debug: { value: (...args: any[]) => console.debug(...args) },
      dir: { value: (...args: any[]) => console.dir.apply(null, args as any) },
      dirxml: { value: (...args: any[]) => console.dirxml(...args) },
      error: { value: (...args: any[]) => console.error(...args) },
      group: { value: (...args: any[]) => console.group(...args) },
      groupCollapsed: { value: (...args: any[]) => console.groupCollapsed(...args) },
      groupEnd: { value: () => console.groupEnd() },
      info: { value: (...args: any[]) => console.info(...args) },
      log: { value: (...args: any[]) => console.log(...args) },
      table: { value: (...args: any[]) => console.table.apply(null, args as any) },
      time: { value: (...args: any[]) => console.time(...args) },
      timeEnd: { value: (...args: any[]) => console.timeEnd(...args) },
      timeLog: { value: (...args: any[]) => console.timeLog(...args) },
      trace: { value: (...args: any[]) => console.trace(...args) },
      warn: { value: (...args: any[]) => console.warn(...args) },
      profile: { value: (...args: any[]) => console.profile(...args) },
      profileEnd: { value: (...args: any[]) => console.profileEnd(...args) },
      timeStamp: { value: (...args: any[]) => console.timeStamp(...args) },
    }
  );
  Object.freeze(consoleNative);
  globalScope.registerProtected('console', consoleNative);

  // JSON: parse безопасен; stringify — без вызова геттеров/toJSON (anti re-entrancy)
  const jsonStringify = (value: any): string | undefined => {
    const seen = new WeakSet<object>();
    const enc = (v: any): any => {
      if (v === null) return null;
      const t = typeof v;
      if (t === 'string' || t === 'boolean') return v;
      if (t === 'number') return Number.isFinite(v) ? v : null;
      if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
      if (t === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
      if (v instanceof Date) {
        const time = Date.prototype.getTime.call(v as Date);
        return Number.isNaN(time) ? null : Date.prototype.toISOString.call(v as Date);
      }
      if (Array.isArray(v)) {
        if (seen.has(v)) throw new TypeError('Converting circular structure to JSON');
        seen.add(v);
        const out: any[] = [];
        for (let i = 0; i < v.length; i++) {
          const e = enc(v[i]);
          out.push(e === undefined ? null : e);
        }
        seen.delete(v);
        return out;
      }
      if (t === 'object') {
        if (seen.has(v)) throw new TypeError('Converting circular structure to JSON');
        seen.add(v);
        const out: Record<string, any> = {};
        for (const key of Object.keys(v)) {
          const desc = Object.getOwnPropertyDescriptor(v, key);
          if (!desc) continue;
          if (desc.get || desc.set) continue; // не вызываем геттеры
          const e = enc(desc.value);
          if (e !== undefined) out[key] = e;
        }
        seen.delete(v);
        return out;
      }
      return undefined;
    };
    const result = enc(value);
    return result === undefined ? undefined : JSON.stringify(result);
  };

  const JSONNative = Object.freeze({
    parse: (text: string) => JSON.parse(text),
    stringify: (value: any) => jsonStringify(value),
  });
  globalScope.registerProtected('JSON', JSONNative);

  const MathNative = Object.freeze(
    Object.fromEntries(Object.getOwnPropertyNames(Math).map((k) => [k, (Math as any)[k]]))
  );
  globalScope.registerProtected('Math', MathNative);

  class DateNative extends Date {}
  Object.defineProperty(DateNative, 'name', { value: 'Date' });
  Object.freeze(DateNative);
  globalScope.registerProtected('Date', DateNative);

  globalScope.registerProtected('parseInt', parseInt);
  globalScope.registerProtected('parseFloat', parseFloat);
  globalScope.registerProtected('isNaN', isNaN);
  globalScope.registerProtected('isFinite', isFinite);
  globalScope.registerProtected('Infinity', Infinity);
  globalScope.registerProtected('NaN', NaN);
}
