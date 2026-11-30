import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Repository & Migration Invariants (AGENTS.md)', () => {
  const migrationsDir = path.resolve(__dirname, '../../src/migrations');
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .sort();

  it('all migration files follow the strict 3-digit naming pattern NNN_name.ts', () => {
    const pattern = /^\d{3}_[a-z0-9_]+\.ts$/;
    for (const file of migrationFiles) {
      expect(file).toMatch(pattern);
    }
  });

  /*
   * Unique and increasing, deliberately not gapless.
   *
   * Gapless cannot be maintained and cannot be repaired. Numbers are claimed by
   * open pull requests, so a migration written while 028-030 are reserved takes
   * 031, and if those branches are abandoned the gap is permanent. Closing it
   * would mean renaming a migration -- which CLAUDE.md forbids once one has
   * shipped, because the runner records applied migrations by filename: a rename
   * makes every existing install re-run it under the new name. For a migration
   * that snapshots rows for its own rollback, the second run captures the
   * already-migrated values as the originals and the rollback is then wrong.
   *
   * Gaps are harmless to the runner, which globs the directory and sorts. What
   * actually matters is that no two migrations share a number -- that *would*
   * make the apply order depend on the rest of the filename.
   */
  it('migration sequence numbers are unique and strictly increasing', () => {
    const numbers = migrationFiles.map(f => parseInt(f.slice(0, 3), 10));

    expect(new Set(numbers).size, `duplicate migration numbers in ${migrationFiles.join(', ')}`)
      .toBe(numbers.length);

    for (let i = 1; i < numbers.length; i++) {
      expect(numbers[i], `${migrationFiles[i]} must sort after ${migrationFiles[i - 1]}`)
        .toBeGreaterThan(numbers[i - 1]);
    }
  });

  it('starts at 000', () => {
    expect(migrationFiles[0]).toMatch(/^000_/);
  });

  it('every migration exports an "up" function and a "down" function', async () => {
    for (const file of migrationFiles) {
      const fullPath = path.join(migrationsDir, file);
      const mod = await import(fullPath);
      expect(typeof mod.up, `${file} should export an "up" function`).toBe('function');
      expect(typeof mod.down, `${file} should export a "down" function`).toBe('function');
    }
  });

  it('axios is pinned to exactly 1.14.0 across all workspaces declaring it', () => {
    const rootDir = path.resolve(__dirname, '../../..');
    const packageFiles = [
      path.join(rootDir, 'package.json'),
      path.join(rootDir, 'backend/package.json'),
      path.join(rootDir, 'frontend/package.json'),
      path.join(rootDir, 'scraper/package.json'),
    ];

    for (const pkgPath of packageFiles) {
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if ('axios' in deps) {
        // Must be exact 1.14.0 - no ^, no ~, no ranges
        expect(
          deps['axios'],
          `${pkgPath} must have axios pinned to exactly "1.14.0"`
        ).toBe('1.14.0');
      }
    }
  });
});
