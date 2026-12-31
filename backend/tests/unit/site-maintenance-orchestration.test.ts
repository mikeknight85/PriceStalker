import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as cheerio from 'cheerio';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';
import { SiteMaintenanceError } from '../../src/services/scraper/transport/errors';

const state = vi.hoisted(() => ({
  maintenanceReason: 'Site Down Notice' as string | null,
  throwError: null as Error | null,
  pushPrice: false,
  pushMisleadingMetadata: true,
  handleAutoMapping: vi.fn().mockResolvedValue(null),
  handleRetailerMaintenance: vi.fn().mockResolvedValue(null),
  runConsensusPhase: vi.fn().mockResolvedValue(undefined),
  runVerificationPhase: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/services/scraper/orchestration/init', () => ({
  initScrapeSession: async () => ({
    domain: 'woolworths.com.au',
    lookupDomain: 'woolworths.com.au',
    urlLookup: 'woolworths.com.au',
    domainConfig: null,
    globalAiSettings: { ai_auto_mapping_enabled: true },
    finalSkipAiExtraction: false,
    finalSkipAiVerification: false,
    currencyHint: 'AUD',
    localeHint: 'en_AU',
  }),
}));

vi.mock('../../src/services/scraper/acquisition', () => ({
  acquireHtml: async () => {
    if (state.throwError) {
      throw state.throwError;
    }
    return {
      html: '<html><body><p>Our website and app are temporarily unavailable</p></body></html>',
      $: cheerio.load('<html><body><p>Our website and app are temporarily unavailable</p></body></html>'),
      challengeReason: null,
      maintenanceReason: state.maintenanceReason,
      usedRemoteFallback: false,
      learnedFlags: {},
    };
  },
}));

vi.mock('../../src/services/scraper/orchestration/extraction', () => ({
  runExtractionPhase: async (_opts: unknown, result: ScrapedProductWithVoting) => {
    if (state.pushMisleadingMetadata) {
      result.stockStatus = 'out_of_stock';
      result.stockCandidates = [
        { value: 'out_of_stock', method: 'generic-phrases', confidence: 0.5 },
      ];
      result.name = 'Woolworths - The fresh food people';
      result.nameCandidates = [{ value: 'Woolworths - The fresh food people', method: 'title', confidence: 0.5 }];
      result.imageUrl = 'https://woolworths.com.au/logo.png';
      result.isMarketplace = false;
      result.isOnlineOnly = false;
      result.imageCandidates = [{ value: 'https://woolworths.com.au/logo.png', method: 'og', confidence: 0.5 }];
    }
    if (state.pushPrice) {
      result.priceCandidates = [{ price: 12.5, currency: 'AUD', method: 'json-ld', confidence: 0.95 }];
      result.price = { price: 12.5, currency: 'AUD' };
    }
    return { currencyHint: 'AUD', localeHint: 'en_AU' };
  },
}));

vi.mock('../../src/services/scraper/orchestration/consensus', () => ({
  runConsensusPhase: state.runConsensusPhase,
}));

vi.mock('../../src/services/scraper/orchestration/verification', () => ({
  runVerificationPhase: state.runVerificationPhase,
}));

vi.mock('../../src/services/scraper/orchestration/maintenance', () => ({
  handleRetailerMaintenance: state.handleRetailerMaintenance,
  handleAutoMapping: state.handleAutoMapping,
  handleHeuristicAutoMapping: vi.fn().mockResolvedValue(null),
  handleRestoreStatus: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

async function scrape() {
  const { scrapeProductWithVoting } = await import('../../src/services/scraper/orchestration/index');
  return scrapeProductWithVoting(
    'https://www.woolworths.com.au/shop/productdetails/1127340889',
    1,
    undefined,
    undefined,
    false,
    false,
    undefined,
    42
  );
}

describe('scrapeProductWithVoting site maintenance orchestration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.maintenanceReason = 'Site Down Notice';
    state.throwError = null;
    state.pushPrice = false;
    state.pushMisleadingMetadata = true;
  });

  it('records transient site_maintenance, discards splash metadata/stock, and skips auto-mapping and AI', async () => {
    const result = await scrape();

    expect(result.failureReason).toBe('site_maintenance');
    expect(result.failureDetail).toBe('Site Down Notice');
    expect(result.unavailableReason).toBe('site_maintenance');
    expect(result.stockStatus).toBe('unknown');
    expect(result.name).toBeNull();
    expect(result.imageUrl).toBeNull();
    expect(result.isMarketplace).toBeUndefined();
    expect(result.isOnlineOnly).toBeUndefined();
    expect(state.handleRetailerMaintenance).not.toHaveBeenCalled();
    expect(state.handleAutoMapping).not.toHaveBeenCalled();
    expect(state.runConsensusPhase).not.toHaveBeenCalled();
    expect(state.runVerificationPhase).not.toHaveBeenCalled();
  });

  it('honours success-first logic when price candidates are found despite a maintenance signal', async () => {
    state.pushPrice = true;
    const result = await scrape();

    expect(result.price).toEqual({ price: 12.5, currency: 'AUD' });
    expect(result.failureReason).toBeUndefined();
    expect(result.unavailableReason).toBeUndefined();
    expect(state.runConsensusPhase).toHaveBeenCalledTimes(1);
    expect(state.runVerificationPhase).toHaveBeenCalledTimes(1);
  });

  it('catches SiteMaintenanceError from acquisition and sets site_maintenance without marking not_available', async () => {
    state.throwError = new SiteMaintenanceError('Site Down Notice (HTTP 503)');
    const result = await scrape();

    expect(result.failureReason).toBe('site_maintenance');
    expect(result.failureDetail).toBe('Site Down Notice (HTTP 503)');
    expect(result.unavailableReason).toBe('site_maintenance');
    expect(result.stockStatus).toBe('unknown');
  });
});
