import { describe, it, expect } from 'vitest';
import { describeAddFailure } from '../../src/services/domain/product/add/failure-message';
import type { BrowserRenderOutcome } from '../../src/types/scraper';

/** What a failed add tells an admin, and what it tells everybody else (issue #306). */
const admin = { isAdmin: true, retailer: 'shop.example', isBrowserScraperOff: false };
const user = { ...admin, isAdmin: false };
const rendered = (browserRender: BrowserRenderOutcome) => ({ failureReason: 'no_price_found' as const, browserRender });

describe('describeAddFailure', () => {
  it('gives an admin the setting, its reach, and a link to a retailer that exists', () => {
    const { message, adminLink } = describeAddFailure(rendered('configured_retailer'), admin);
    expect(message).toContain('Set Scrape Engine to Browser Scraper (Chromium) for shop.example');
    expect(message).toContain('all products of this shop');
    expect(adminLink).toEqual({ section: 'retailers', retailer: 'shop.example' });
  });

  it.each<BrowserRenderOutcome>(['configured_retailer', 'updates_disabled', 'switched_off', 'no_url', 'failed'])(
    'sends other users to their administrator, without a link or an admin path (%s)', outcome => {
      const { message, adminLink } = describeAddFailure(rendered(outcome), user);
      expect(message).toMatch(/your administrator/);
      expect(message).not.toContain('Admin ->');
      expect(adminLink).toBeUndefined();
      expect(describeAddFailure(rendered(outcome), admin).adminLink).toBeDefined();
    }
  );

  it('mentions the reach of the setting to other users too', () => {
    expect(describeAddFailure(rendered('configured_retailer'), user).message).toContain('all products of this shop');
  });

  it.each([admin, user])('names the switch when it is off (admin: $isAdmin)', reader => {
    const off = { ...reader, isBrowserScraperOff: true };
    for (const scrape of [
      rendered('switched_off'),
      { failureReason: 'browser_scraper_disabled' as const },
      { failureReason: 'bot_challenge' as const, failureDetail: 'Cloudflare Challenge' },
    ]) {
      expect(describeAddFailure(scrape, off).message).toContain('switched off for the whole system');
    }
  });

  it('explains the page before it explains auto-mapping', () => {
    expect(describeAddFailure({ failureReason: 'auto_map_rejected', browserRender: 'no_url' }, admin).message)
      .toContain('no Browser Scraper is set up');
  });

  it.each<BrowserRenderOutcome>(['no_price', 'other_page', 'blocked'])('does not advise a browser that was already used (%s)', outcome => {
    expect(describeAddFailure(rendered(outcome), admin).message).not.toMatch(/enable|switch on|set Scrape Engine/i);
  });

  it('does not send anyone to a retailer that does not exist', () => {
    expect(describeAddFailure({ failureReason: 'no_price_found' }, admin).message).not.toContain('Admin ->');
  });
});
