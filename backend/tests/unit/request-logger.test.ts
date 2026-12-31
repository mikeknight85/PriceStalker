import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'events';

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock('../../src/utils/system/logging/logger', () => ({
  logger: mockLogger,
}));

import { requestLogger } from '../../src/utils/system/logging/middleware';

function simulateRequest(originalUrl: string, statusCode: number, method = 'GET') {
  const req = { method, originalUrl };
  const res = new EventEmitter() as EventEmitter & { statusCode: number };
  res.statusCode = statusCode;
  const next = vi.fn();

  requestLogger(req, res, next);
  expect(next).toHaveBeenCalledOnce();
  res.emit('finish');
}

describe('requestLogger', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('logs non-polling 401 responses at INFO instead of WARN', () => {
    simulateRequest('/api/products/items', 401);

    expect(mockLogger.info).toHaveBeenCalledOnce();
    expect(mockLogger.info.mock.calls[0][1]).toBe('HTTP');
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('logs polling-route 401 responses at DEBUG instead of WARN', () => {
    simulateRequest('/api/notifications/recent?limit=1', 401);

    expect(mockLogger.debug).toHaveBeenCalledOnce();
    expect(mockLogger.debug.mock.calls[0][1]).toBe('HTTP');
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.info).not.toHaveBeenCalled();
  });

  it('still suppresses successful ignored routes', () => {
    simulateRequest('/api/notifications/recent?limit=1', 200);

    expect(mockLogger.info).not.toHaveBeenCalled();
    expect(mockLogger.debug).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it.each([403, 404, 500])('still logs %i responses at WARN', (statusCode) => {
    simulateRequest('/api/products/items', statusCode);

    expect(mockLogger.warn).toHaveBeenCalledOnce();
    expect(mockLogger.warn.mock.calls[0][1]).toBe('HTTP');
  });

  it('logs 500 on a polling route at WARN', () => {
    simulateRequest('/api/notifications/recent?limit=1', 500);

    expect(mockLogger.warn).toHaveBeenCalledOnce();
    expect(mockLogger.warn.mock.calls[0][1]).toBe('HTTP');
  });

  it('keeps POST /api/auth/login 401 responses at WARN', () => {
    simulateRequest('/api/auth/login', 401, 'POST');

    expect(mockLogger.warn).toHaveBeenCalledOnce();
    expect(mockLogger.warn.mock.calls[0][1]).toBe('HTTP');
    expect(mockLogger.info).not.toHaveBeenCalled();
  });
});
