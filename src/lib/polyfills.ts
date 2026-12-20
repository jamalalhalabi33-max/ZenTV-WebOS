/**
 * Non-enumerable, isolated runtime polyfills for older LG webOS TV Chromium engines
 * (e.g. webOS 5.x / Chromium 68 on OLED55CX6LA). Every polyfill is guarded and defined
 * non-enumerably so prototype iteration in third-party libraries is never affected.
 */
(() => {
  function defineNonEnum(target: object, key: string, value: unknown): void {
    try {
      Object.defineProperty(target, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    } catch {
      // Ignore if host object or prototype property is non-configurable
    }
  }

  try {
    const g = (typeof window !== 'undefined' ? window : self) as unknown as Record<string, unknown>;
    if (typeof g.globalThis === 'undefined') {
      defineNonEnum(g, 'globalThis', g);
    }

    if (typeof g.queueMicrotask !== 'function') {
      defineNonEnum(g, 'queueMicrotask', (cb: () => void) => {
        Promise.resolve()
          .then(cb)
          .catch((err) => {
            setTimeout(() => {
              throw err;
            }, 0);
          });
      });
    }
  } catch {
    // Ignore global object restriction
  }

  try {
    if (typeof Object.fromEntries !== 'function') {
      defineNonEnum(
        Object,
        'fromEntries',
        function fromEntries<T = unknown>(
          iterable: Iterable<readonly [PropertyKey, T]>
        ): Record<string, T> {
          const obj: Record<string, T> = {};
          for (const pair of iterable) {
            if (pair != null) {
              obj[String(pair[0])] = pair[1];
            }
          }
          return obj;
        }
      );
    }
  } catch {
    // Ignore
  }

  try {
    if (typeof Promise.allSettled !== 'function') {
      defineNonEnum(
        Promise,
        'allSettled',
        function allSettled<T>(
          promises: Iterable<T | PromiseLike<T>>
        ): Promise<Array<PromiseSettledResult<Awaited<T>>>> {
          return Promise.all(
            Array.from(promises, (p) =>
              Promise.resolve(p).then(
                (value): PromiseFulfilledResult<Awaited<T>> => ({
                  status: 'fulfilled',
                  value: value as Awaited<T>,
                }),
                (reason): PromiseRejectedResult => ({
                  status: 'rejected',
                  reason,
                })
              )
            )
          );
        }
      );
    }
  } catch {
    // Ignore
  }

  try {
    const arrayProto = Array.prototype as unknown as Record<string, unknown>;
    if (typeof arrayProto.flat !== 'function') {
      defineNonEnum(Array.prototype, 'flat', function flat(this: unknown[], depth = 1): unknown[] {
        const out: unknown[] = [];
        const flatten = (arr: unknown[], d: number) => {
          for (let i = 0; i < arr.length; i++) {
            if (!(i in arr)) continue;
            const item = arr[i];
            if (Array.isArray(item) && d > 0) {
              flatten(item, d - 1);
            } else {
              out.push(item);
            }
          }
        };
        flatten(this, depth);
        return out;
      });
    }

    if (typeof arrayProto.flatMap !== 'function') {
      defineNonEnum(
        Array.prototype,
        'flatMap',
        function flatMap<T, U>(
          this: T[],
          fn: (v: T, idx: number, arr: T[]) => U | ReadonlyArray<U>,
          thisArg?: unknown
        ): U[] {
          const out: U[] = [];
          for (let i = 0; i < this.length; i++) {
            if (!(i in this)) continue;
            const mapped = fn.call(thisArg, this[i], i, this);
            if (Array.isArray(mapped)) {
              for (let j = 0; j < mapped.length; j++) out.push(mapped[j]);
            } else {
              out.push(mapped as U);
            }
          }
          return out;
        }
      );
    }

    if (typeof arrayProto.at !== 'function') {
      defineNonEnum(Array.prototype, 'at', function at(this: unknown[], index: number): unknown {
        const n = Math.trunc(index) || 0;
        const k = n < 0 ? this.length + n : n;
        if (k < 0 || k >= this.length) return undefined;
        return this[k];
      });
    }
  } catch {
    // Ignore
  }

  try {
    const strProto = String.prototype as unknown as Record<string, unknown>;
    if (typeof strProto.at !== 'function') {
      defineNonEnum(String.prototype, 'at', function at(
        this: string,
        index: number
      ): string | undefined {
        const n = Math.trunc(index) || 0;
        const k = n < 0 ? this.length + n : n;
        if (k < 0 || k >= this.length) return undefined;
        return this.charAt(k);
      });
    }

    if (typeof strProto.replaceAll !== 'function') {
      defineNonEnum(
        String.prototype,
        'replaceAll',
        function replaceAll(
          this: string,
          search: string | RegExp,
          replacement: string | ((substring: string, ...args: unknown[]) => string)
        ): string {
          if (search instanceof RegExp) {
            if (!search.global) {
              throw new TypeError('replaceAll must be called with a global RegExp');
            }
            return this.replace(search, replacement as string);
          }
          if (search === '') {
            return typeof replacement === 'string'
              ? replacement + this.split('').join(replacement) + replacement
              : this;
          }
          return this.split(search).join(typeof replacement === 'string' ? replacement : '');
        }
      );
    }

    if (typeof strProto.matchAll !== 'function') {
      defineNonEnum(String.prototype, 'matchAll', function matchAll(
        this: string,
        regex: RegExp
      ): IterableIterator<RegExpExecArray> {
        const sourceStr = String(this);
        const flags = regex.flags.indexOf('g') >= 0 ? regex.flags : `${regex.flags}g`;
        const copy = new RegExp(regex.source, flags);
        copy.lastIndex = regex.lastIndex;
        const iterator: IterableIterator<RegExpExecArray> = {
          next(): IteratorResult<RegExpExecArray> {
            const match = copy.exec(sourceStr);
            if (match === null) {
              return { value: undefined as unknown as RegExpExecArray, done: true };
            }
            if (match[0] === '') {
              copy.lastIndex++;
            }
            return { value: match, done: false };
          },
          [Symbol.iterator]() {
            return this;
          },
        };
        return iterator;
      });
    }
  } catch {
    // Ignore
  }
})();
export {};
