import net from 'node:net';
import axios from 'axios';
import { scrubUrlCredentials } from '../../../utils/system/logging/scrubber';

export interface ProxyTestResult {
  ok: boolean;
  stage: 'config' | 'tcp' | 'connect' | 'auth' | 'remote';
  latencyMs: number;
  statusCode?: number;
  code?: string;
  error?: string;
}

export interface RemoteScraperTestResult {
  ok: boolean;
  latencyMs: number;
  pool?: {
    activeSessions: number;
    maxSessions?: number;
  };
  error?: string;
}

function defaultPortForProtocol(protocol: string): number {
  if (protocol === 'https:') return 443;
  if (protocol.startsWith('socks')) return 1080;
  return 8080;
}

/**
 * Probes an HTTP/SOCKS proxy directly from the backend via TCP + HTTP CONNECT.
 */
export function probeProxyDirect(
  proxyUrl: string,
  targetHost = 'example.com',
  targetPort = 443,
  timeoutMs = 4000,
): Promise<ProxyTestResult> {
  const start = Date.now();
  const trimmed = proxyUrl.trim();

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return Promise.resolve({
      ok: false,
      stage: 'config',
      latencyMs: Date.now() - start,
      code: 'PROXY_INVALID',
      error: 'Invalid proxy URL (expected e.g. http://proxy:8888)',
    });
  }

  if (!parsed.hostname) {
    return Promise.resolve({
      ok: false,
      stage: 'config',
      latencyMs: Date.now() - start,
      code: 'PROXY_INVALID',
      error: 'Proxy URL is missing a hostname',
    });
  }

  const port = parsed.port ? parseInt(parsed.port, 10) : defaultPortForProtocol(parsed.protocol);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    return Promise.resolve({
      ok: false,
      stage: 'config',
      latencyMs: Date.now() - start,
      code: 'PROXY_INVALID',
      error: 'Proxy URL has an invalid port',
    });
  }

  const scrubbed = scrubUrlCredentials(trimmed);

  return new Promise((resolve) => {
    let settled = false;
    let tcpConnected = false;
    let buffer = '';

    const socket = net.connect({ host: parsed.hostname, port });

    const finish = (result: ProxyTestResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);

    socket.on('timeout', () => {
      const stage = tcpConnected ? 'connect' : 'tcp';
      finish({
        ok: false,
        stage,
        latencyMs: Date.now() - start,
        code: 'PROXY_TIMEOUT',
        error: tcpConnected
          ? `Proxy ${scrubbed} accepted TCP but did not respond to CONNECT within ${timeoutMs}ms (may be saturated)`
          : `Proxy ${scrubbed} did not accept TCP connection within ${timeoutMs}ms`,
      });
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        stage: tcpConnected ? 'connect' : 'tcp',
        latencyMs: Date.now() - start,
        code: err.code === 'ETIMEDOUT' ? 'PROXY_TIMEOUT' : 'PROXY_UNREACHABLE',
        error: `Proxy ${scrubbed} connection failed (${err.code || err.message})`,
      });
    });

    socket.on('connect', () => {
      tcpConnected = true;
      if (parsed.protocol.startsWith('socks')) {
        finish({ ok: true, stage: 'tcp', latencyMs: Date.now() - start });
        return;
      }

      const headers = [
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
        `Host: ${targetHost}:${targetPort}`,
      ];
      if (parsed.username || parsed.password) {
        const creds = Buffer.from(
          `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`
        ).toString('base64');
        headers.push(`Proxy-Authorization: Basic ${creds}`);
      }
      socket.write(`${headers.join('\r\n')}\r\n\r\n`);
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const firstLineEnd = buffer.indexOf('\r\n');
      if (firstLineEnd === -1 && !buffer.includes('\n')) return;

      const statusLine = (firstLineEnd !== -1 ? buffer.slice(0, firstLineEnd) : buffer).trim();
      const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/i.exec(statusLine);
      if (!match) {
        finish({
          ok: false,
          stage: 'connect',
          latencyMs: Date.now() - start,
          code: 'PROXY_REJECTED',
          error: `Unexpected proxy response: ${statusLine.slice(0, 120)}`,
        });
        return;
      }

      const statusCode = parseInt(match[1], 10);
      if (statusCode >= 200 && statusCode < 300) {
        finish({ ok: true, stage: 'connect', statusCode, latencyMs: Date.now() - start });
        return;
      }
      if (statusCode === 407) {
        finish({
          ok: false,
          stage: 'auth',
          statusCode,
          latencyMs: Date.now() - start,
          code: 'PROXY_AUTH_FAILED',
          error: `Proxy ${scrubbed} rejected credentials (HTTP 407)`,
        });
        return;
      }
      finish({
        ok: false,
        stage: 'connect',
        statusCode,
        latencyMs: Date.now() - start,
        code: statusCode === 504 ? 'PROXY_TIMEOUT' : 'PROXY_REJECTED',
        error: `Proxy ${scrubbed} rejected CONNECT (HTTP ${statusCode})`,
      });
    });
  });
}

export function normalizeRemoteScraperBaseUrl(remoteScraperUrl: string): string {
  const trimmed = remoteScraperUrl.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/scrape') ? trimmed.slice(0, -'/scrape'.length) : trimmed;
}

export async function probeRemoteScraperHealth(remoteScraperUrl: string): Promise<RemoteScraperTestResult> {
  const start = Date.now();
  const baseUrl = normalizeRemoteScraperBaseUrl(remoteScraperUrl);
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, latencyMs: Date.now() - start, error: 'URL must use http:// or https://' };
    }
  } catch {
    return { ok: false, latencyMs: Date.now() - start, error: 'Invalid Browser Scraper URL' };
  }

  try {
    const res = await axios.get(`${baseUrl}/health`, { timeout: 5000 });
    return {
      ok: res.data?.status === 'ok',
      latencyMs: Date.now() - start,
      pool: res.data?.pool,
    };
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err?.response?.data?.error || err?.message || 'Failed to reach browser scraper',
    };
  }
}

export async function probeProxyViaRemoteScraper(
  proxyUrl: string,
  remoteScraperUrl: string,
): Promise<ProxyTestResult> {
  const start = Date.now();
  const baseUrl = normalizeRemoteScraperBaseUrl(remoteScraperUrl);
  try {
    const res = await axios.post(
      `${baseUrl}/probe-proxy`,
      { proxyUrl: proxyUrl.trim() },
      { timeout: 6000 },
    );
    return res.data as ProxyTestResult;
  } catch (err: any) {
    return {
      ok: false,
      stage: 'remote',
      latencyMs: Date.now() - start,
      code: 'PROXY_UNREACHABLE',
      error: err?.response?.data?.error || err?.message || 'Failed to reach browser scraper to probe proxy',
    };
  }
}
