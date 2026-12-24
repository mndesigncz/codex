// Schéma účtenek s položkami.
//
// Stejné příkazy jsou v app/api/init/route.ts (odtud je čte kontrola SQL). Tady se
// spustí jednou za studený start, ať účtenky s položkami fungují i dřív, než někdo
// po nasazení otevře /api/init: do té doby se účtenka s položkami neuložila vůbec
// a úprava nebo smazání s vrácením do skladu končily pětistovkou (nález N45).

import { neon } from '@neondatabase/serverless';

const sql = neon(process.env.DATABASE_URL!);

let pripraveno: Promise<void> | null = null;

export function zajistiUctenky(): Promise<void> {
  if (!pripraveno) {
    pripraveno = (async () => {
      await sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS purchase_date TEXT`;
      await sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS category TEXT`;
      await sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS client_key TEXT`;
      await sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS to_stock BOOLEAN DEFAULT FALSE`;
      // Zámek účtenky: úprava a smazání téže účtenky jdou po sobě, ne přes sebe (lib/uctenkyPolozkyDb).
      await sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS lock_token TEXT`;
      await sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS lock_until TIMESTAMPTZ`;
      await sql`
        CREATE TABLE IF NOT EXISTS receipt_items (
          id SERIAL PRIMARY KEY,
          team_id INTEGER NOT NULL,
          receipt_id INTEGER NOT NULL,
          client_key TEXT NOT NULL,
          position INTEGER NOT NULL DEFAULT 0,
          name TEXT NOT NULL,
          qty NUMERIC(12,3) NOT NULL DEFAULT 1,
          unit TEXT NOT NULL DEFAULT 'ks',
          price NUMERIC(12,2),
          item_id INTEGER,
          stocked_qty NUMERIC(12,3),
          stocked_item_id INTEGER,
          created_at TIMESTAMP DEFAULT NOW()
        )`;
      // Nákupní cena, kterou řádek zapsal do skladu, komu a jaká tam byla před ním: smazaná nebo
      // odpojená účtenka cenu vrací, místo aby ve skladu zůstala cena z účtenky, která už není.
      await sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS cost_set NUMERIC(12,2)`;
      await sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS cost_prev NUMERIC(12,2)`;
      await sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS cost_item_id INTEGER`;
      // Kolik obsahu (ks, ml) bylo v jedné jednotce řádku v den nákupu: Zdražilo pak nepřepočítává historii dnešním balením.
      await sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS content_per_unit NUMERIC(14,6)`;
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS receipts_client_key ON receipts (team_id, client_key) WHERE client_key IS NOT NULL`;
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS receipt_items_key ON receipt_items (receipt_id, client_key)`;
      await sql`CREATE INDEX IF NOT EXISTS receipt_items_team ON receipt_items (team_id, receipt_id)`;
    })().catch(e => { pripraveno = null; throw e; });
  }
  return pripraveno;
}
