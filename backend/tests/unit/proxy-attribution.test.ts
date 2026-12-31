import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyTransportError, describeUnavailableReason } from '../../src/types/availability';
import { ProxyError } from '../../src/services/scraper/transport/errors';
import {
  getProxyCircuitRemainingMs,
  isProxyCircuitOpen,
  recordProxyFailure,
  recordProxySuccess,
  resetProxyCircuits,
} from '../../src/services/scraper/transport/proxyCircuitBreaker';
import { probeProxyDirect } from '../../src/services/domain/system/proxyProbe';
import { scrubUrlCredentials } from '../../src/utils/system/logging/scrubber';
import { systemService } from '../../src/services/domain/system';
import { systemSettingsRepository } from '../../src/models';

describe('Issue #344: Proxy attribution, circuit breaker, probe, and trimming', () => {
  afterEach(() => {
    resetProxyCircuits();
    vi.restoreAllMocks();
  });

  it('classifies ProxyError as proxy_failure rather than remote_scraper_failure', () => {
    const err = new ProxyError('Proxy http://tinyproxy:8888 accepted TCP but did not respond to CONNECT', 'PROXY_TIMEOUT');
    expect(classifyTransportError(err)).toBe('proxy_failure');
    expect(describeUnavailableReason('proxy_failure')).toContain('proxy');

    const genericRemoteErr = new Error('Browser Scraper failed (500): net::ERR_TIMED_OUT at https://example.com');
    expect(classifyTransportError(genericRemoteErr)).toBe('remote_scraper_failure');
  });

  it('opens proxy circuit after 3 consecutive failures and resets on success or cooldown', () => {
    const proxy = 'http://user:pass@tinyproxy:8888';
    const t0 = 1_000_000;

    expect(isProxyCircuitOpen(proxy, t0)).toBe(false);
    expect(recordProxyFailure(proxy, t0)).toBe(false);
    expect(recordProxyFailure(proxy, t0 + 100)).toBe(false);
    expect(recordProxyFailure(proxy, t0 + 200)).toBe(true);

    expect(isProxyCircuitOpen(proxy, t0 + 1000)).toBe(true);
    expect(getProxyCircuitRemainingMs(proxy, t0 + 1000)).toBeGreaterThan(0);

    // After 60s cooldown, circuit closes
    expect(isProxyCircuitOpen(proxy, t0 + 61_000)).toBe(false);

    // Success clears circuit immediately
    recordProxyFailure(proxy, t0);
    recordProxyFailure(proxy, t0);
    recordProxyFailure(proxy, t0);
    expect(isProxyCircuitOpen(proxy, t0)).toBe(true);
    recordProxySuccess(proxy);
    expect(isProxyCircuitOpen(proxy, t0)).toBe(false);
  });

  it('probeProxyDirect succeeds on HTTP 200 CONNECT and detects stalled CONNECT / 407', async () => {
    const server = net.createServer((socket) => {
      socket.once('data', (data) => {
        const req = data.toString('utf8');
        if (req.includes('auth-fail.test')) {
          socket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        } else if (req.includes('early-close.test')) {
          socket.end();
        } else if (req.includes('stall.test')) {
          // Accept TCP and read CONNECT, but never respond (simulates tinyproxy MaxClients)
        } else {
          socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    const proxyUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const okRes = await probeProxyDirect(proxyUrl, 'example.com', 443, 1000);
      expect(okRes.ok).toBe(true);
      expect(okRes.stage).toBe('connect');
      expect(okRes.statusCode).toBe(200);

      const authRes = await probeProxyDirect(proxyUrl, 'auth-fail.test', 443, 1000);
      expect(authRes.ok).toBe(false);
      expect(authRes.stage).toBe('auth');
      expect(authRes.code).toBe('PROXY_AUTH_FAILED');

      const earlyCloseRes = await probeProxyDirect(proxyUrl, 'early-close.test', 443, 1000);
      expect(earlyCloseRes.ok).toBe(false);
      expect(earlyCloseRes.stage).toBe('connect');
      expect(earlyCloseRes.code).toBe('PROXY_REJECTED');

      const stallRes = await probeProxyDirect(proxyUrl, 'stall.test', 443, 150);
      expect(stallRes.ok).toBe(false);
      expect(stallRes.stage).toBe('connect');
      expect(stallRes.code).toBe('PROXY_TIMEOUT');

      const unsupportedScheme = await probeProxyDirect('ftp://127.0.0.1:21', 'example.com', 443, 500);
      expect(unsupportedScheme.ok).toBe(false);
      expect(unsupportedScheme.stage).toBe('config');
      expect(unsupportedScheme.code).toBe('PROXY_INVALID');

      // Unescaped % in password should not throw URIError
      const pctPassRes = await probeProxyDirect(`http://user:p%ss@127.0.0.1:${addr.port}`, 'example.com', 443, 1000);
      expect(pctPassRes.ok).toBe(true);

      const invalidRes = await probeProxyDirect('not-a-url', 'example.com', 443, 500);
      expect(invalidRes.ok).toBe(false);
      expect(invalidRes.stage).toBe('config');
      expect(invalidRes.code).toBe('PROXY_INVALID');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('scrubs both http(s) and socks5 proxy credentials', () => {
    expect(scrubUrlCredentials('http://alice:secret@tinyproxy:8888')).toBe('http://[REDACTED]:[REDACTED]@tinyproxy:8888');
    expect(scrubUrlCredentials('socks5://alice:secret@proxy:1080')).toBe('socks5://[REDACTED]:[REDACTED]@proxy:1080');
  });

  it('trims leading/trailing whitespace when saving URL and proxy settings', async () => {
    const setSpy = vi.spyOn(systemSettingsRepository, 'set').mockResolvedValue(undefined as never);
    vi.spyOn(systemSettingsRepository, 'getAll').mockResolvedValue({
      remote_scraper_url: 'http://scraper:5100',
      scraper_proxy: 'http://tinyproxy:8888',
      remote_scraper_proxy: 'http://browser-proxy:8888',
    });

    await systemService.updateSettings(
      {
        remote_scraper_url: '  http://scraper:5100  ',
        scraper_proxy: ' http://tinyproxy:8888\n',
        remote_scraper_proxy: '\thttp://browser-proxy:8888 ',
      },
      1,
    );

    expect(setSpy).toHaveBeenCalledWith('remote_scraper_url', 'http://scraper:5100');
    expect(setSpy).toHaveBeenCalledWith('scraper_proxy', 'http://tinyproxy:8888');
    expect(setSpy).toHaveBeenCalledWith('remote_scraper_proxy', 'http://browser-proxy:8888');
  });
});
