/**
 * Runtime polyfills for older LG webOS TV Chromium engines (e.g. webOS 5.x / Chromium 68
 * on OLED55CX6LA, and webOS 4.x / Chromium 53) so React 19 and utility code never throw
 * missing-method TypeErrors on boot or playback.
 */
(() => {
  const g = (typeof window !== 'undefined' ? window : self) as unknown as Record<string, unknown>;

  if (typeof g.globalThis === 'undefined') {
    g.globalThis = g;
  }

  if (typeof g.queueMicrotask !== 'function') {
    g.queueMicrotask = (cb: () => void) => {
      Promise.resolve()
        .then(cb)
        .catch((err) => {
          setTimeout(() => {
            throw err;
          }, 0);
        });
    };
  }

  if (typeof Object.fromEntries !== 'function') {
    Object.fromEntries = function fromEntries<T = unknown>(
      iterable: Iterable<readonly [PropertyKey, T]>
    ): Record<string, T> {
      const obj: Record<string, T> = {};
      for (const pair of iterable) {
        if (pair != null) {
          obj[String(pair[0])] = pair[1];
        }
      }
      return obj;
    };
  }

  if (typeof Promise.allSettled !== 'function') {
    Promise.allSettled = function allSettled<T>(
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
    };
  }

  const arrayProto = Array.prototype as unknown as Record<string, unknown>;

  if (typeof arrayProto.flat !== 'function') {
    arrayProto.flat = function flat(this: unknown[], depth = 1): unknown[] {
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
    };
  }

  if (typeof arrayProto.flatMap !== 'function') {
    arrayProto.flatMap = function flatMap<T, U>(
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
    };
  }

  if (typeof arrayProto.at !== 'function') {
    arrayProto.at = function at(this: unknown[], index: number): unknown {
      const n = Math.trunc(index) || 0;
      const k = n < 0 ? this.length + n : n;
      if (k < 0 || k >= this.length) return undefined;
      return this[k];
    };
  }

  const strProto = String.prototype as unknown as Record<string, unknown>;

  if (typeof strProto.at !== 'function') {
    strProto.at = function at(this: string, index: number): string | undefined {
      const n = Math.trunc(index) || 0;
      const k = n < 0 ? this.length + n : n;
      if (k < 0 || k >= this.length) return undefined;
      return this.charAt(k);
    };
  }

  if (typeof strProto.replaceAll !== 'function') {
    strProto.replaceAll = function replaceAll(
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
    };
  }

  if (typeof strProto.matchAll !== 'function') {
    strProto.matchAll = function* matchAll(
      this: string,
      regex: RegExp
    ): IterableIterator<RegExpExecArray> {
      const flags = regex.flags.indexOf('g') >= 0 ? regex.flags : `${regex.flags}g`;
      const copy = new RegExp(regex.source, flags);
      copy.lastIndex = regex.lastIndex;
      let match: RegExpExecArray | null;
      while ((match = copy.exec(this)) !== null) {
        yield match;
        if (match[0] === '') {
          copy.lastIndex++;
        }
      }
    };
  }
})();
export {};
