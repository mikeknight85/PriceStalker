import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The heuristic (non-AI) re-map path, and what it is allowed to overwrite
 * (issue #318).
 *
 * `retailer_configs` updates are gated on presence, not emptiness: a field
 * that is absent from the payload keeps its stored value, and a field that is
 * present replaces it even when it is empty. That is deliberate -- it is how an
 * admin clears a selector list (issue #32) -- and the repository says so:
 * "Callers that must not clobber existing data (e.g. AI auto-mapping) simply
 * omit fields they have no values for."
 *
 * The AI path honours that. It builds its payload field by field and includes
 * only what the model actually returned. The heuristic path assembled one
 * object literal with every field in it, so each sweep that found nothing
 * passed `[]` or `null` -- and deleted whatever a user or the AI had learned
 * for that domain.
 */

const { upsert, settings } = vi.hoisted(() => ({
  upsert: vi.fn(),
  settings: {
    price: ['.price', '[itemprop="price"]', '.product-price'],
    image: ['.product-image img'],
    name: ['h1.product-title'],
  },
}));

vi.mock('../../src/models', () => ({
  retailerRepository: { upsert },
}));

vi.mock('../../src/utils/cache', () => ({
  configCache: { invalidate: vi.fn() },
  settingsCache: {
    getPriceSelectors: vi.fn(async () => settings.price),
    getImageSelectors: vi.fn(async () => settings.image),
    getNameSelectors: vi.fn(async () => settings.name),
    getRemoteScraperUrl: vi.fn(async () => ''),
  },
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { handleHeuristicAutoMapping } from '../../src/services/scraper/orchestration/maintenance';

/**
 * A page whose price is in a generically-matched element and whose JSON-LD
 * carries a price, but which has no image, name or add-to-cart markup the
 * sweep recognises -- the ordinary case for a minimal or unusual retailer.
 */
const pageWithOnlyAPrice = `
  <html><body>
    <div class="price">49.99</div>
    <script type="application/ld+json">
      {"@type":"Product","offers":{"price":"49.99"}}
    </script>
  </body></html>
`;

/** What an admin or the AI had already taught the system about this domain. */
const learnedConfig = {
  id: 7,
  domain: 'shop.example.com',
  name: 'Shop Example',
  currency_hint: 'CHF',
  price_selectors: ['.buybox__price-now'],
  image_selectors: ['.gallery__hero img'],
  name_selectors: ['h1[data-testid="product-title"]'],
  stock_selectors: ['button[data-testid="add-to-basket"]'],
  jsonld_price_key: 'offers[0].price',
  jsonld_image_key: 'image',
  jsonld_name_key: 'name',
};

async function remap(html: string, existingConfig: any = learnedConfig, currencyHint: string | null = null) {
  upsert.mockResolvedValue({ ...existingConfig, re_auto_map: false });
  const extractionSteps: string[] = [];
  await handleHeuristicAutoMapping({
    html,
    url: 'https://shop.example.com/p/1',
    domain: 'shop.example.com',
    currencyHint,
    localeHint: 'de-CH',
    extractionSteps,
    learnedFlags: {},
    existingConfig: existingConfig as any,
  });
  return { payload: upsert.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined, extractionSteps };
}

beforeEach(() => {
  upsert.mockReset();
});

describe('issue #318: a heuristic re-map must not delete what it did not find', () => {
  it('omits the selector lists its sweep found nothing for', async () => {
    const { payload } = await remap(pageWithOnlyAPrice);

    // Present-and-empty is a delete, so these must be absent entirely. Before
    // the fix each arrived as `[]` and wiped the learned list.
    expect(payload).not.toHaveProperty('image_selectors');
    expect(payload).not.toHaveProperty('name_selectors');
    expect(payload).not.toHaveProperty('stock_selectors');
  });

  it('omits the JSON-LD keys it did not find', async () => {
    const { payload } = await remap(pageWithOnlyAPrice);

    // The page's JSON-LD has a price and nothing else, so only that key is
    // knowledge. `null` for the other two is not "no opinion" -- it deletes.
    expect(payload?.jsonld_price_key).toBe('offers.price');
    expect(payload).not.toHaveProperty('jsonld_image_key');
    expect(payload).not.toHaveProperty('jsonld_name_key');
  });

  it('omits the currency hint when the scrape resolved none', async () => {
    const { payload } = await remap(pageWithOnlyAPrice, learnedConfig, null);

    // A re-map that could not tell what currency the page is in must leave the
    // stored CHF alone, not replace it with null.
    expect(payload).not.toHaveProperty('currency_hint');
  });

  it('still writes what it did find', async () => {
    const pageWithEverything = `
      <html><body>
        <h1 class="product-title">Thing</h1>
        <div class="product-image"><img src="/thing.jpg"></div>
        <div class="price">49.99</div>
        <button id="add-to-cart-button">Add to cart</button>
        <script type="application/ld+json">
          {"@type":"Product","name":"Thing","image":"/thing.jpg","offers":{"price":"49.99"}}
        </script>
      </body></html>
    `;
    const { payload } = await remap(pageWithEverything, learnedConfig, 'CHF');

    expect(payload?.name_selectors).toEqual(['h1.product-title']);
    expect(payload?.image_selectors).toEqual(['.product-image img']);
    expect(payload?.stock_selectors).toEqual(['button[id*="add-to-cart" i]', '#add-to-cart-button']);
    expect(payload?.currency_hint).toBe('CHF');
    expect(payload?.jsonld_name_key).toBe('name');
    expect(payload?.jsonld_image_key).toBe('image');
  });

  it('does not store generic price selectors as the domain\'s own rules', async () => {
    const { payload, extractionSteps } = await remap(pageWithOnlyAPrice);

    // `.price` came from `generic_price_selectors`, which every scrape of every
    // domain already tries. Writing it to `retailer_configs.price_selectors`
    // does not teach anything -- it reclassifies the same match from
    // `generic-css` (consensus weight 0.2) to `custom-css` (1.5), so one loose
    // generic match now carries consensus alone where five distinct ones were
    // needed before. It also turns the generic pass off for the domain, because
    // extraction runs the custom selectors *or* the generic list, never both --
    // freezing the domain on whichever generic selectors happened to match this
    // one page.
    //
    // `runAutoRetailerConfig` agrees: it refuses to promote a generic selector
    // and strips pre-existing ones from the stored arrays, so the next
    // successful scrape deleted these anyway.
    expect(payload).not.toHaveProperty('price_selectors');
    expect(payload?.jsonld_price_key).toBe('offers.price');
    // And it says so in the trace, rather than silently finding nothing.
    expect(extractionSteps.join('\n')).toContain('not stored as retailer rules');
  });

  it('leaves the learned price selectors in place rather than replacing them', async () => {
    const { payload } = await remap(pageWithOnlyAPrice);

    // The originally reported symptom: a re-map discarding a hand-curated list.
    expect(payload).not.toHaveProperty('price_selectors');
    expect(payload?.domain).toBe('shop.example.com');
    expect(payload?.re_auto_map).toBe(false);
  });

  it('declines to save when it found no price rule at all', async () => {
    const { payload } = await remap('<html><body><p>Nothing here</p></body></html>');

    expect(payload).toBeUndefined();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('names a new domain but never renames a known one', async () => {
    const { payload: known } = await remap(pageWithOnlyAPrice);
    expect(known?.name).toBe('Shop Example');

    const { payload: fresh } = await remap(pageWithOnlyAPrice, null);
    expect(fresh?.name).toBe('Shop');
  });

  it('detects ProductGroup, AggregateOffer.lowPrice, and @id-linked offers in JSON-LD', async () => {
    const aggregateHtml = `
      <html><body>
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "ProductGroup",
              "name": "Trail Shoes",
              "image": "https://shop.example.com/shoe.jpg",
              "offers": { "@id": "#agg" }
            },
            {
              "@type": "AggregateOffer",
              "@id": "#agg",
              "lowPrice": "89.99"
            }
          ]
        }
        </script>
      </body></html>
    `;
    const { payload } = await remap(aggregateHtml, null);
    expect(payload?.jsonld_price_key).toBe('offers.lowPrice');
    expect(payload?.jsonld_name_key).toBe('name');
    expect(payload?.jsonld_image_key).toBe('image');
  });
});
