import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

describe('Logging improvements', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('runWithLogContext and printer auto-correlation', () => {
    it('attaches active requestId to log details without mutating caller objects', async () => {
      vi.resetModules();
      const saveToDb = vi.fn().mockResolvedValue(undefined);
      vi.doMock('../../src/utils/system/logging/persistence', () => ({
        saveToDb,
        initLoggerPersistence: () => {},
      }));
      vi.spyOn(console, 'log').mockImplementation(() => {});

      const { logger, runWithLogContext } = await import('../../src/utils/system/logger');

      const callerDetails: Record<string, unknown> = { product_id: 42 };
      runWithLogContext({ requestId: 'REQ-test-123' }, () => {
        logger.info('Correlated event', 'Products', callerDetails);
        logger.info('Bare event', 'Products');
      });

      expect(callerDetails).toEqual({ product_id: 42 });
      expect(saveToDb).toHaveBeenCalledTimes(2);
      expect(saveToDb.mock.calls[0][3]).toEqual({ requestId: 'REQ-test-123', product_id: 42 });
      expect(saveToDb.mock.calls[1][3]).toEqual({ requestId: 'REQ-test-123' });

      vi.doUnmock('../../src/utils/system/logging/persistence');
    });
  });

  describe('requestLogger middleware', () => {
    function createMockReqRes(overrides: {
      method?: string;
      originalUrl?: string;
      userId?: number;
      body?: unknown;
      headers?: Record<string, string>;
    }) {
      const req = {
        method: overrides.method ?? 'POST',
        originalUrl: overrides.originalUrl ?? '/api/products',
        userId: overrides.userId,
        body: overrides.body,
        headers: overrides.headers ?? {},
      };
      const res = new EventEmitter() as EventEmitter & {
        statusCode: number;
        locals: Record<string, unknown>;
        headers: Record<string, string>;
        setHeader: (name: string, val: string) => void;
        json: (body: unknown) => unknown;
      };
      res.statusCode = 200;
      res.locals = {};
      res.headers = {};
      res.setHeader = (name: string, val: string) => {
        res.headers[name] = val;
      };
      res.json = (body: unknown) => body;
      return { req, res };
    }

    it('logs 500 responses at ERROR with error message, stack, domain, and requestId', async () => {
      vi.resetModules();
      const { logger } = await import('../../src/utils/system/logging/logger');
      const { requestLogger } = await import('../../src/utils/system/logging/middleware');
      const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

      const { req, res } = createMockReqRes({
        method: 'POST',
        originalUrl: '/api/products',
        userId: 1,
        body: { url: 'https://www.99bikes.com.au/products/test' },
      });

      requestLogger(req as any, res as any, () => {
        res.statusCode = 500;
        res.locals.errorMessage = 'Database connection lost';
        res.locals.errorStack = 'Error: Database connection lost\n    at test';
        res.json({ error: 'Failed to add product' });
        res.emit('finish');
      });

      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [msg, context, details] = errorSpy.mock.calls[0];
      expect(context).toBe('HTTP');
      expect(msg).toContain('POST /api/products 500');
      expect(msg).toContain('User: 1');
      expect(msg).toContain('Database connection lost');
      expect(details).toMatchObject({
        method: 'POST',
        path: '/api/products',
        status: 500,
        user_id: 1,
        error: 'Database connection lost',
        stack: 'Error: Database connection lost\n    at test',
        retailer_domain: '99bikes.com.au',
        product_url: 'https://www.99bikes.com.au/products/test',
      });
      expect(typeof details.requestId).toBe('string');
      expect(res.headers['X-Request-Id']).toBe(details.requestId);
    });

    it('logs 400 responses at WARN with scrubbed body and captured JSON error', async () => {
      vi.resetModules();
      const { logger } = await import('../../src/utils/system/logging/logger');
      const { requestLogger } = await import('../../src/utils/system/logging/middleware');
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

      const { req, res } = createMockReqRes({
        method: 'POST',
        originalUrl: '/api/products',
        userId: 2,
        body: { url: 'https://example.com/item', api_key: 'super-secret-key' },
      });

      requestLogger(req as any, res as any, () => {
        res.statusCode = 400;
        res.json({ error: 'The retailer blocked the request (HTTP 403 Forbidden).' });
        res.emit('finish');
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const [msg, context, details] = warnSpy.mock.calls[0];
      expect(context).toBe('HTTP');
      expect(msg).toContain('POST /api/products 400');
      expect(msg).toContain('The retailer blocked the request (HTTP 403 Forbidden).');
      expect(details.error).toBe('The retailer blocked the request (HTTP 403 Forbidden).');
      expect(details.retailer_domain).toBe('example.com');
      expect(details.body).toEqual({
        url: 'https://example.com/item',
        api_key: '[REDACTED]',
      });
    });

    it.each([
      ['nested deeply enough to overflow the scrubber', () => ({ x: JSON.parse('['.repeat(5000) + ']'.repeat(5000)), password: 'hunter2' }), 'nested too deeply'],
      ['larger than the limit', () => ({ x: 'http://a:'.repeat(5000), password: 'hunter2' }), 'characters'],
    ])('omits a request body %s', async (_name, buildBody, placeholder) => {
      vi.resetModules();
      const { logger } = await import('../../src/utils/system/logging/logger');
      const { requestLogger } = await import('../../src/utils/system/logging/middleware');
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

      const { req, res } = createMockReqRes({ originalUrl: '/api/auth/login', body: buildBody() });
      requestLogger(req as any, res as any, () => {
        res.statusCode = 401;
        res.emit('finish');
      });

      const details = warnSpy.mock.calls[0][2];
      expect(details.body).toContain(placeholder);
      expect(details.body).not.toContain('hunter2');
    });

    it('downgrades expected OIDC 404 and unauthenticated GET 401 probes to DEBUG', async () => {
      vi.resetModules();
      const { logger } = await import('../../src/utils/system/logging/logger');
      const { requestLogger } = await import('../../src/utils/system/logging/middleware');
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});

      const oidc = createMockReqRes({ method: 'GET', originalUrl: '/api/auth/oidc/config/public' });
      requestLogger(oidc.req as any, oidc.res as any, () => {
        oidc.res.statusCode = 404;
        oidc.res.emit('finish');
      });

      const unauth = createMockReqRes({ method: 'GET', originalUrl: '/api/profile' });
      requestLogger(unauth.req as any, unauth.res as any, () => {
        unauth.res.statusCode = 401;
        unauth.res.emit('finish');
      });

      expect(warnSpy).not.toHaveBeenCalled();
      expect(debugSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('systemLogRepository filters', () => {
    it('supports PROBLEMS / comma-separated levels, details search, and structured JSONB filters', async () => {
      vi.resetModules();
      const queryMock = vi.fn().mockResolvedValue({ rows: [{ count: '0' }] });
      vi.doMock('../../src/config/database', () => ({
        default: { query: queryMock },
      }));

      const { systemLogRepository } = await import('../../src/services/domain/system/repositories/system-log.repository');

      await systemLogRepository.findAll({
        page: 1,
        limit: 50,
        level: 'ERROR,WARN',
        search: '99bikes',
        requestId: 'REQ-abc',
        domain: '99bikes.com.au',
        productId: 42,
      });

      const [selectSql, selectParams] = queryMock.mock.calls[0];
      expect(selectSql).toContain('level = ANY($1::text[])');
      expect(selectSql).toContain("COALESCE(details::text, '') ILIKE $2");
      expect(selectSql).toContain("details->>'requestId' = $3");
      expect(selectSql).toContain("(details->>'retailer_domain' = $4 OR details->>'domain' = $4)");
      expect(selectSql).toContain("details->>'product_id' = $5");
      expect(selectParams).toEqual([
        ['ERROR', 'WARN'],
        '%99bikes%',
        'REQ-abc',
        '99bikes.com.au',
        '42',
        50,
        0,
      ]);

      queryMock.mockClear();
      await systemLogRepository.clearAll({ level: 'PROBLEMS', context: 'Scraper' });
      const [deleteSql, deleteParams] = queryMock.mock.calls[0];
      expect(deleteSql).toContain('level = ANY($1::text[])');
      expect(deleteSql).toContain('context = $2');
      expect(deleteParams).toEqual([['ERROR', 'WARN'], 'Scraper']);

      queryMock.mockClear();
      await systemLogRepository.findAll({ scope: 'scrape' });
      const [scrapeSql, scrapeParams] = queryMock.mock.calls[0];
      const [scrapeCtxSql] = queryMock.mock.calls[2];
      expect(scrapeSql).toContain('context = ANY($1::text[])');
      expect(scrapeParams[0]).toEqual(['Scraper', 'Extraction', 'AI', 'Products', 'Retailers']);
      expect(scrapeCtxSql).toContain('WHERE context = ANY($1::text[])');

      queryMock.mockClear();
      await systemLogRepository.findAll({ scope: 'system' });
      const [sysSql, sysParams] = queryMock.mock.calls[0];
      const [sysCtxSql] = queryMock.mock.calls[2];
      expect(sysSql).toContain('NOT (context = ANY($1::text[]))');
      expect(sysParams[0]).toEqual(['Scraper', 'Extraction', 'AI', 'Products', 'Retailers']);
      expect(sysCtxSql).toContain('WHERE NOT (context = ANY($1::text[]))');

      queryMock.mockClear();
      await systemLogRepository.clearAll({ scope: 'system', level: 'WARN' });
      const [clearSysSql, clearSysParams] = queryMock.mock.calls[0];
      expect(clearSysSql).toContain('NOT (context = ANY($1::text[]))');
      expect(clearSysSql).toContain('level = $2');
      expect(clearSysParams).toEqual([['Scraper', 'Extraction', 'AI', 'Products', 'Retailers'], 'WARN']);

      queryMock.mockClear();
      const filters = { scope: 'all' as const, search: 'x', requestId: 'REQ-abc', domain: 'shop.test', productId: 42 };
      await systemLogRepository.findAll(filters);
      await systemLogRepository.clearAll(filters);
      const whereOf = (sql: string) => sql.match(/WHERE .*?(?= ORDER BY|$)/)?.[0].trim();
      const [listCall, , , purgeCall] = queryMock.mock.calls;
      expect(whereOf(purgeCall[0])).toContain("details->>'requestId'");
      expect(whereOf(purgeCall[0])).toBe(whereOf(listCall[0]));

      vi.doUnmock('../../src/config/database');
    });
  });

  describe('withRetry log level', () => {
    it('logs intermediate retry attempts at DEBUG with logDetails', async () => {
      vi.resetModules();
      const { logger } = await import('../../src/utils/system/logging/logger');
      const { withRetry } = await import('../../src/utils/system/retry');
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});

      let calls = 0;
      const result = await withRetry(
        async () => {
          calls++;
          if (calls === 1) {
            const err = new Error('Service Unavailable') as Error & { status?: number };
            err.status = 503;
            throw err;
          }
          return 'ok';
        },
        { maxRetries: 1, initialDelay: 1, logDetails: { retailer_domain: 'example.com' } },
        'gemini-Extract',
        'AI'
      );

      expect(result).toBe('ok');
      expect(warnSpy).not.toHaveBeenCalled();
      expect(debugSpy).toHaveBeenCalledTimes(1);
      expect(debugSpy.mock.calls[0][1]).toBe('AI');
      expect(debugSpy.mock.calls[0][2]).toEqual({ retailer_domain: 'example.com' });
    });
  });

  describe('auto-config no-op skip and refresh log level', () => {
    it('skips upsert when existing retailer config has no structural or metadata changes', async () => {
      vi.resetModules();
      const mockClient = { query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() };
      const mockUpsert = vi.fn().mockResolvedValue({});

      vi.doMock('../../src/config/database', () => ({
        default: { connect: vi.fn().mockResolvedValue(mockClient), query: vi.fn().mockResolvedValue({ rows: [] }) },
      }));
      vi.doMock('../../src/models', () => ({
        retailerRepository: {
          getByDomainForUpdate: vi.fn().mockResolvedValue({
            id: 1,
            domain: 'example.com',
            name: 'Example',
            price_selectors: [],
            deal_price_selectors: [],
            member_price_selectors: [],
            pre_order_price_selectors: [],
            original_price_selectors: [],
            active: true,
            description: 'Auto-configured via refresh',
            selector_metadata: { selectors: {} },
          }),
          upsert: mockUpsert,
        },
      }));
      vi.doMock('../../src/utils/cache', () => ({
        configCache: { invalidate: vi.fn() },
        regionalMappingCache: { getLookupDomain: vi.fn().mockResolvedValue('example.com') },
        settingsCache: {
          getPriceSelectors: vi.fn().mockResolvedValue([]),
          getDealPriceSelectors: vi.fn().mockResolvedValue([]),
          getMemberPriceSelectors: vi.fn().mockResolvedValue([]),
          getPreOrderPriceSelectors: vi.fn().mockResolvedValue([]),
          getOriginalPriceSelectors: vi.fn().mockResolvedValue([]),
          getNameSelectors: vi.fn().mockResolvedValue([]),
          getRetailerNameSelectors: vi.fn().mockResolvedValue([]),
          getImageSelectors: vi.fn().mockResolvedValue([]),
          getGenericExclusionSelectors: vi.fn().mockResolvedValue([]),
          getGenericStockSelectors: vi.fn().mockResolvedValue([]),
          getGenericInStockPhrases: vi.fn().mockResolvedValue([]),
          getGenericOutOfStockPhrases: vi.fn().mockResolvedValue([]),
          getGenericPreOrderPhrases: vi.fn().mockResolvedValue([]),
          getGenericAIPriceSelectors: vi.fn().mockResolvedValue([]),
          getAISettings: vi.fn().mockResolvedValue({ ai_enabled: false }),
          get: vi.fn().mockResolvedValue('[]'),
        },
      }));
      vi.doMock('../../src/services/domain/system', () => ({
        systemService: { getSetting: vi.fn().mockResolvedValue('false') },
      }));

      const { logger } = await import('../../src/utils/system/logging/logger');
      const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const { runAutoRetailerConfig } = await import('../../src/services/domain/product/utils/auto-config');

      await runAutoRetailerConfig({
        url: 'https://example.com/p/1',
        productId: 10,
        html: '<html></html>',
        scrapedData: {
          price: { price: 20, currency: 'AUD' },
          priceCandidates: [{ price: 20, currency: 'AUD', method: 'json-ld', confidence: 0.9 }],
          selectedMethod: 'json-ld',
          needsReview: false,
          name: 'Item',
          stockStatus: 'in_stock',
          imageUrl: '',
          url: 'https://example.com/p/1',
          aiStatus: null,
        },
        source: 'refresh',
        client: mockClient as any,
      });

      expect(mockUpsert).not.toHaveBeenCalled();
      expect(infoSpy).not.toHaveBeenCalled();

      vi.doUnmock('../../src/config/database');
      vi.doUnmock('../../src/models');
      vi.doUnmock('../../src/utils/cache');
      vi.doUnmock('../../src/services/domain/system');
    });
  });

  describe('ProductRefreshService transient failure log throttling', () => {
    it('logs WARN on milestone failure streaks (1..3, 6, 10) and DEBUG in between with retailer_domain', async () => {
      vi.resetModules();
      const recordFailure = vi.fn();
      vi.doMock('../../src/models', () => ({
        productRepository: {
          findById: vi.fn().mockResolvedValue(null),
          getPreferredExtractionMethod: vi.fn().mockResolvedValue(null),
          getAnchorPrice: vi.fn().mockResolvedValue(null),
          isAiVerificationDisabled: vi.fn().mockResolvedValue(true),
          isAiExtractionDisabled: vi.fn().mockResolvedValue(true),
          recordFailure,
          clearFailureState: vi.fn(),
          setPageGoneStreak: vi.fn(),
          setUnavailableReason: vi.fn(),
          setPaused: vi.fn(),
        },
        priceHistoryRepository: { getLatest: vi.fn().mockResolvedValue(null) },
      }));
      vi.doMock('../../src/services/scraper', () => ({
        scrapeProductWithVoting: vi.fn().mockResolvedValue({
          name: null,
          price: null,
          imageUrl: null,
          url: 'https://www.99bikes.com.au/products/test',
          stockStatus: 'unknown',
          aiStatus: null,
          priceCandidates: [],
          needsReview: false,
          failureReason: 'bot_challenge',
          unavailableReason: 'bot_or_challenge',
        }),
      }));
      vi.doMock('../../src/services/domain/product/ProductPersistenceService', () => ({
        productPersistenceService: { saveScrapeResult: vi.fn().mockResolvedValue(null) },
      }));
      vi.doMock('../../src/services/domain/product/notifications/index', () => ({
        productNotificationService: { notifyNotAvailable: vi.fn().mockResolvedValue(undefined) },
      }));
      vi.doMock('../../src/utils/system/url-safety', () => ({
        assertUrlIsSafe: vi.fn().mockResolvedValue(undefined),
        UnsafeUrlError: class UnsafeUrlError extends Error {},
      }));

      const { logger } = await import('../../src/utils/system/logging/logger');
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
      const { productRefreshService } = await import('../../src/services/domain/product/ProductRefreshService');

      const baseProduct = {
        id: 77,
        user_id: 1,
        url: 'https://www.99bikes.com.au/products/test',
        stock_status: 'in_stock',
        page_gone_streak: 0,
        checking_paused: false,
        auto_paused: false,
      } as any;

      recordFailure.mockResolvedValueOnce(1);
      await productRefreshService.refreshProduct(baseProduct);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][2]).toMatchObject({
        product_id: 77,
        retailer_domain: '99bikes.com.au',
        failure_streak: 1,
      });

      warnSpy.mockClear();
      debugSpy.mockClear();
      recordFailure.mockResolvedValueOnce(4);
      await productRefreshService.refreshProduct(baseProduct);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(debugSpy).toHaveBeenCalledTimes(1);
      expect(debugSpy.mock.calls[0][2]).toMatchObject({
        product_id: 77,
        retailer_domain: '99bikes.com.au',
        failure_streak: 4,
      });

      vi.doUnmock('../../src/models');
      vi.doUnmock('../../src/services/scraper');
      vi.doUnmock('../../src/services/domain/product/ProductPersistenceService');
      vi.doUnmock('../../src/services/domain/product/notifications/index');
      vi.doUnmock('../../src/utils/system/url-safety');
    });
  });
});
