import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';

/**
 * What a failed request leaves behind in all three sinks, through the real app
 * and a real `system_logs` table. Needs `TEST_DATABASE_URL`.
 */
const connectionString = process.env.TEST_DATABASE_URL;
const RUN = `redact-${process.pid}-${Date.now()}`;

describe.skipIf(!connectionString)('request logs hold no personal data or sign-in codes', () => {
  let pool: Pool;
  let server: Server;
  let baseUrl: string;
  let userId: number;
  let token: string;
  let logDir: string;
  const consoleLines: string[] = [];

  beforeAll(async () => {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-redaction-'));
    vi.stubEnv('DATABASE_URL', connectionString!);
    vi.stubEnv('LOG_DIR_PATH', logDir);
    vi.stubEnv('LOG_LEVEL', 'DEBUG');
    vi.stubEnv('DEBUG', 'true');
    vi.stubEnv('JWT_SECRET', 'redaction-test');
    vi.stubEnv('ENABLE_SSO', 'true');
    // Without a frontend URL a failed callback answers 500 instead of redirecting,
    // which is the case that reaches system_logs.
    vi.stubEnv('PUBLIC_URL', '');
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => { consoleLines.push(args.map(String).join(' ')); });
    }

    // The pool and the log directory are bound when their modules load.
    vi.resetModules();
    pool = (await import('../../src/config/database')).default;
    (await import('../../src/utils/system/logging')).initLoggerPersistence(pool);
    const app = (await import('../../src/app/app')).default;
    const user = await pool.query('INSERT INTO users (email) VALUES ($1) RETURNING id', [`${RUN}@test.invalid`]);
    userId = user.rows[0].id;
    token = (await import('../../src/middleware/auth')).generateToken(userId);

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 30_000);

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    if (pool) {
      await pool.query(`DELETE FROM system_logs WHERE details->>'requestId' LIKE $1`, [`${RUN}%`]);
      if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]);
      await pool.end();
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (logDir) fs.rmSync(logDir, { recursive: true, force: true });
  });

  async function send(id: string, method: string, url: string, body?: object, auth = false) {
    const requestId = `${RUN}-${id}`;
    const res = await fetch(baseUrl + url, {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'x-request-id': requestId, ...(auth ? { authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    });
    const read = async () => (await pool.query(
      `SELECT message, details FROM system_logs WHERE details->>'requestId' = $1 AND details ? 'status' AND NOT details ? 'elapsed'`, [requestId]
    )).rows;
    await vi.waitFor(async () => expect(await read()).toHaveLength(1), { timeout: 5000 });
    const [row] = await read();
    const all = (await pool.query(`SELECT * FROM system_logs WHERE details->>'requestId' = $1`, [requestId])).rows;
    const sinks = {
      database: JSON.stringify(all),
      file: fs.readFileSync(path.join(logDir, 'backend.log'), 'utf8'),
      console: consoleLines.join('\n'),
    };
    for (const text of Object.values(sinks)) expect(text).toContain(requestId);
    return { status: res.status, row, sinks };
  }

  function expectAbsent(sinks: Record<string, string>, values: string[]) {
    for (const [sink, text] of Object.entries(sinks)) {
      for (const value of values) expect(text.includes(value), `${value} in ${sink}`).toBe(false);
    }
  }

  it('failed login', async () => {
    const { status, row, sinks } = await send('login', 'POST', '/api/auth/login', { email: 'ada.private@mail.test', password: 'pw-private' });
    expect(status).toBe(401);
    expect(row.details.body).toEqual({ email: '[REDACTED]', password: '[REDACTED]' });
    expectAbsent(sinks, ['ada.private', 'pw-private']);
  });

  it('rejected notification save', async () => {
    const { status, row, sinks } = await send('notify', 'PUT', '/api/settings/notifications', {
      smtp_port: 99999, smtp_host: 'mail.test', smtp_user: 'smtp-private', smtp_pass: 'pass-private',
      email_to: 'to-private@mail.test', email_from: 'Me <from-private@mail.test>', telegram_chat_id: '777000777',
      ntfy_topic: 'topic-private', ntfy_username: 'ntfyuser-private', gotify_url: 'https://g.test/?token=gotify-private&v=1',
    }, true);
    expect(status).toBe(400);
    expect(row.details.body).toMatchObject({
      smtp_port: 99999, smtp_host: 'mail.test', smtp_user: '[REDACTED]', telegram_chat_id: '[REDACTED]',
      ntfy_topic: '[REDACTED]', gotify_url: 'https://g.test/?token=[REDACTED]&v=1',
    });
    expectAbsent(sinks, ['-private', '777000777']);
  });

  it('failed OIDC callback', async () => {
    const { status, row, sinks } = await send('oidc', 'GET', '/api/auth/oidc/callback?code=code-secret&state=state-secret&iss=idp');
    expect(status).toBe(500);
    expect(row.message).toContain('/api/auth/oidc/callback?code=[REDACTED]&state=[REDACTED]&iss=idp');
    expect(row.details.path).toBe('/api/auth/oidc/callback?code=[REDACTED]&state=[REDACTED]&iss=idp');
    expectAbsent(sinks, ['code-secret', 'state-secret']);
  });

  it('keeps an ordinary product URL readable', async () => {
    const url = 'ftp://shop.test/p?sku=AB-12&color_code=00f&size=9.5';
    const { status, row } = await send('product', 'POST', '/api/products', { url }, true);
    expect(status).toBe(400);
    expect(row.details.body.url).toBe(url);
    expect(row.details.product_url).toBe(url);
  });
});
