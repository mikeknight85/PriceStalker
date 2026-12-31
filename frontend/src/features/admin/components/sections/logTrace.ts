import type { SystemLogDetails } from '../../../../types/api';

/**
 * The steps of a log entry's process flow. `details` is stored as free-form
 * JSON, so a trace can also be a single string with `<br>` or newline breaks.
 */
export function logTraceSteps(details?: SystemLogDetails | null): string[] {
  const trace: unknown = details?.trace ?? details?.steps;
  if (typeof trace === 'string') {
    return trace.split(/<br\s*\/?>|\r?\n/i).filter(step => step.trim());
  }
  if (!Array.isArray(trace)) return [];
  return trace.map(step => (typeof step === 'string' ? step : JSON.stringify(step) ?? ''));
}
