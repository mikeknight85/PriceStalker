import net from 'node:net';
import tls from 'node:tls';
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

const SUPPORTED_PROTOCOLS = new Set([
  'http:',
  'https:',
  'socks:',
  'socks4:',
  'socks4a:',
  'socks5:',
  'socks5h:',
]);

const MAX_RESPONSE_BYTES = 8192;

function defaultPortForProtocol(protocol: string): number {
  if (protocol === 'https:') return 443;
  if (protocol.startsWith('socks')) return 1080;
  return 8080;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Probes an HTTP/HTTPS/SOCKS proxy directly from the backend via TCP/TLS + HTTP CONNECT.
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
      error: 'Invalid proxy URL (expected e.g. http://tinyproxy:8888)',
    });
  }

  if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
    return Promise.resolve({
      ok: false,
      stage: 'config',
      latencyMs: Date.now() - start,
      code: 'PROXY_INVALID',
      error: `Unsupported proxy scheme "${parsed.protocol}" (expected http://, https://, or socks5://)`,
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

    const socket: net.Socket = parsed.protocol === 'https:'
      ? tls.connect({ host: parsed.hostname, port, servername: parsed.hostname })
      : net.connect({ host: parsed.hostname, port });

    const finish = (result: ProxyTestResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      socket.destroy();
      resolve(result);
    };

    const onTimeout = () => {
      const stage = tcpConnected ? 'connect' : 'tcp';
      finish({
        ok: false,
        stage,
        latencyMs: Date.now() - start,
        code: 'PROXY_TIMEOUT',
        error: tcpConnected
          ? `Proxy ${scrubbed} accepted connection but did not respond to CONNECT within ${timeoutMs}ms (may be saturated)`
          : `Proxy ${scrubbed} did not accept connection within ${timeoutMs}ms`,
      });
    };

    const hardTimer = setTimeout(onTimeout, timeoutMs);
    socket.setTimeout(timeoutMs);
    socket.on('timeout', onTimeout);

    socket.on('error', (err: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        stage: tcpConnected ? 'connect' : 'tcp',
        latencyMs: Date.now() - start,
        code: err.code === 'ETIMEDOUT' ? 'PROXY_TIMEOUT' : 'PROXY_UNREACHABLE',
        error: `Proxy ${scrubbed} connection failed (${err.code || err.message})`,
      });
    });

    const onEarlyClose = () => {
      finish({
        ok: false,
        stage: tcpConnected ? 'connect' : 'tcp',
        latencyMs: Date.now() - start,
        code: tcpConnected ? 'PROXY_REJECTED' : 'PROXY_UNREACHABLE',
        error: tcpConnected
          ? `Proxy ${scrubbed} closed the connection before responding to CONNECT`
          : `Proxy ${scrubbed} closed the TCP connection immediately`,
      });
    };
    socket.on('end', onEarlyClose);
    socket.on('close', onEarlyClose);

    const onReady = () => {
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
          `${safeDecode(parsed.username)}:${safeDecode(parsed.password)}`
        ).toString('base64');
        headers.push(`Proxy-Authorization: Basic ${creds}`);
      }
      socket.write(`${headers.join('\r\n')}\r\n\r\n`);
    };

    if (parsed.protocol === 'https:') {
      socket.on('secureConnect', onReady);
    } else {
      socket.on('connect', onReady);
    }

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.length > MAX_RESPONSE_BYTES) {
        finish({
          ok: false,
          stage: 'connect',
          latencyMs: Date.now() - start,
          code: 'PROXY_REJECTED',
          error: `Proxy ${scrubbed} sent an oversized response header`,
        });
        return;
      }

      const firstLineEnd = buffer.indexOf('\r\n');
      if (firstLineEnd === -1 && !buffer.includes('\n')) return;

      const statusLine = (firstLineEnd !== -1 ? buffer.slice(0, firstLineEnd) : buffer.split('\n')[0]).trim();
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
