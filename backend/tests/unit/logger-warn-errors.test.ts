import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';

/**
 * `logger.warn` used to store an Error as `{"name":"AxiosError"}`, because
 * `message` and `stack` are non-enumerable (#398). Keeping them must not bring
 * the credentials an Axios error carries along with it.
 */

const { saveToDb, appendFileSync } = vi.hoisted(() => ({
  saveToDb: vi.fn().mockResolvedValue(undefined),
  appendFileSync: vi.fn(),
}));

vi.mock('../../src/utils/system/logging/persistence', () => ({
  saveToDb,
  initLoggerPersistence: () => {},
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, default: { ...actual, existsSync: () => true, appendFileSync } };
});

/** `details` as it is written to `system_logs`. */
const storedDetails = () => JSON.parse(JSON.stringify(saveToDb.mock.calls[0][3]));

describe('logger.warn with an Error', () => {
  const consoleWarn = vi.spyOn(console, 'warn');
  let logger: typeof import('../../src/utils/system/logging/logger').logger;

  beforeEach(async () => {
    // The shared setup file has already loaded the logger, without the mocks above.
    vi.resetModules();
    ({ logger } = await import('../../src/utils/system/logging/logger'));
    vi.stubEnv('LOG_LEVEL', 'info');
    vi.stubEnv('CONSOLE_LOG_LEVEL', undefined);
    vi.stubEnv('FILE_LOG_LEVEL', undefined);
    vi.stubEnv('DB_LOG_LEVEL', undefined);
    vi.clearAllMocks();
    consoleWarn.mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps the message and stack', () => {
    logger.warn('refresh failed', 'Scheduler', new Error('timeout of 10000ms exceeded'));

    const details = storedDetails();
    expect(details.error).toBe('timeout of 10000ms exceeded');
    expect(details.stack).toContain('logger-warn-errors.test');
  });

  it('falls back to the code when the message is empty', () => {
    // What Node raises when localhost is refused on both ::1 and 127.0.0.1.
    const refused = Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' });
    logger.warn('refresh failed', 'Scheduler', refused);

    expect(storedDetails().error).toBe('ECONNREFUSED');
  });

  it('writes no credential from an Axios error to any sink', () => {
    const config = {
      url: 'https://provider.example/models?key=query-secret',
      headers: new AxiosHeaders({ Authorization: 'Bearer header-secret', 'x-api-key': 'header-secret' }),
      proxy: { host: 'proxy.example', port: 3128, auth: { username: 'u', password: 'proxy-secret' } },
    };
    const error = new AxiosError(
      'connect ECONNREFUSED http://user:url-secret@ollama.example:11434',
      'ECONNREFUSED',
      config,
      { path: '/models?key=query-secret' }
    );
    // The stack repeats the message, so it needs scrubbing as well.
    expect(error.stack).toContain('url-secret');

    logger.warn('refresh failed', 'Scheduler', error);

    const details = storedDetails();
    expect(Object.keys(details).sort()).toEqual(['error', 'stack']);
    expect(details.error).toBe('connect ECONNREFUSED http://[REDACTED]:[REDACTED]@ollama.example:11434');
    expect(details.stack).toContain('[REDACTED]:[REDACTED]@ollama.example');

    expect(consoleWarn).toHaveBeenCalled();
    expect(appendFileSync).toHaveBeenCalled();
    const everySink = JSON.stringify([
      saveToDb.mock.calls,
      consoleWarn.mock.calls,
      appendFileSync.mock.calls,
    ]);
    expect(everySink).not.toMatch(/(query|header|proxy|url)-secret/);
  });

  it('still passes plain details through', () => {
    logger.warn('something odd', 'Products', { product_id: 7, api_key: 'sk-plain' });

    expect(storedDetails()).toEqual({ product_id: 7, api_key: '[REDACTED]' });
  });
});
