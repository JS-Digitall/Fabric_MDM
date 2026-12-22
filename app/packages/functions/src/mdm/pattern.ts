// Rule patterns are written by delegated administrators: every check runs under a time limit, so a backtracking
// pattern cannot block the process.
import vm from 'node:vm';

/** null = out of time. */
export type Matcher = (pattern: string, value: string) => boolean | null;

export const compilePattern = (p: string) => new RegExp(p, 'i');

/** A pattern that timed out is not tried again; after `maxTimeouts` no pattern runs any more. */
export function patternMatcher(limitMs = 1000, maxTimeouts = 3): Matcher {
  const context = vm.createContext(Object.create(null));
  // shortcut: one guarded call per value (about 0.2 ms); check in batches if the load test shows Validate all is too slow
  const script = new vm.Script('re.test(v)');
  const compiled = new Map<string, RegExp | null>(); // null = timed out
  let timeouts = 0;
  return (pattern, value) => {
    if (timeouts >= maxTimeouts) return null;
    let re = compiled.get(pattern);
    if (re === null) return null;
    if (!re) compiled.set(pattern, (re = compilePattern(pattern)));
    context.re = re;
    context.v = value;
    try {
      return script.runInContext(context, { timeout: limitMs }) as boolean;
    } catch (e) {
      // not an `instanceof Error` here: it comes from the other realm
      if ((e as { code?: string }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
      timeouts++;
      compiled.set(pattern, null);
      return null;
    }
  };
}
