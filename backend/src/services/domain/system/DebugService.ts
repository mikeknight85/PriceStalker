import path from 'path';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { logger } from '../../../utils/system/logger';
import { pickerScript } from './templates/pickerScript';
import type { BlockedPage } from '../../scraper/diagnostics/selector-diagnostics';
import type { VariantTarget } from '../../../types/variants';

/** A page the Scrape Inspector fetched, kept so that selectors can be tried on it without fetching it again. */
export interface InspectedPage {
  url: string;
  html: string;
  variantTarget?: VariantTarget;
  blocked?: BlockedPage;
}

const MAX_CACHED_HTML_ENTRIES = 20;
/** Pages can be megabytes each, so the count alone does not bound the memory. */
const MAX_CACHED_HTML_CHARS = 60_000_000;
const CACHED_HTML_TTL_MS = 30 * 60 * 1000;

export class DebugService {
  private readonly pages = new Map<string, InspectedPage & { createdAt: number }>();

  /** Keeps a fetched page in memory, oldest out first. Returns the id to ask for it with. */
  cacheInspectedPage(page: InspectedPage): string {
    const now = Date.now();
    let chars = page.html.length;
    for (const [id, entry] of [...this.pages].reverse()) {
      chars += entry.html.length;
      if (now - entry.createdAt > CACHED_HTML_TTL_MS || chars > MAX_CACHED_HTML_CHARS) this.pages.delete(id);
    }
    while (this.pages.size >= MAX_CACHED_HTML_ENTRIES) this.pages.delete(this.pages.keys().next().value!);

    const id = randomUUID();
    this.pages.set(id, { ...page, createdAt: now });
    return id;
  }

  getInspectedPage(id: string): InspectedPage | null {
    const entry = this.pages.get(id);
    if (!entry) return null;
    this.pages.delete(id);
    if (Date.now() - entry.createdAt > CACHED_HTML_TTL_MS) return null;
    this.pages.set(id, entry);
    return entry;
  }

  /**
   * Save debug HTML to file
   */
  saveDebugHtml(url: string, html: string): string | null {
    try {
      const urlObj = new URL(url);
      const domain = urlObj.hostname.replace(/[^a-z0-9]/gi, '_');
      // The file is served without a sign-in, so its name must not be guessable.
      const filename = `debug_${Date.now()}_${domain}_${randomUUID()}.html`;
      const debugDir = path.join(process.cwd(), 'debug_html');
      
      if (!fs.existsSync(debugDir)) fs.mkdirSync(debugDir, { recursive: true });

      let modifiedHtml = html;
      if (html.includes('</body>')) {
        modifiedHtml = html.replace('</body>', () => pickerScript + '\n</body>');
      }

      const filePath = path.join(debugDir, filename);
      fs.writeFileSync(filePath, modifiedHtml);
      
      // Cleanup old files (keep last 50)
      const files = fs.readdirSync(debugDir)
        .map((f: any) => ({ name: f, time: fs.statSync(path.join(debugDir, f)).mtime.getTime() }))
        .sort((a: any, b: any) => b.time - a.time);
      
      if (files.length > 50) {
        files.slice(50).forEach((f: any) => {
          try {
            fs.unlinkSync(path.join(debugDir, f.name));
          } catch (e) {}
        });
      }

      return `/debug_files/${filename}`;
    } catch (e) {
      logger.debug('System | Debug | Failed to save HTML', 'Debug', e);
      return null;
    }
  }
}

export const debugService = new DebugService();
