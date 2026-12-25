import { Router, Response } from 'express';
import axios from 'axios';
import { AuthRequest } from '../../../middleware/auth';
import { systemService } from '../../../services/domain/system';
import { telemetryService } from '../../../services/domain/system/telemetry.service';
import {
  probeProxyDirect,
  probeProxyViaRemoteScraper,
  probeRemoteScraperHealth,
} from '../../../services/domain/system/proxyProbe';
import { asyncHandler } from '../../../utils/system/route-helpers';
import { settingsCache } from '../../../utils/cache';
import { cleanUrl, findMatchingCanonicalRule } from '../../../utils/scraping/urlHelper';

const router = Router();

// Get system settings
router.get('/', asyncHandler(async (_req: AuthRequest, res: Response) => {
  const settings = await systemService.getSettings();
  res.json(settings);
}, 'Admin | Fetch Settings', 'Admin', 'Failed to fetch system settings'));

// Update system settings
router.put('/', asyncHandler(async (req: AuthRequest, res: Response) => {
  const settings = await systemService.updateSettings(req.body, req.userId!);
  res.json(settings);
}, 'Admin | Update Settings', 'Admin', 'Failed to update system settings'));

// Get telemetry status & payload preview
router.get('/telemetry', asyncHandler(async (_req: AuthRequest, res: Response) => {
  const status = await telemetryService.getStatus();
  res.json(status);
}, 'Admin | Fetch Telemetry Status', 'Admin', 'Failed to fetch telemetry status'));

// Trigger manual telemetry ping (for testing)
router.post('/telemetry/ping', asyncHandler(async (_req: AuthRequest, res: Response) => {
  const result = await telemetryService.sendPing();
  res.json(result);
}, 'Admin | Trigger Telemetry Ping', 'Admin', 'Failed to trigger telemetry ping'));

// Test URL canonicalization
router.post('/test-canonical-rule', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { url, rules } = req.body;
  if (!url || typeof url !== 'string') {
    res.status(400).json({ error: 'URL is required' });
    return;
  }
  const activeRules = Array.isArray(rules) ? rules : await settingsCache.getUrlCanonicalRules();
  const canonicalUrl = cleanUrl(url, activeRules);
  const matchedRule = findMatchingCanonicalRule(url, activeRules);
  res.json({
    originalUrl: url,
    canonicalUrl,
    matched: !!matchedRule,
    rule: matchedRule || null
  });
}, 'Admin | Test URL Canonicalization', 'Admin', 'Failed to test URL canonicalization'));

const VALID_RESET_SCOPES = ['all', 'selectors', 'phrases', 'network'] as const;
type ResetScope = typeof VALID_RESET_SCOPES[number];

// Reset system settings to canonical defaults (issue #264)
const handleReset = asyncHandler(async (req: AuthRequest, res: Response) => {
  const scope = req.body?.scope || 'all';
  if (!VALID_RESET_SCOPES.includes(scope)) {
    return res.status(400).json({ error: `Invalid scope: must be one of ${VALID_RESET_SCOPES.join(', ')}` });
  }
  const { settings, reset_count } = await systemService.resetToDefaults(scope as ResetScope, req.userId!);
  res.json({ success: true, settings, reset_count });
}, 'Admin | Reset Settings', 'Admin', 'Failed to reset system settings');

router.post('/reset', handleReset);

// Test proxy connectivity / CONNECT tunnel (Admin UI -> Network & Integration)
router.post('/test-proxy', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { proxyUrl, mode, remoteScraperUrl } = req.body as {
    proxyUrl?: string;
    mode?: 'direct' | 'remote';
    remoteScraperUrl?: string;
  };
  if (!proxyUrl || typeof proxyUrl !== 'string' || !proxyUrl.trim()) {
    return res.status(400).json({
      ok: false,
      stage: 'config',
      latencyMs: 0,
      code: 'PROXY_INVALID',
      error: 'Proxy URL is required',
    });
  }

  if (mode === 'remote') {
    const rsUrl = (typeof remoteScraperUrl === 'string' && remoteScraperUrl.trim())
      || (await settingsCache.getRemoteScraperUrl());
    if (rsUrl) {
      const result = await probeProxyViaRemoteScraper(proxyUrl, rsUrl);
      return res.json(result);
    }
  }

  const result = await probeProxyDirect(proxyUrl);
  res.json(result);
}, 'Admin | Test Proxy', 'Admin', 'Failed to test proxy'));

// Test remote browser scraper /health endpoint (Admin UI -> Network & Integration)
router.post('/test-remote-scraper', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { remoteScraperUrl } = req.body as { remoteScraperUrl?: string };
  if (!remoteScraperUrl || typeof remoteScraperUrl !== 'string' || !remoteScraperUrl.trim()) {
    return res.status(400).json({
      ok: false,
      latencyMs: 0,
      error: 'Browser Scraper URL is required',
    });
  }

  const result = await probeRemoteScraperHealth(remoteScraperUrl);
  res.json(result);
}, 'Admin | Test Remote Scraper', 'Admin', 'Failed to test browser scraper'));

export default router;
