import axios from 'axios';

/** The service's root. The URL setting usually points at its `/scrape` endpoint. */
export function browserScraperBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/scrape$/, '');
}

/** Why the service did not answer, without the address or any credentials in it. */
export function describeScraperConnectionError(err: unknown): string {
  if (axios.isAxiosError(err)) {
    if (err.response?.status) {
      return `HTTP ${err.response.status}`;
    }
    const code = err.code || '';
    if (code === 'ECONNREFUSED') return 'connection refused';
    if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') return 'request timed out';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'host unreachable';
    if (code === 'ECONNRESET') return 'connection reset';
  }
  return 'unreachable';
}

/** Asks the service whether it is up, without opening a page. */
export async function testBrowserScraper(url: string): Promise<{ success: boolean; message?: string; error?: string }> {
  try {
    const { data } = await axios.get<{ status?: string; pool?: { activeSessions?: number; maxBrowsers?: number } }>(
      `${browserScraperBaseUrl(url)}/health`,
      { timeout: 5000 }
    );
    if (data?.status !== 'ok') {
      return { success: false, error: 'Something answered at this address, but it is not the Browser Scraper.' };
    }
    const { activeSessions, maxBrowsers } = data.pool ?? {};
    const pool = typeof activeSessions === 'number' && typeof maxBrowsers === 'number'
      ? ` ${activeSessions} of ${maxBrowsers} browsers in use.`
      : '';
    return { success: true, message: `Connected to the Browser Scraper.${pool}` };
  } catch (err) {
    return { success: false, error: `The Browser Scraper did not answer (${describeScraperConnectionError(err)}).` };
  }
}
