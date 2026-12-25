import net from 'node:net';
import { scrubUrlCredentials } from './scrub.js';

export type ProxyProbeCode =
  | 'PROXY_TIMEOUT'
  | 'PROXY_UNREACHABLE'
  | 'PROXY_AUTH_FAILED'
  | 'PROXY_REJECTED'
  | 'PROXY_INVALID';

export type ProxyProbeStage = 'config' | 'tcp' | 'connect' | 'auth';

export interface ProxyProbeResult {
  ok: boolean;
  stage: ProxyProbeStage;
  latencyMs: number;
  statusCode?: number;
  code?: ProxyProbeCode;
  error?: string;
}

export class ProxyTunnelError extends Error {
  readonly code: ProxyProbeCode;
  readonly stage: ProxyProbeStage;

  constructor(message: string, code: ProxyProbeCode, stage: ProxyProbeStage) {
    super(message);
    this.name = 'ProxyTunnelError';
    this.code = code;
    this.stage = stage;
  }
}

const PROXY_OR_TIMEOUT_PATTERNS = [
  'ERR_TIMED_OUT',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_PROXY_AUTH_UNSUPPORTED',
  'ERR_SOCKS_CONNECTION_FAILED',
  'TIMED OUT',
  'TIMEOUT',
];

export function isProxyOrTimeoutError(message: string): boolean {
  const upper = message.toUpperCase();
  return PROXY_OR_TIMEOUT_PATTERNS.some((pattern) => upper.includes(pattern));
}

interface ParsedProxy {
  protocol: string;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

function defaultPortForProtocol(protocol: string): number {
  if (protocol === 'https:') return 443;
  if (protocol.startsWith('socks')) return 1080;
  return 8080;
}

export function parseProxyEndpoint(proxyUrl: string): ParsedProxy | null {
  try {
    const parsed = new URL(proxyUrl.trim());
    if (!parsed.hostname) return null;
    const port = parsed.port ? parseInt(parsed.port, 10) : defaultPortForProtocol(parsed.protocol);
    if (!Number.isFinite(port) || port <= 0 || port > 65535) return null;
    return {
      protocol: parsed.protocol,
      host: parsed.hostname,
      port,
      username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Probes an HTTP/SOCKS proxy directly using a raw TCP socket and (for HTTP/HTTPS
 * proxies) an HTTP `CONNECT` tunnel request.
 *
 * Used both after a navigation timeout (to distinguish a stalled proxy from a
 * slow target site) and by the Admin UI's "Test Proxy" health check.
 */
export function probeProxyTunnel(
  proxyUrl: string,
  targetHost = 'example.com',
  targetPort = 443,
  timeoutMs = 3000,
): Promise<ProxyProbeResult> {
  const start = Date.now();
  const parsed = parseProxyEndpoint(proxyUrl);
  if (!parsed) {
    return Promise.resolve({
      ok: false,
      stage: 'config',
      latencyMs: Date.now() - start,
      code: 'PROXY_INVALID',
      error: `Invalid proxy URL: ${scrubUrlCredentials(proxyUrl)}`,
    });
  }

  const scrubbed = scrubUrlCredentials(proxyUrl.trim());

  return new Promise((resolve) => {
    let settled = false;
    let tcpConnected = false;
    let buffer = '';

    const socket = net.connect({ host: parsed.host, port: parsed.port });

    const finish = (result: ProxyProbeResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);

    socket.on('timeout', () => {
      const stage: ProxyProbeStage = tcpConnected ? 'connect' : 'tcp';
      const detail = tcpConnected
        ? `Proxy ${scrubbed} accepted TCP but did not respond to CONNECT ${targetHost}:${targetPort} within ${timeoutMs}ms`
        : `Proxy ${scrubbed} did not accept TCP connection within ${timeoutMs}ms`;
      finish({
        ok: false,
        stage,
        latencyMs: Date.now() - start,
        code: 'PROXY_TIMEOUT',
        error: detail,
      });
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      const code: ProxyProbeCode =
        err.code === 'ETIMEDOUT' ? 'PROXY_TIMEOUT' : 'PROXY_UNREACHABLE';
      finish({
        ok: false,
        stage: tcpConnected ? 'connect' : 'tcp',
        latencyMs: Date.now() - start,
        code,
        error: `Proxy ${scrubbed} connection failed (${err.code || err.message})`,
      });
    });

    socket.on('connect', () => {
      tcpConnected = true;

      // For SOCKS proxies, TCP reachability is as far as we probe without a full SOCKS5 handshake.
      if (parsed.protocol.startsWith('socks')) {
        finish({
          ok: true,
          stage: 'tcp',
          latencyMs: Date.now() - start,
        });
        return;
      }

      const headers = [
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
        `Host: ${targetHost}:${targetPort}`,
      ];
      if (parsed.username !== undefined || parsed.password !== undefined) {
        const creds = Buffer.from(`${parsed.username ?? ''}:${parsed.password ?? ''}`).toString('base64');
        headers.push(`Proxy-Authorization: Basic ${creds}`);
      }
      socket.write(`${headers.join('\r\n')}\r\n\r\n`);
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const headerEnd = buffer.indexOf('\r\n\r\n');
      const firstLineEnd = buffer.indexOf('\r\n');
      if (headerEnd === -1 && firstLineEnd === -1) return;

      const statusLine = (firstLineEnd !== -1 ? buffer.slice(0, firstLineEnd) : buffer).trim();
      const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/i.exec(statusLine);
      if (!match) {
        finish({
          ok: false,
          stage: 'connect',
          latencyMs: Date.now() - start,
          code: 'PROXY_REJECTED',
          error: `Proxy ${scrubbed} returned unexpected response: ${statusLine.slice(0, 120)}`,
        });
        return;
      }

      const statusCode = parseInt(match[1], 10);
      if (statusCode >= 200 && statusCode < 300) {
        finish({
          ok: true,
          stage: 'connect',
          statusCode,
          latencyMs: Date.now() - start,
        });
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
        error: `Proxy ${scrubbed} rejected CONNECT ${targetHost}:${targetPort} (HTTP ${statusCode})`,
      });
    });
  });
}
