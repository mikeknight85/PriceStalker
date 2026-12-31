import { type CheerioAPI } from 'cheerio';

/**
 * Detects common bot challenges in HTML.
 *
 * Getting this wrong is expensive in a specific way (issue #149). A challenge
 * page arrives with HTTP 200 and looks, to everything downstream, like a
 * product page that simply has no price on it. So a miss here means:
 * extraction finds nothing, AI auto-mapping generates a config from challenge
 * HTML and rejects it, the add fails with a flat 400 explaining nothing, and
 * the browser-scraper fallback never fires because it is gated on the
 * challengeReason this function returns.
 *
 * Matching was case-sensitive, which missed four things outright -- including
 * `PerimeterX`, the vendor's own casing of its own name, and Amazon's
 * `/errors_page/validateCaptcha`. Everything is matched case-insensitively now.
 *
 * ## Why regexes rather than html.toLowerCase()
 *
 * This runs on every scrape, and a real product page is routinely several
 * megabytes. Lowercasing it would allocate a second copy of the whole document
 * every time, on the path where we expect to find nothing. These patterns are
 * compiled once at module load and scan in place.
 */

/** Body markers, compiled once. Order is irrelevant; each is tried in turn. */
const AKAMAI_BODY = /Reference\s*#18\.|errors\.edgesuite\.net/i;

/**
 * Akamai Bot Manager's *second* block page: the behavioural-challenge
 * interstitial (issue #67).
 *
 * It is nothing like the Access Denied page. It arrives with **HTTP 200**, is
 * about 2.7KB, and has **no `<title>` element at all**, so every pattern above
 * -- and every Cloudflare, DataDome, Incapsula and PerimeterX pattern below --
 * returned zero matches against the captured sample. The measured consequence:
 * it is scraped as a product page that happens to have no price, so
 * `challengeReason` stays null, the browser fallback never fires, auto-mapping
 * runs on challenge HTML, and the user is advised to enable the Browser
 * Scraper for what was in fact a bot wall.
 *
 * These markers come from Akamai's own interstitial template -- the "cpt"
 * container, the behavioural tile widget, and the "protected by Akamai"
 * footer. They are names no product page has any reason to contain, which is
 * why they are matched on their own:
 *
 *   <div id="sec-if-cpt-container" role="main" style="display: none">
 *     <div class="behavioral-content">
 *       <div id="sec-bc-text-container"></div>
 *       <div id="sec-bc-tile-parent">…
 *       <div class="scf-akamai-logo-sec-abc">
 *
 * Deliberately *not* matched here: the word "akamai" on its own, and
 * `behavioral-content` on its own. A false positive stops a scrape that works,
 * and plenty of retailers mention their CDN in a script URL or a comment.
 */
const AKAMAI_BEHAVIORAL_BODY = /sec-if-cpt-container|scf-akamai-logo|sec-bc-tile-parent|sec-bc-text-container/i;

/**
 * The Bot Manager sensor pixel, which is only evidence when the page is tiny.
 *
 * `/akam/13/pixel_<hex>` is the `<noscript>` fallback for Akamai's sensor. The
 * edge injects that sensor into **ordinary protected pages too**, not only
 * challenges, so on its own it would flag every working page on a
 * Bot-Manager-protected retailer -- exactly the false positive that stops a
 * scrape that was succeeding. It is therefore only read together with the size
 * guard below: a 2.7KB document carrying the sensor and nothing else is a
 * challenge, a 387KB product page carrying the same sensor is a product page.
 */
const AKAMAI_SENSOR_PIXEL = /\/akam\/\d+\/pixel_/i;
const CLOUDFLARE_BODY = /cloudflare-static|cf-browser-verification|\/cdn-cgi\/challenge-platform/i;
const DATADOME_BODY = /geo\.captcha|dd-captcha|datadome\.co/i;
const INCAPSULA_BODY = /Incapsula incident ID|_Incapsula_Resource/i;
const PERIMETERX_BODY = /perimeterx|px-captcha|block\.perimeterx\.net/i;

/**
 * Kasada interstitial markers (e.g. Kmart Australia).
 *
 * Like Akamai's behavioural interstitial, Kasada serves an HTTP 200 HTML
 * shell (~1.3KB raw, ~9.4KB rendered) with no `<title>` element and a
 * `/149e9513-01fa-4fb0-aad4-566afd725d1b/.../ips.js?KP_UIDz=...&x-kpsdk-im=...`
 * script tag. Because Kasada-protected sites can also inject its passive
 * SDK on full product pages, these markers are size-gated by
 * `GENERIC_BODY_MAX_BYTES` just like `AKAMAI_SENSOR_PIXEL`.
 */
