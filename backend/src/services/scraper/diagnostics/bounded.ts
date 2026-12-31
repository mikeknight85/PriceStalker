import vm from 'node:vm';

/** A selector that would hold up the whole server for longer than we allow. */
export class SelectorTooSlowError extends Error {
  readonly statusCode = 400;
  constructor(selector: string) {
    super(`The selector "${selector.slice(0, 120)}" takes too long on this page. Checks would stall on it, so it was not used.`);
    this.name = 'SelectorTooSlowError';
  }
}

const sandbox: { run: (() => void) | null } = { run: null };
const context = vm.createContext(sandbox);
const script = new vm.Script('run()');

/**
 * Runs synchronous work with a time limit.
 *
 * A regular expression or XPath typed into the inspector runs on the event loop,
 * where a badly backtracking one would stop every request and price check. The
 * `vm` timeout is the one way to interrupt that from the same thread. The work is
 * our own code; this is a clock, not a security boundary.
 */
export function runBounded<T>(work: () => T, selector: string, timeoutMs = 1500): T {
  let value: T | undefined;
  sandbox.run = () => { value = work(); };
  try {
    script.runInContext(context, { timeout: Math.max(1, Math.floor(timeoutMs)) });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new SelectorTooSlowError(selector);
    throw error;
  } finally {
    sandbox.run = null;
  }
  return value as T;
}
