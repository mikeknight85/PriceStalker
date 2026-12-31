import type { ScrapedProductWithVoting } from '../../../../types/scraper';

/** An admin page that has the setting an error message is about. */
export interface AdminLink {
  section: 'system' | 'retailers';
  /** Shows only this retailer in the list. */
  retailer?: string;
}

export interface FailureMessage {
  message: string;
  /** Only for admins: nobody else can open it. */
  adminLink?: AdminLink;
}

export interface FailureReader {
  isAdmin: boolean;
  /** Domain the product's settings are stored under. */
  retailer: string;
  /** The Browser Scraper's master switch is off. */
  isBrowserScraperOff: boolean;
}

type FailedScrape = Pick<ScrapedProductWithVoting, 'failureReason' | 'failureDetail' | 'browserRender' | 'learnedFlags'>;

const FOR_ALL_PRODUCTS = 'This setting applies to all products of this shop.';

/**
 * Turns the scrape's failure reason into something the person adding the
 * product can act on: the exact setting for an admin, and whom to ask for
 * everybody else (issue #306).
 *
 * Every one of these previously surfaced as "Could not extract price from the
 * provided URL" with a bare 400, while the log recorded exactly what happened
 * a few lines earlier.
 */
export function describeAddFailure(scrape: FailedScrape, reader: FailureReader): FailureMessage {
  const { failureReason: reason, failureDetail: detail } = scrape;
  const suffix = detail ? ` (${detail})` : '';
  const usedBrowserScraper = Boolean(scrape.learnedFlags?.use_browser_scraper);

  switch (reason) {
    case 'browser_scraper_disabled':
      return switchedOff('This shop needs the Browser Scraper', reader.isAdmin);
    case 'bot_challenge':
      if (usedBrowserScraper) {
        return { message: `The retailer blocked the request${suffix}. The Browser Scraper was used, but the retailer presented a persistent challenge. Configure a Browser Proxy for this retailer under Admin -> Retailers, then try again.` };
      }
      if (reader.isBrowserScraperOff) {
        return switchedOff(`The retailer blocked the request${suffix}. The Browser Scraper may get through`, reader.isAdmin);
      }
      if (!reader.isAdmin) {
        return { message: `The retailer blocked the request${suffix}. Ask your administrator to enable the Browser Scraper for this retailer, or to configure a proxy.` };
      }
      return { message: `The retailer blocked the request${suffix}. Enable the Browser Scraper for this retailer under Admin -> Retailers, or configure a proxy, then try again.` };
    case 'page_unavailable':
      return { message: 'The product page could not be found. Check the URL is still live and points at a product rather than a search or category page.' };
    case 'site_maintenance':
      return { message: `The retailer's website appears to be temporarily down or under maintenance${suffix}. Please try again later.` };
    case 'browser_scraper_failed':
      return { message: `The Browser Scraper failed to fetch the page${suffix}. Check the Browser Scraper container and settings in Admin -> System.` };
    case 'no_variants_found':
      return { message: 'No variants could be found on this page using the retailer variant strategy. Check Admin -> Retailers -> Variant Tracking or try without a variant filter.' };
  }

  // Before the reasons below: that this page is built by JavaScript explains
  // why neither extraction nor auto-mapping found a price on it.
  const rendered = describeRender(scrape, reader);
  if (rendered) return rendered;

  if (reason === 'auto_map_rejected') {
    return { message: 'AI auto-mapping could not find a usable price on this page, so no retailer configuration was saved. Add price selectors for this retailer under Admin -> Retailers, or use the Live Tester to work them out.' };
  }
  return {
    message: usedBrowserScraper
      ? 'No price could be found on this page, although the Browser Scraper opened it. Check that the link points at a single product that is for sale.'
      : 'No price could be found on this page. Check that the link points at a single product that is for sale.',
  };
}

function switchedOff(why: string, isAdmin: boolean): FailureMessage {
  return isAdmin
    ? {
        message: `${why}, but it is switched off for the whole system. Switch on Enable Browser Scraper under Admin -> System -> Network & Integration, then try again.`,
        adminLink: { section: 'system' },
      }
    : { message: `${why}, but it is switched off for the whole system. Ask your administrator to switch it on.` };
}

function describeRender({ browserRender }: FailedScrape, { isAdmin, retailer }: FailureReader): FailureMessage | null {
  const needsJavaScript = 'This page needs JavaScript to show its price';
  const retailerLink: AdminLink = { section: 'retailers', retailer };

  switch (browserRender) {
    case 'switched_off':
      return switchedOff(`${needsJavaScript}. The Browser Scraper can read such pages`, isAdmin);
    case 'no_url':
      return isAdmin
        ? {
            message: `${needsJavaScript}, and no Browser Scraper is set up. Enter a Browser Scraper URL under Admin -> System -> Network & Integration, then try again.`,
            adminLink: { section: 'system' },
          }
        : { message: `${needsJavaScript}, and no Browser Scraper is set up here. Ask your administrator to set one up.` };
    case 'configured_retailer':
      return isAdmin
        ? {
            message: `${needsJavaScript}, but ${retailer} is read without it. Set Scrape Engine to Browser Scraper (Chromium) for ${retailer} under Admin -> Retailers -> Page acquisition, then try again. ${FOR_ALL_PRODUCTS}`,
            adminLink: retailerLink,
          }
        : { message: `${needsJavaScript}, but ${retailer} is read without it. Ask your administrator to set ${retailer} to the Browser Scraper. ${FOR_ALL_PRODUCTS}` };
    case 'updates_disabled':
      return isAdmin
        ? {
            message: `${needsJavaScript}, and automatic retailer updates are disabled, so the Browser Scraper was not tried. Add ${retailer} under Admin -> Retailers with Scrape Engine set to Browser Scraper (Chromium), then try again. ${FOR_ALL_PRODUCTS}`,
            adminLink: { section: 'retailers' },
          }
        : { message: `${needsJavaScript}. Ask your administrator to add ${retailer} with the Browser Scraper. ${FOR_ALL_PRODUCTS}` };
    case 'failed':
      return isAdmin
        ? {
            message: `${needsJavaScript}, but the Browser Scraper could not open it. Try again, and if it keeps failing, test the connection under Admin -> System -> Network & Integration.`,
            adminLink: { section: 'system' },
          }
        : { message: `${needsJavaScript}, but the Browser Scraper could not open it. Try again later, and tell your administrator if it keeps failing.` };
    case 'blocked':
      return { message: `${needsJavaScript}, but the shop blocked the Browser Scraper or is down for maintenance. Try again later.` };
    case 'no_price':
      return { message: 'The Browser Scraper opened this page and found no price on it either. Check that the link points at a single product that is for sale.' };
    case 'other_page':
      return { message: 'The Browser Scraper did not get to the product page, but to another one, such as a home page or a cookie notice. Check the link, and try the address shown on the product page itself.' };
    default:
      return null;
  }
}
