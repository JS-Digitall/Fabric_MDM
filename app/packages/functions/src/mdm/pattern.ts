// Rule patterns are written by delegated administrators: every check runs under a time limit, so a backtracking
// pattern cannot block the process.
import vm from 'node:vm';

/** null = out of time. */
export type Matcher = (pattern: string, value: string) => boolean | null;

export const compilePattern = (p: string) => new RegExp(p, 'i');

/** A pattern that timed out is not tried again; once slow checks have cost `maxTimeouts * limitMs`, no pattern runs any more. */
export function patternMatcher(limitMs = 1000, maxTimeouts = 3): Matcher {
  const context = vm.createContext(Object.create(null));
  // shortcut: one guarded call per value (about 0.2 ms); check in batches if the load test shows Validate all is too slow
  const script = new vm.Script('re.test(v)');
  const compiled = new Map<string, RegExp | null>(); // null = timed out
  let lost = 0; // ms spent on slow checks; checks under 100 ms add nothing, so long harmless runs are not stopped
  return (pattern, value) => {
    if (lost >= maxTimeouts * limitMs) return null;
    let re = compiled.get(pattern);
    if (re === null) return null;
    if (!re) compiled.set(pattern, (re = compilePattern(pattern)));
    context.re = re;
    context.v = value;
    const start = performance.now();
    try {
      const hit = script.runInContext(context, { timeout: limitMs }) as boolean;
      const ms = performance.now() - start;
      if (ms >= 100) lost += ms;
      return hit;
    } catch (e) {
      // not an `instanceof Error` here: it comes from the other realm
      if ((e as { code?: string }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
      lost += limitMs;
      compiled.set(pattern, null);
      return null;
    }
  };
}
