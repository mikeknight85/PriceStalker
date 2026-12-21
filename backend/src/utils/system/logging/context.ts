import { AsyncLocalStorage } from 'node:async_hooks';

export interface LogContext {
  requestId?: string;
  userId?: number;
}

const logStorage = new AsyncLocalStorage<LogContext>();

/**
 * Runs `fn` with `ctx` merged onto any active parent logging context.
 */
export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
  const parent = logStorage.getStore();
  const merged: LogContext = parent ? { ...parent, ...ctx } : { ...ctx };
  return logStorage.run(merged, fn);
}

/**
 * Returns the active request/scrape logging context, if any.
 */
export function getLogContext(): LogContext | undefined {
  return logStorage.getStore();
}
