import { MigrationContext } from '../config/migrate';

/**
 * Recovers the alert settings that migration 020 dropped for grouped products
 * (issue #320).
 *
 * 020 took two paths and only one carried `target_price`,
 * `price_drop_threshold` and `notify_back_in_stock` across:
 *
 *   - A product with no group got a freshly INSERTed item, and the INSERT
 *     selected those three columns from the product. Correct.
 *   - A `product_groups` row was RENAMEd to `items` and the three columns were
 *     then ADDed to it, arriving NULL / false. Nothing ever populated them.
 *
 * So any install that used product groups lost its target prices, drop
 * thresholds and back-in-stock flags, and the only symptom is price-drop
 * notifications quietly never firing again.
 *
 * The values are still recoverable because the identically-named columns on
 * `products` are retained for 020's rollback and have not been dropped yet.
 * This migration has to land before the migration that drops them, or the data
 * is gone for good.
 *
 * Numbering: 028, 029 and 030 are claimed by pull requests in flight (#298,
 * #299, #302). Taking 031 avoids forcing those to renumber; the runner applies
 * by filename and a gap is harmless. This backfill depends on nothing between
 * 020 and here.
 */

/** Columns this migration writes, used by both up and down. */
const BACKUP_TABLE = '_backup_031_item_alert_settings';

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Nothing to do on an install whose items table predates the alert columns
    // or that has no products table to read from.
    const shape = await client.query(`
      SELECT
        (SELECT count(*) FROM information_schema.columns
          WHERE table_schema='public' AND table_name='items'
            AND column_name IN ('target_price','price_drop_threshold','notify_back_in_stock')) AS item_cols,
        (SELECT count(*) FROM information_schema.columns
          WHERE table_schema='public' AND table_name='products'
            AND column_name IN ('target_price','price_drop_threshold','notify_back_in_stock')) AS product_cols
    `);
    const { item_cols, product_cols } = shape.rows[0];
    if (Number(item_cols) < 3 || Number(product_cols) < 3) {
      // The legacy product columns are already gone, or items predates the
      // alert columns. Either way there is nothing to recover from.
      await client.query('COMMIT');
      return;
    }

    // Snapshot the rows about to change, so down is a real rollback rather than
    // a no-op over a data mutation.
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
        id integer PRIMARY KEY,
        target_price numeric(10,2),
        price_drop_threshold numeric(10,2),
        notify_back_in_stock boolean,
        taken_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      INSERT INTO ${BACKUP_TABLE} (id, target_price, price_drop_threshold, notify_back_in_stock)
      SELECT id, target_price, price_drop_threshold, notify_back_in_stock FROM items
      ON CONFLICT (id) DO NOTHING;
    `);

    // One candidate row per item.
    //
    // The two numerics come from a single product so the pair stays coherent --
    // taking a target from one listing and a threshold from another would
    // invent a combination the user never configured. The primary listing wins,
    // then the lowest id for determinism.
    //
    // The boolean is OR-ed across every listing instead. It is the flag whose
    // failure mode is silence: a user who asked to hear about a restock on any
    // listing should still hear about it, and over-notifying is the safer error.
    await client.query(`
      UPDATE items i
      SET target_price         = COALESCE(i.target_price, c.target_price),
          price_drop_threshold = COALESCE(i.price_drop_threshold, c.price_drop_threshold),
          notify_back_in_stock = COALESCE(i.notify_back_in_stock, false) OR c.notify_any,
          updated_at           = CURRENT_TIMESTAMP
      FROM (
        SELECT DISTINCT ON (p.item_id)
               p.item_id,
               p.target_price,
               p.price_drop_threshold,
               bool_or(COALESCE(p.notify_back_in_stock, false))
                 OVER (PARTITION BY p.item_id) AS notify_any
        FROM products p
        WHERE p.item_id IS NOT NULL
        ORDER BY p.item_id, (p.is_primary IS TRUE) DESC, p.id ASC
      ) c
      WHERE i.id = c.item_id
        AND (
          (i.target_price IS NULL AND c.target_price IS NOT NULL)
          OR (i.price_drop_threshold IS NULL AND c.price_drop_threshold IS NOT NULL)
          OR (COALESCE(i.notify_back_in_stock, false) = false AND c.notify_any)
        );
    `);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const down = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tableCheck = await client.query(`
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = '${BACKUP_TABLE}';
    `);

    if (tableCheck.rows.length > 0) {
      await client.query(`
        UPDATE items i
        SET target_price         = b.target_price,
            price_drop_threshold = b.price_drop_threshold,
            notify_back_in_stock = b.notify_back_in_stock,
            updated_at           = CURRENT_TIMESTAMP
        FROM ${BACKUP_TABLE} b
        WHERE i.id = b.id;
      `);
      await client.query(`DROP TABLE IF EXISTS ${BACKUP_TABLE};`);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};