const KASADA_BODY = /149e9513-01fa-4fb0-aad4-566afd725d1b|x-kpsdk-im|KP_UIDz/i;

/**
 * Generic last-resort markers, only ever applied to a small body.
 *
 * The size guard is what keeps the word "captcha" appearing somewhere in a
 * genuine 3MB product page from taking that product offline. A challenge page
 * is small by nature -- the ones measured on this project are 2.8KB and 8.3KB.
 */
const GENERIC_BODY = /captcha|prove you are human|are you a robot|unusual traffic|automated access|sorry,\s*we\s*couldn['’]?t\s*load\s*this\s*page\s*right\s*now/i;
const GENERIC_BODY_MAX_BYTES = 25000;

/** Titles are cheap to test and far more specific, so they are never size-gated. */
const AKAMAI_TITLE = /access denied/i;
const ROBOT_TITLE = /are you a robot|robot check|verify you are human|bot verification|verify you are a human/i;
const CLOUDFLARE_TITLE = /just a moment|cloudflare|attention required/i;
const PERIMETERX_TITLE = /access to this page has been denied/i;
/** Amazon serves its CAPTCHA under this title, which matched nothing before. */
const AMAZON_TITLE = /server busy|robot check/i;
const GENERIC_TITLE = /captcha|are you human|security check/i;

export function detectBotChallenge(html: string, $: CheerioAPI): string | null {
  const title = $('title').text();

  // Akamai / Edgesuite (Kmart, Target). The title test was an exact equality
  // against 'access denied', so anything with a suffix -- "Access Denied -
  // Target Australia" -- fell straight through.
  if (AKAMAI_TITLE.test(title) || AKAMAI_BODY.test(html)) {
    return 'Akamai Access Denied';
  }

  // Akamai's other block page. Named separately from Access Denied because the
  // two are different responses from different parts of Bot Manager, arrive
  // with different status codes, and the log line saying which one happened is
  // the difference between "we were refused" and "we were asked to prove
  // ourselves in a browser".
  if (
    AKAMAI_BEHAVIORAL_BODY.test(html) ||
    (html.length < GENERIC_BODY_MAX_BYTES &&
      AKAMAI_SENSOR_PIXEL.test(html) &&
      !detectSiteMaintenance(html, $))
  ) {
    return 'Akamai Behavioural Challenge';
  }

  // Retailer-specific robot interstitials (e.g. digitec/galaxus "Are you a
  // robot?"). These pages carry robots-noindex and no product data, so
  // without this check they are misread as soft-404 dead pages.
  if (ROBOT_TITLE.test(title)) {
    return 'Robot Check Interstitial';
  }

  if (CLOUDFLARE_TITLE.test(title) || CLOUDFLARE_BODY.test(html)) {
    return 'Cloudflare Challenge';
  }

  if (DATADOME_BODY.test(html)) {
    return 'DataDome Challenge';
  }

  if (INCAPSULA_BODY.test(html)) {
    return 'Imperva/Incapsula Challenge';
  }

  if (PERIMETERX_TITLE.test(title) || PERIMETERX_BODY.test(html)) {
    return 'PerimeterX Challenge';
  }

  if (html.length < GENERIC_BODY_MAX_BYTES && KASADA_BODY.test(html)) {
    return 'Kasada Challenge';
  }

  // Amazon's CAPTCHA page: title "Server Busy", body linking
  // /errors_page/validateCaptcha. Named separately from the generic branch
  // because "no price found" on Amazon is a common enough report that the log
  // line saying which of the two happened is worth having.
  if (AMAZON_TITLE.test(title)) {
    return 'Amazon Bot Challenge';
  }

  // Generic signals. The title is checked whatever the page size; the body only
  // when the page is too small to be a real product page.
  if (GENERIC_TITLE.test(title) || (html.length < GENERIC_BODY_MAX_BYTES && GENERIC_BODY.test(html))) {
    return 'Generic Bot Challenge';
  }

  return null;
}

const MAINTENANCE_BODY_MAX_BYTES = 65000;

const MAINTENANCE_TITLE =
  /\b(?:scheduled|planned|site|website|system|under)\s+maintenance\b|\bdown\s+for\s+maintenance\b/i;

const SITE_DOWN_TITLE =
  /\b(?:website|web\s*site|site|store|storefront|online\s+services?|service)\s+(?:(?:is|are)\s+)?(?:currently\s+|temporarily\s+)?(?:down|unavailable|offline)\b|\b(?:503\s+service\s+(?:temporarily\s+)?unavailable|service\s+temporarily\s+unavailable)\b|\b(?:we['’]?ll\s+be\s+(?:right\s+)?back|be\s+back\s+soon)\b/i;

const MAINTENANCE_BODY =
  /\b(?:currently\s+|temporarily\s+)?(?:down\s+for|under|undergoing)\s+(?:scheduled\s+|planned\s+|routine\s+|emergency\s+|system\s+|site\s+|website\s+)?maintenance\b|\b(?:performing|carrying\s+out|experiencing)\s+(?:scheduled\s+|planned\s+|routine\s+|emergency\s+|unscheduled\s+)?maintenance\b|\bscheduled\s+(?:site|website|system)\s+maintenance\b/i;

const SITE_DOWN_BODY =
  /\b(?:our\s+|the\s+|this\s+)?(?:website|web\s*site|site|online\s+store|online\s+services?|web\s*shop|storefront|website\s+and\s+app|app\s+and\s+website|service|platform)\s+(?:is|are)\s+(?:currently\s+|temporarily\s+)?(?:down|unavailable|offline|experiencing\s+(?:an\s+outage|technical\s+difficulties|issues))\b|\btemporarily\s+(?:shut\s*down|closed|taken\s+offline)\s+(?:our\s+|the\s+)?(?:website|site|online\s+services?|online\s+store|storefront|platform)\b|\b(?:503\s+service\s+(?:temporarily\s+)?unavailable|service\s+temporarily\s+unavailable)\b|\b(?:we['’]?ll\s+be\s+(?:right\s+)?back(?:\s+soon|\s+shortly|\s+online)?|back\s+online\s+(?:soon|shortly))\b/i;

const STRUCTURED_PRICE_SELECTOR =
  'meta[itemprop="price"], meta[itemprop="lowPrice"], [itemprop="price"], [itemprop="lowPrice"], meta[property="product:price:amount"], meta[property="og:price:amount"]';

/** Text of every JSON-LD block on the page. */
function jsonLdTexts($: CheerioAPI): string[] {
  return $('script')
    .toArray()
    .filter(el => ($(el).attr('type') || '').trim().toLowerCase().startsWith('application/ld+json'))
    .map(el => $(el).html() || '');
}

const JSON_LD_PRICE_VALUE = /"(?:price|lowPrice)"\s*:\s*(?:"[^"]*[1-9]|\d*\.?\d*[1-9])/;

/**
 * Whether the page carries a structured price with a value in it.
 *
 * Stricter than `hasProductEvidence`, which asks only whether this looks like a
 * product page: a JavaScript shell can ship product markup whose price is still
 * empty or zero, and that is a page whose price has yet to be rendered.
 */
export function hasStructuredPrice($: CheerioAPI): boolean {
  const inMarkup = $(STRUCTURED_PRICE_SELECTOR)
    .toArray()
    .some(el => /[1-9]/.test($(el).attr('content') || $(el).text()));
  return inMarkup || jsonLdTexts($).some(text => JSON_LD_PRICE_VALUE.test(text));
}

/**
 * Read-only check for product/price structured metadata so a live product page
 * that happens to display a maintenance banner is never misclassified.
 */
function hasProductEvidence($: CheerioAPI): boolean {
  return (
    $(STRUCTURED_PRICE_SELECTOR).length > 0 ||
    jsonLdTexts($).some(text => /"(?:Product|ProductGroup|Offer|price)"/.test(text))
  );
}

/**
 * Detects website-down or scheduled-maintenance splash pages (including HTTP 200
 * outage notices) without mutating the provided Cheerio DOM.
 */
export function detectSiteMaintenance(html: string, $: CheerioAPI): string | null {
  if (!html) return null;
  if (hasProductEvidence($)) return null;

  const title = $('title').text();
  if (MAINTENANCE_TITLE.test(title)) {
    return 'Site Maintenance Page';
  }
  if (SITE_DOWN_TITLE.test(title)) {
    return 'Site Temporarily Unavailable';
  }

  if (html.length < MAINTENANCE_BODY_MAX_BYTES) {
    const visibleText = html
      .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');

    if (MAINTENANCE_BODY.test(visibleText)) {
      return 'Site Maintenance Notice';
    }
    if (SITE_DOWN_BODY.test(visibleText)) {
      return 'Site Down Notice';
    }
  }

  return null;
}
