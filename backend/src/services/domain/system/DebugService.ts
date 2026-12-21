import path from 'path';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { logger } from '../../../utils/system/logger';
import { pickerScript } from './templates/pickerScript';

interface CachedDebugHtmlEntry {
  url: string;
  html: string;
  createdAt: number;
}

const MAX_CACHED_HTML_ENTRIES = 20;
const CACHED_HTML_TTL_MS = 30 * 60 * 1000;

export class DebugService {
  private readonly htmlCache = new Map<string, CachedDebugHtmlEntry>();

  /**
   * Store raw scraped HTML in a bounded in-memory LRU cache so the Scrape
   * Inspector can re-evaluate selectors without re-fetching the retailer.
   */
  cacheDebugHtml(url: string, html: string): string {
    const now = Date.now();
    for (const [id, entry] of this.htmlCache.entries()) {
      if (now - entry.createdAt > CACHED_HTML_TTL_MS) {
        this.htmlCache.delete(id);
      }
    }

    while (this.htmlCache.size >= MAX_CACHED_HTML_ENTRIES) {
      const oldestKey = this.htmlCache.keys().next().value;
      if (!oldestKey) break;
      this.htmlCache.delete(oldestKey);
    }

    const sessionId = randomUUID();
    this.htmlCache.set(sessionId, { url, html, createdAt: now });
    return sessionId;
  }

  /**
   * Retrieve cached HTML for a debug session if present and unexpired.
   */
  getCachedHtml(sessionId: string): { url: string; html: string } | null {
    const entry = this.htmlCache.get(sessionId);
    if (!entry) return null;

    if (Date.now() - entry.createdAt > CACHED_HTML_TTL_MS) {
      this.htmlCache.delete(sessionId);
      return null;
    }

    // Refresh LRU position
    this.htmlCache.delete(sessionId);
    this.htmlCache.set(sessionId, entry);
    return { url: entry.url, html: entry.html };
  }
  /**
   * Save debug HTML to file
   */
  saveDebugHtml(url: string, html: string): string | null {
    try {
      const urlObj = new URL(url);
      const domain = urlObj.hostname.replace(/[^a-z0-9]/gi, '_');
      const filename = `debug_${Date.now()}_${domain}.html`;
      const debugDir = path.join(process.cwd(), 'debug_html');
      
      if (!fs.existsSync(debugDir)) fs.mkdirSync(debugDir, { recursive: true });

      let modifiedHtml = html;
      if (html.includes('</body>')) {
        modifiedHtml = html.replace('</body>', pickerScript + '\n</body>');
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
