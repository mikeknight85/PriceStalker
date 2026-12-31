import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Issue #378.
 *
 * `/api/auth/oidc/config/public` sat behind the SSO feature-flag gate, so with
 * `ENABLE_SSO` unset -- the default -- every unauthenticated visit to /login
 * and /register logged `WARN HTTP GET /api/auth/oidc/config/public 404` and
 * printed a 404 in the browser console. Permanent noise in the Admin Event Log
 * for the default configuration, in the same log that is supposed to surface
 * scraper blocks and 5xx.
 *
 * The endpoint is capability discovery, not an SSO operation: "is SSO
 * available" has an answer when SSO is off, and 404 is not it. Its two
 * siblings, /registration-status and /password-reset-status, both answer
 * 200 { enabled: false }.
 *
 * What this file pins is the pair of guarantees that are easy to break
 * together: the discovery endpoint must answer 200 either way, and the SSO
 * *operations* must keep 404ing so a disabled install exposes no flow surface.
 */

const authConfigRepositoryMock = {
  get: vi.fn(),
  getPublicView: vi.fn(),
};

vi.mock('../../src/services/domain/auth/repositories/auth-config.repository', () => ({
  authConfigRepository: authConfigRepositoryMock,
}));

vi.mock('../../src/services/domain/auth', () => ({
  authService: { loginUser: vi.fn(), registerUser: vi.fn() },
}));

vi.mock('../../src/models', () => ({
  userRepository: { findById: vi.fn() },
}));

vi.mock('../../src/middleware/auth', () => ({
  generateToken: vi.fn(() => 'token'),
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe('GET /api/auth/oidc/config/public (#378)', () => {
  let server: Server;
  let baseUrl: string;
  const originalEnableSso = process.env.ENABLE_SSO;

  const startServer = async () => {
    vi.resetModules();
    const router = (await import('../../src/routes/auth/oidc')).default;
    const app = express();
    app.use(express.json());
    app.use('/api/auth/oidc', router);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (originalEnableSso === undefined) delete process.env.ENABLE_SSO;
    else process.env.ENABLE_SSO = originalEnableSso;
  });

  describe('with SSO disabled (the default)', () => {
    beforeEach(async () => {
      delete process.env.ENABLE_SSO;
      await startServer();
    });

    it('answers 200 with a disabled view instead of 404', async () => {
      const res = await fetch(`${baseUrl}/api/auth/oidc/config/public`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        policy: 'local',
        oidc_enabled: false,
        oidc_provider_name: null,
      });
    });

    it('reports the effective state, not whatever the database stores', async () => {
      // SSO needs both ENABLE_SSO and the Admin toggle (CLAUDE.md), so the
      // stored config can say SSO is on while no OIDC route can run. Serving
      // the stored value would render a provider button that 404s on click --
      // worse than the log noise this fixes.
      authConfigRepositoryMock.getPublicView.mockResolvedValue({
        policy: 'oidc',
        oidc_enabled: true,
        oidc_provider_name: 'Authentik',
      });

      const res = await fetch(`${baseUrl}/api/auth/oidc/config/public`);

      expect(await res.json()).toEqual({
        policy: 'local',
        oidc_enabled: false,
        oidc_provider_name: null,
      });
      // It should not even ask: the answer cannot depend on the database.
      expect(authConfigRepositoryMock.getPublicView).not.toHaveBeenCalled();
    });

    it('still refuses the SSO operations with 404', async () => {
      // The gate has to keep covering everything that is not discovery, or
      // this fix would open a flow surface on an install with SSO switched off.
      for (const path of ['start', 'callback']) {
        const res = await fetch(`${baseUrl}/api/auth/oidc/${path}`, { redirect: 'manual' });
        expect(res.status, `/${path} should 404 when SSO is disabled`).toBe(404);
      }
    });
  });

  describe('with SSO enabled', () => {
    beforeEach(async () => {
      process.env.ENABLE_SSO = 'true';
      await startServer();
    });

    it('serves the stored public view unchanged', async () => {
      authConfigRepositoryMock.getPublicView.mockResolvedValue({
        policy: 'oidc',
        oidc_enabled: true,
        oidc_provider_name: 'Authentik',
      });

      const res = await fetch(`${baseUrl}/api/auth/oidc/config/public`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        policy: 'oidc',
        oidc_enabled: true,
        oidc_provider_name: 'Authentik',
      });
    });

    it('answers 500 rather than a misleading disabled view when the lookup fails', async () => {
      // A database error must not be reported as "SSO is off" -- that would
      // silently drop every user into the local form on a transient fault.
      authConfigRepositoryMock.getPublicView.mockRejectedValue(new Error('db down'));

      const res = await fetch(`${baseUrl}/api/auth/oidc/config/public`);

      expect(res.status).toBe(500);
    });
  });
});
