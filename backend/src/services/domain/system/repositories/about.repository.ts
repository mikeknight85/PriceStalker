import pool from '../../../../config/database';

export interface DatabaseMetadata {
  version: string | null;
  latestMigration: string | null;
}

/**
 * Repository for read-only database metadata displayed on the Admin About page.
 */
export class AboutRepository {
  /**
   * Returns the PostgreSQL server version string and the latest executed migration name.
   */
  async getDatabaseMetadata(): Promise<DatabaseMetadata> {
    let version: string | null = null;
    let latestMigration: string | null = null;

    try {
      const { rows } = await pool.query<{ version: string }>('SELECT version() AS version');
      version = rows[0]?.version ?? null;
    } catch {
      version = null;
    }

    try {
      const { rows } = await pool.query<{ name: string }>(
        'SELECT name FROM migrations ORDER BY name DESC LIMIT 1'
      );
      latestMigration = rows[0]?.name ?? null;
    } catch {
      latestMigration = null;
    }

    return { version, latestMigration };
  }
}

export const aboutRepository = new AboutRepository();
