import { Router, Request, Response } from 'express';
import { authConfigRepository } from '../../services/domain/auth/repositories/auth-config.repository';
import { authService } from '../../services/domain/auth';
import {
  isSsoEnabled,
  startFlow,
  completeFlow,
  getFrontendCompleteUrl,
} from '../../services/domain/auth/oidc';
import { generateToken } from '../../middleware/auth';
import { logger } from '../../utils/system/logger';
import { userRepository } from '../../models';

const router = Router();

// ---------------------------------------------------------------------------
// GET /api/auth/oidc/config/public
// The login page calls this unauthenticated to decide what to render.
//
// Registered *before* the feature-flag gate below, so it answers 200 whether
// or not SSO is enabled (issue #378). It is capability discovery, not an SSO
// operation: "is SSO available" has an answer in both cases, and 404 is not it.
// Behind the gate, every unauthenticated visit to /login and /register logged
// `WARN HTTP GET /api/auth/oidc/config/public 404` and printed a console error
// in the browser -- permanent noise in the Admin Event Log for the default
// configuration, which buries the warnings that matter.
//
// This now matches its two siblings in `routes/auth/index.ts`,
// /registration-status and /password-reset-status, which both answer
// 200 { enabled: false } when switched off.
// ---------------------------------------------------------------------------

router.get('/config/public', async (_req: Request, res: Response) => {
  try {
    // The *effective* state, not the stored one. SSO needs both ENABLE_SSO and
    // the Admin toggle (see CLAUDE.md), so with the environment flag unset the
    // stored config may well say `oidc_enabled: true` and `policy: 'oidc'`
    // while no OIDC route can actually run -- /start and /callback still 404
    // below. Reporting the stored value here would render a provider button
    // that 404s on click, which is worse than the log noise this fixes.
    if (!isSsoEnabled()) {
      res.json({ policy: 'local', oidc_enabled: false, oidc_provider_name: null });
      return;
    }
    res.json(await authConfigRepository.getPublicView());
  } catch (error) {
    logger.error('Auth | OIDC | Failed to fetch public auth config', 'Auth', error);
    res.status(500).json({ error: 'Failed to fetch auth config' });
  }
});

// ---------------------------------------------------------------------------
// Feature flag gate
//
// Everything below is an SSO *operation* and stays 404 when SSO is off, so a
// disabled install exposes no flow-start or callback surface at all.
// ---------------------------------------------------------------------------

router.use((_req: Request, res: Response, next) => {
  if (!isSsoEnabled()) {
    res.status(404).json({ error: 'SSO is not enabled on this server' });
    return;
  }
  next();
});

// ---------------------------------------------------------------------------
// GET /api/auth/oidc/start
// Kicks off Authorization Code + PKCE and 302s to the identity provider.
// ---------------------------------------------------------------------------

router.get('/start', async (_req: Request, res: Response) => {
  try {
    const cfg = await authConfigRepository.get();
    if (!cfg.oidc_enabled) {
      res.status(400).json({ error: 'OIDC is not enabled in auth config' });
      return;
    }

    const { authorizationUrl } = await startFlow();
    res.redirect(302, authorizationUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Auth | OIDC | Failed to start flow', 'Auth', error);
    // Fail visibly to the user rather than dumping JSON: they are mid-browser
    // flow, not making an API call.
    const completeUrl = tryCompleteUrl();
    if (completeUrl) {
      res.redirect(302, `${completeUrl}#error=${encodeURIComponent(message)}`);
    } else {
      res.status(500).json({ error: `Failed to start OIDC flow: ${message}` });
    }
  }
});

// ---------------------------------------------------------------------------
// GET /api/auth/oidc/callback
// The provider redirects here with ?code&state, or ?error&error_description.
// ---------------------------------------------------------------------------

router.get('/callback', async (req: Request, res: Response) => {
  const completeUrl = tryCompleteUrl();

  const redirectWithError = (message: string) => {
    logger.error(`Auth | OIDC | Callback failed: ${message}`, 'Auth');
    if (completeUrl) {
      res.redirect(302, `${completeUrl}#error=${encodeURIComponent(message)}`);
    } else {
      res.status(500).json({ error: message });
    }
  };

  try {
    const { code, state, error, error_description } = req.query as Record<string, string>;

    // Provider-signalled failure: user cancelled, policy denied, and so on.
    if (error) {
      redirectWithError(error_description || error);
      return;
    }

    if (!code || !state) {
      redirectWithError('Missing code or state in callback');
      return;
    }

    const cfg = await authConfigRepository.get();
    if (!cfg.oidc_enabled) {
      redirectWithError('OIDC is not enabled in auth config');
      return;
    }

    // openid-client needs raw URLSearchParams, not Express's parsed req.query.
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query)) {
      if (typeof v === 'string') params.append(k, v);
    }

    const claims = await completeFlow(params, state);
    const user = await authService.resolveOidcUser(claims, cfg.oidc_jit_enabled);

    // Stamped here rather than inside resolveOidcUser: that function returns a
    // user from three separate branches, and this is the single point where all
    // three have succeeded.
    if (user) {
      await userRepository.recordLogin(user.id).catch((err) =>
        logger.warn(`Auth | Could not record login time for user ${user.id}: ${err}`, 'Auth')
      );
    }

    if (!user) {
      redirectWithError(
        'No PriceStalker account for this OIDC identity and JIT provisioning is disabled. Ask an admin to create an account.'
      );
      return;
    }

    const token = generateToken(user.id);
    logger.info(`Auth | OIDC | Login succeeded | ID: ${user.id} | Email: ${user.email}`, 'Auth');
    // The fragment keeps the JWT out of server access logs and Referer headers.
    res.redirect(302, `${completeUrl}#token=${encodeURIComponent(token)}`);
  } catch (error) {
    // The user gets a short message in the redirect; the reason belongs in the
    // log (logging audit L-05). Previously a failed sign-in left nothing to
    // diagnose from -- no reason, no issuer, no error code -- so an expired
    // token, a clock skew and a bad signature were indistinguishable.
    const err = error as { name?: string; message?: string; code?: string; claim?: string };
    logger.warn(
      `Auth | OIDC | Callback failed | ${err?.name || 'Error'}: ${err?.message || 'Unknown error'}`,
      'Auth',
      {
        errorName: err?.name,
        errorCode: err?.code,
        // jose names the offending claim on validation failures, which is what
        // separates "expired" from "wrong audience" from "wrong issuer".
        claim: err?.claim,
      }
    );
    redirectWithError(error instanceof Error ? error.message : 'Unknown error');
  }
});

function tryCompleteUrl(): string | null {
  try {
    return getFrontendCompleteUrl();
  } catch {
    return null;
  }
}

export default router;
