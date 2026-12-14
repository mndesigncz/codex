// Prodeje → odpis skladu. Bere položky účtenek ze zrcadla (pos_bill_items),
// ne z pokladny — pokladna se volá jen v synchronizaci (lib/posMirror.ts).
// Oddělené od route, aby stejný odpis pustil i večerní souhrn a cron.

import { neon } from '@neondatabase/serverless';
import { getConnection } from './storyous';
import { zdrojTrzeb } from './zdrojTrzeb';
import { audit } from './audit';
import { ensureProductionTasks } from './production';
import { pragueToday, dayPlus } from './pragueTime';
import { vedeniPodniku } from './tenant';
import { odepsatProdej } from './packaging';
import { sloupecJeDesetinny } from './cenaSloupce';
import { nactiBaleniKategorii, baleniRadku } from './baleniKategorii';

const sql = neon(process.env.DATABASE_URL!);

/** Kolik dní zpět se odepisují neprocesované účtenky — starší se nechají být,
 *  ať zapnutí receptury dnes neodepíše sklad za půl roku zpětně. */
const WRITE_OFF_WINDOW_DAYS = 7;

export async function runPosSync(teamId: number, userId: number | null, force = false) {
  // Zdroj tržeb: Terminál píše pos_bills sám (bez připojení ke Storyous), partner potřebuje připojení.
  const zdroj = await zdrojTrzeb(teamId);
  if (zdroj === 'none') return { connected: false as const };
  if (zdroj === 'partner' && !(await getConnection(teamId))) return { connected: false as const };

  // Večerní souhrn synchronizuje bez přihlášeného člověka. Historie skladu si
  // radši vezme vedoucího týmu, ať u pohybu někdo stojí.
  let actor = userId;
  if (actor == null) {
    try {
      // Kolo 62: vedení podle členství — provozovatel přepnutý do jiného
      // podniku by jinak chyběl a u pohybu nestál nikdo. Nejnižší id = nejstarší.
      const vedeni = await vedeniPodniku(teamId);
      if (vedeni.length) actor = Math.min(...vedeni);
    } catch { /* zůstane null */ }
  }

  let drziZamek = false;
  // Zámek + škrticí klapka v jednom atomickém kroku: běží jen ten, kdo posune
  // last_sync_at. Dva odpisy vedle sebe by tytéž účtenky odepsaly dvakrát.
  try {
    const claimed = zdroj === 'terminal'
      // Terminál nemá řádek v pos_connections; zámek drží teams.terminal_sync_at jako ZAPŮJČENÝ po dobu běhu (2 min,
      // na konci se uvolní do 5s škrticí klapky). Odpis NENÍ idempotentní (absolutní stav skladu, přičítání do pos_sales),
      // takže dva souběžné běhy nesmějí nikdy vzít tytéž účtenky.
      ? await sql`
          UPDATE teams SET terminal_sync_at = NOW()
          WHERE id = ${teamId}
            AND (terminal_sync_at IS NULL OR terminal_sync_at < NOW() - INTERVAL '120 seconds')
          RETURNING id`
      : force
      ? await sql`
          UPDATE pos_connections SET last_sync_at = NOW()
          WHERE team_id = ${teamId}
            AND (last_sync_at IS NULL OR last_sync_at < NOW() - INTERVAL '15 seconds')
          RETURNING team_id`
      : await sql`
          UPDATE pos_connections SET last_sync_at = NOW()
          WHERE team_id = ${teamId}
            AND (last_sync_at IS NULL OR last_sync_at < NOW() - INTERVAL '3 minutes')
          RETURNING team_id`;
    if (!claimed.length) return { connected: true as const, throttled: true as const };
    drziZamek = zdroj === 'terminal';
  } catch { /* sloupec chybí — jede se dál */ }

  try {
    return await odepisProdeje(teamId, actor, zdroj);
  } finally {
    // Zapůjčený zámek Terminálu se uvolní hned po běhu, ale tak, aby další běh přišel nejdřív za 5 s (škrticí klapka).
    if (drziZamek) {
      try { await sql`UPDATE teams SET terminal_sync_at = NOW() - INTERVAL '115 seconds' WHERE id = ${teamId}`; } catch { /* zámek vyprší sám */ }
    }
  }
}

