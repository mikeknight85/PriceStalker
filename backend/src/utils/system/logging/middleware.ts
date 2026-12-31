import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { logger } from './logger';
import { scrubSensitiveData } from './scrubber';
import { runWithLogContext } from './context';
import { redactRequestBody, redactRequestQuery, redactUrlSecrets } from './request-redaction';

type RequestWithUser = Request & {
  userId?: number;
  user?: { id?: number };
};

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{4,64}$/;

function resolveRequestId(req: Request): string {
  const headerVal = req.headers['x-request-id'];
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof raw === 'string' && SAFE_REQUEST_ID_RE.test(raw)) {
    return raw;
  }
  return `REQ-${randomUUID().slice(0, 8)}`;
}

function extractDomainSafe(urlStr: string): string | undefined {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

function truncateErrorSummary(msg: string, maxLen: number = 160): string {
  const singleLine = msg.replace(/\s+/g, ' ').trim();
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen - 3)}...` : singleLine;
}

const MAX_LOGGED_BODY_CHARS = 8192;
const MAX_LOGGED_BODY_DEPTH = 20;

function exceedsDepth(value: unknown, remaining: number): boolean {
  if (!value || typeof value !== 'object') return false;
  if (remaining === 0) return true;
  return Object.values(value).some(child => exceedsDepth(child, remaining - 1));
}

/**
 * The scrubbed request body for `details`, or a placeholder when it is too big
 * or too deeply nested to log.
 *
 * Failed requests are logged before authentication, and `express.json` accepts
 * 50mb. The scrubber recurses, so a few KB of nested arrays would overflow the
 * stack inside the `finish` handler and take the process down with it. An
 * oversized body is dropped rather than cut, because a cut can split a
 * credential so that the scrubber no longer recognises it.
 */
function loggableBody(body: object, path: string): unknown {
  if (exceedsDepth(body, MAX_LOGGED_BODY_DEPTH)) return '[Omitted: nested too deeply]';
  const size = JSON.stringify(body).length;
  if (size > MAX_LOGGED_BODY_CHARS) return `[Omitted: ${size} characters]`;
  return redactRequestBody(body, path);
}

// Express middleware for request logging
export const requestLogger = (req: RequestWithUser, res: Response, next: NextFunction) => {
  const start = Date.now();
  const requestId = resolveRequestId(req);
  res.setHeader('X-Request-Id', requestId);

  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (
      !res.locals.errorMessage &&
      body &&
      typeof body === 'object'
    ) {
      const record = body as { error?: unknown; message?: unknown };
      if (typeof record.error === 'string' && record.error.length > 0) {
        res.locals.errorMessage = record.error;
      } else if (typeof record.message === 'string' && record.message.length > 0 && res.statusCode >= 400) {
        res.locals.errorMessage = record.message;
      }
    }
    return originalJson(body);
  }) as Response['json'];

  res.on('finish', () => {
    const elapsed = Date.now() - start;
    const userId = req.userId || req.user?.id;
    const userStr = userId ? ` | User: ${userId}` : '';
    const path = redactUrlSecrets(req.originalUrl);
    const baseMsg = `${req.method} ${path} ${res.statusCode} (${elapsed}ms)${userStr}`;

    // Noise reduction: ignore successful polling routes to prevent log bloat
    const ignoreRoutes = ['/api/notifications/recent', '/health'];
    const shouldIgnore = ignoreRoutes.some(route => req.originalUrl.includes(route)) && res.statusCode < 400;
    if (shouldIgnore) return;

    // Noise reduction: frequent polling and debug routes are logged at DEBUG level
    const pollingRoutes = ['/api/notifications/recent', '/api/admin/logs', '/api/admin/debug', '/health'];
    const isPolling = pollingRoutes.some(route => req.originalUrl.includes(route));

    const isExpectedProbe =
      (req.method === 'GET' && req.originalUrl.startsWith('/api/auth/oidc/config/public') && res.statusCode === 404) ||
      (req.method === 'GET' && res.statusCode === 401 && !userId);

    if (isExpectedProbe) {
      logger.debug(baseMsg, 'HTTP', {
        requestId,
        method: req.method,
        path,
        status: res.statusCode,
        elapsed_ms: elapsed,
      });
    } else if (res.statusCode >= 400) {
      const errorMessage = typeof res.locals.errorMessage === 'string' ? redactUrlSecrets(res.locals.errorMessage) : undefined;
      const msg = errorMessage
        ? `${baseMsg} | ${truncateErrorSummary(errorMessage)}`
        : baseMsg;

      const details: Record<string, unknown> = {
        requestId,
        method: req.method,
        path,
        status: res.statusCode,
        elapsed_ms: elapsed,
      };

      if (userId !== undefined) {
        details.user_id = userId;
      }
      if (errorMessage) {
        details.error = errorMessage;
      }
      if (res.statusCode >= 500 && typeof res.locals.errorStack === 'string') {
        details.stack = redactUrlSecrets(res.locals.errorStack);
      }
      if (req.body && typeof req.body === 'object' && Object.keys(req.body as Record<string, unknown>).length > 0) {
        const bodyObj = req.body as Record<string, unknown>;
        details.body = loggableBody(bodyObj, req.originalUrl);
        if (typeof bodyObj.url === 'string' && bodyObj.url.length <= MAX_LOGGED_BODY_CHARS) {
          const domain = extractDomainSafe(bodyObj.url);
          if (domain) details.retailer_domain = domain;
          details.product_url = redactUrlSecrets(scrubSensitiveData(bodyObj.url));
        }
      }
      const productIdMatch = req.originalUrl.match(/^\/api\/products\/(\d+)/);
      if (productIdMatch) {
        details.product_id = Number(productIdMatch[1]);
      }

      if (res.statusCode >= 500) {
        logger.error(msg, 'HTTP', details);
      } else {
        logger.warn(msg, 'HTTP', details);
      }
    } else if (isPolling) {
      logger.debug(baseMsg, 'HTTP');
    } else {
      logger.info(baseMsg, 'HTTP');
    }

    // Extended Debug Logging
    if (process.env.DEBUG === 'true') {
      const debugDetails: Record<string, unknown> = {
        requestId,
        elapsed: `${elapsed}ms`,
        status: res.statusCode,
        method: req.method,
        url: path,
        userId: userId || null
      };

      if (req.query && Object.keys(req.query).length > 0) {
        debugDetails.query = redactRequestQuery(req.query);
      }

      if (req.body && typeof req.body === 'object' && Object.keys(req.body as Record<string, unknown>).length > 0) {
        debugDetails.body = loggableBody(req.body, req.originalUrl);
      }

      logger.debug(`${req.method} ${path} | Request Details`, 'HTTP', debugDetails);
    }
  });

  runWithLogContext({ requestId }, () => {
    next();
  });
};