/** Vlastní odpis (běží jen s držením zámku). */
async function odepisProdeje(teamId: number, actor: number | null, zdroj: 'terminal' | 'partner') {
  let mappings: any[] = [];
  try {
    mappings = await sql`SELECT product_id, item_id, amount_per_sale FROM pos_product_map WHERE team_id = ${teamId}`;
  } catch { return { connected: true as const, error: 'Mapování není dostupné — spusť /api/init.' }; }
  const mapByProduct = new Map<string, { item_id: number; amount_per_sale: number }[]>();
  for (const m of mappings) {
    const key = String(m.product_id);
    (mapByProduct.get(key) ?? mapByProduct.set(key, []).get(key)!).push(m);
  }

  // Účtenky ze zrcadla, které mají stažené položky a ještě se neodepsaly.
  const since = dayPlus(pragueToday(), -WRITE_OFF_WINDOW_DAYS);
  let bills: any[] = [];
  try {
    bills = await sql`
      SELECT b.bill_id, b.day FROM pos_bills b
      WHERE b.team_id = ${teamId} AND b.items_synced = TRUE AND b.refunded = FALSE AND b.deleted = FALSE
        AND b.day >= ${since}
        AND NOT EXISTS (SELECT 1 FROM pos_processed_bills p WHERE p.team_id = ${teamId} AND p.bill_id = b.bill_id)
      ORDER BY b.day ASC LIMIT 400`;
  } catch { return { connected: true as const, error: 'Zrcadlo účtenek chybí — spusť /api/init.' }; }
  if (!bills.length) return { connected: true as const, processed: 0, deducted: [], unmapped: [] };

  const ids = bills.map(b => String(b.bill_id));
  const dayOf = new Map(bills.map(b => [String(b.bill_id), String(b.day)]));
  const items = await sql`
    SELECT bill_id, product_id, name, amount FROM pos_bill_items
    WHERE team_id = ${teamId} AND bill_id = ANY(${ids})`;

  const totals = new Map<number, number>();
  const unmapped = new Map<string, { name: string; count: number }>();
  // Co se prodalo, po produktu A po obchodním dni účtenky — účtenka po půlnoci
  // patří k předchozímu večeru, jinak by poslední den měsíce utekl do dalšího.
  const sales = new Map<string, { day: string; productId: string; name: string; qty: number }>();

  for (const it of items as any[]) {
    // Záporné a nulové řádky jsou opravy — sklad z nich nikdy neroste.
    const sold = Number(it.amount);
    if (!(sold > 0)) continue;
    const productId = it.product_id ? String(it.product_id) : null;
    const day = dayOf.get(String(it.bill_id)) ?? pragueToday();
    if (productId) {
      const key = `${day}|${productId}`;
      const rec = sales.get(key) ?? { day, productId, name: String(it.name ?? ''), qty: 0 };
      rec.qty += sold;
      sales.set(key, rec);
    }
    const recipe = productId ? mapByProduct.get(productId) : null;
    if (recipe && recipe.length) {
      for (const ing of recipe) {
        const add = (Number(ing.amount_per_sale) || 1) * sold;
        totals.set(Number(ing.item_id), (totals.get(Number(ing.item_id)) ?? 0) + add);
      }
    } else if (productId) {
      const u2 = unmapped.get(productId) ?? { name: String(it.name ?? ''), count: 0 };
      u2.count += sold;
      unmapped.set(productId, u2);
    }
  }

  // Všechny změny skladu se spočítají dopředu a zapíšou v JEDNÉ transakci
  // spolu se značkou „zpracováno" — pád uprostřed nesmí nechat účtenku
  // označenou jako odepsanou, když se sklad nepohnul (ani naopak).
  const deducted: { name: string; amount: number }[] = [];
  const writes: any[] = [];
  // Suroviny načteme jedním dotazem místo jednoho na položku (N+1). Rušný den
  // odepisuje desítky surovin a tohle běží i z tick/cronu/digestu.
  // Sloupec quantity je v DDL INTEGER; bez migrace na NUMERIC by desetinný
  // odpis (0,25 kg citronu na prodej) odmítla databáze a shodila by celou transakci.
  const celeKusy = !(await sloupecJeDesetinny('inventory_items.quantity'));
  const itemIds = Array.from(totals.keys()).filter(id => Number.isFinite(id));
  const itemById = new Map<number, any>();
  const baleniKat = await nactiBaleniKategorii(teamId);
  if (itemIds.length) {
    try {
      const rows = await sql`
        SELECT id, name, quantity, open_amount, package_size, content_unit, category, category_id
        FROM inventory_items WHERE id = ANY(${itemIds}) AND team_id = ${teamId}`;
      for (const it of rows as any[]) itemById.set(Number(it.id), it);
    } catch { /* tabulka chybí — odpisy se přeskočí */ }
  }
  for (const [itemId, rawAmount] of Array.from(totals.entries())) {
    const amount = Math.round(rawAmount * 1000) / 1000;
    if (!(amount > 0)) continue;
    const it = itemById.get(itemId);
    if (!it) continue;
    // Velikost balení zděděná z kategorie platí jako vlastní — jinak by se prodej
    // 0,02 l odepsal jako 0,02 celé lahve.
    const pkg = baleniRadku(it, baleniKat).packageSize ?? 0;
    const oldQty = Number(it.quantity) || 0;
    const oldOpen = Number(it.open_amount) || 0;
    const next = odepsatProdej(oldQty, oldOpen, pkg, amount, celeKusy);
    if (next.qty === oldQty && next.open === oldOpen) continue;
    writes.push(sql`
      UPDATE inventory_items SET quantity = ${next.qty},
        open_amount = ${pkg > 0 ? next.open : it.open_amount}, updated_at = NOW()
      WHERE id = ${itemId} AND team_id = ${teamId}`);
    writes.push(sql`
      INSERT INTO inventory_log (item_id, user_id, old_quantity, new_quantity, old_open, new_open, note, created_at)
      VALUES (${itemId}, ${actor}, ${oldQty}, ${next.qty}, ${oldOpen}, ${pkg > 0 ? next.open : null}, ${zdroj === 'terminal' ? 'Prodej (Terminál)' : 'Prodej (Storyous)'}, NOW())`);
    deducted.push({ name: it.name, amount });
  }
  // Značky účtenek jedním příkazem (max. 400 účtenek na průchod), ať zápis
  // skladu i značky drží v jedné transakci bez ohledu na počet surovin.
  writes.push(sql`
    INSERT INTO pos_processed_bills (team_id, bill_id)
    SELECT ${teamId}, x FROM unnest(${ids}::text[]) AS x
    ON CONFLICT DO NOTHING`);

  // Prodeje po produktech a nenamapované položky jdou do TÉŽE transakce jako
  // značky účtenek. Dřív šly až po ní a s tichým catch: pád nebo výpadek po
  // označení účtenek nechal tržby v pos_sales natrvalo chybět (účtenky už se
  // nikdy nevrátí) a marže, „Bez receptury" i rady počítaly z podhodnocených
  // prodejů. Tabulky se ověří jednou předem — chybějící tabulka (před
  // /api/init) přeskočí jen svůj zápis, ne celý odpis.
  let maProdeje = false, maNenamapovane = false;
  try {
    const [t] = await sql`SELECT to_regclass('pos_sales') IS NOT NULL AS s, to_regclass('pos_unmapped') IS NOT NULL AS u`;
    maProdeje = !!t?.s; maNenamapovane = !!t?.u;
  } catch { /* bez ověření se přeskočí obojí; odpis skladu tím nestrádá */ }
  if (maProdeje) {
    for (const v of Array.from(sales.values())) {
      writes.push(sql`
        INSERT INTO pos_sales (team_id, date, product_id, product_name, qty)
        VALUES (${teamId}, ${v.day}, ${v.productId}, ${v.name}, ${v.qty})
        ON CONFLICT (team_id, date, product_id) DO UPDATE SET
          qty = pos_sales.qty + ${v.qty},
          product_name = COALESCE(EXCLUDED.product_name, pos_sales.product_name)`);
    }
  }
  if (maNenamapovane) {
    for (const [productId, v] of Array.from(unmapped.entries())) {
      writes.push(sql`
        INSERT INTO pos_unmapped (team_id, product_id, product_name, sold_count, last_seen)
        VALUES (${teamId}, ${productId}, ${v.name}, ${v.count}, NOW())
        ON CONFLICT (team_id, product_id) DO UPDATE SET
          sold_count = pos_unmapped.sold_count + ${v.count},
          product_name = ${v.name}, last_seen = NOW()`);
    }
  }

  let processed = 0;
  try {
    // Jedna transakce, žádné dávkování po 150: dřív šly značky účtenek až v
    // poslední dávce, takže výpadek uprostřed nechal sklad odepsaný a účtenky
    // neoznačené — další „Odepsat prodeje“ pak odepsalo totéž podruhé.
    await sql.transaction(writes);
    processed = ids.length;
  } catch (e) {
    // Příčina do logu: bez ní se „Zápis odpisů selhal" nedalo dohledat.
    console.error('posSync: zápis odpisů selhal', teamId, e);
    return { connected: true as const, error: 'Zápis odpisů selhal — zkus to znovu.' };
  }

  if (deducted.length) {
    audit(teamId, actor, 'pos.sync', 'pos', null,
      deducted.map(d => `${d.name} −${d.amount}`).join(', ').slice(0, 280));
    // Prodej odepsal i vlastní produkty (limonáda, ice tea…) — když teď
    // docházejí, směna dostane úkol je vyrobit, ne nákupní seznam.
    try { await ensureProductionTasks(teamId, actor); } catch { /* před migrací */ }
  }
  return {
    connected: true as const,
    processed,
    deducted,
    unmapped: Array.from(unmapped.entries()).map(([productId, v]) => ({ productId, ...v }))
      .sort((a, b) => b.count - a.count).slice(0, 15),
  };
}
