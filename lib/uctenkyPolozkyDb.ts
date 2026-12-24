// Položky účtenek v databázi: uložení, naskladnění a historie nákupů.
//
// Jak je zaručené, že se nic nenaskladní dvakrát:
//  - řádek účtenky si pamatuje, kolik se z něj naskladnilo a kam (`stocked_qty`,
//    `stocked_item_id`). Sklad se mění jen o ROZDÍL proti tomu, takže úprava
//    6 → 8 ks přičte dvě a uložení beze změny nepřičte nic;
//  - před každou změnou skladu se nový stav řádku zabere podmíněným UPDATE
//    („… AND stocked_qty je pořád tolik, kolik jsem četl"). Ze dvou souběžných
//    požadavků (dvojklik, opakování po výpadku sítě) ho získá jen jeden;
//  - řádky i účtenka mají klíč z prohlížeče s unikátním indexem.
// Kdyby proces spadl mezi zabráním a změnou skladu, zboží ve skladu chybí, nikdy
// nepřebývá — a v historii skladu chybí i řádek, takže se to dá dohledat.

import { neon } from '@neondatabase/serverless';
import { cenaZDb } from './cena';
import { nactiBaleniKategorii, baleniRadku } from './baleniKategorii';
import { pohybSkladu, zapisNakupniCenu, zaokrouhleniSkladu } from './naskladneni';
import { ensureProductionTasks } from './production';
import { dayPlus, pragueDaySafe, pragueToday } from './pragueTime';
import {
  HISTORIE_NAKUPU_DNI, jednotkovaCena, mnozstviDoSkladu,
  type Nakup, type PolozkaSkladuNakup, type PolozkaUctenky,
} from './uctenkyPolozky';

const sql = neon(process.env.DATABASE_URL!);

const cislo = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// ---------------------------------------------------------------------------
// Čtení
// ---------------------------------------------------------------------------

/** Řádky účtenek podle id účtenky. Před migrací (tabulka není) prázdná mapa. */
export async function polozkyUctenek(teamId: number, receiptIds: readonly number[]): Promise<Map<number, PolozkaUctenky[]>> {
  const m = new Map<number, PolozkaUctenky[]>();
  if (receiptIds.length === 0) return m;
  try {
    const rows = await sql`
      SELECT id, receipt_id, client_key, name, qty, unit, price, item_id, stocked_qty
      FROM receipt_items WHERE team_id = ${teamId} AND receipt_id = ANY(${[...receiptIds]})
      ORDER BY receipt_id, position, id` as any[];
    for (const r of rows) {
      const id = Number(r.receipt_id);
      const radek: PolozkaUctenky = {
        id: Number(r.id), key: String(r.client_key), name: String(r.name), qty: cislo(r.qty) ?? 0, unit: String(r.unit ?? 'ks'),
        price: cenaZDb(r.price), itemId: cislo(r.item_id), stockedQty: cislo(r.stocked_qty),
      };
      const l = m.get(id); if (l) l.push(radek); else m.set(id, [radek]);
    }
  } catch { /* před migrací */ }
  return m;
}

/** Položky skladu s balením zděděným z kategorie. `ids` = jen vybrané (i archivované); jinak vše, co se dá koupit. */
export async function skladProUctenky(teamId: number, ids?: readonly number[]): Promise<PolozkaSkladuNakup[]> {
  const [rows, baleni] = await Promise.all([
    ids
      ? sql`SELECT id, name, category, category_id, unit, package_size, content_unit, unit_cost
            FROM inventory_items WHERE team_id = ${teamId} AND id = ANY(${[...ids]})`
      // Vlastní výroba se nekupuje a neschválený návrh ve skladu ještě není.
      : sql`SELECT id, name, category, category_id, unit, package_size, content_unit, unit_cost
            FROM inventory_items
            WHERE team_id = ${teamId} AND archived IS NOT TRUE AND approved IS DISTINCT FROM FALSE AND made_in_house IS NOT TRUE
            ORDER BY name`,
    nactiBaleniKategorii(teamId),
  ]);
  return (rows as any[]).map(r => ({
    id: Number(r.id), name: String(r.name), unit: String(r.unit ?? '').trim() || 'ks',
    ...baleniRadku(r, baleni), unitCost: cenaZDb(r.unit_cost),
  }));
}

/** Čí ceny smí divák vidět: všech účtenek (`uctenky`), jen vlastních, a ceny příjmů objednávek (`objednavky`). */
export interface PravoNaCeny { meId: number; uctenky: boolean; objednavky: boolean }

/** Nákupy podniku za poslední rok z účtenek i přijatých objednávek; cena, na kterou divák nemá právo, je null. */
export async function nakupyPodniku(teamId: number, pravo: PravoNaCeny, dnes = pragueToday()): Promise<Nakup[]> {
  const od = dayPlus(dnes, -HISTORIE_NAKUPU_DNI);
  const nakupy: Nakup[] = [];
  try {
    const rows = await sql`
      SELECT i.name, i.item_id, i.qty, i.unit, i.price, i.position, r.id AS receipt_id, r.user_id, r.supplier, r.purchase_date, r.created_at
      FROM receipt_items i JOIN receipts r ON r.id = i.receipt_id AND r.team_id = i.team_id
      WHERE i.team_id = ${teamId}
        AND COALESCE(r.purchase_date, to_char((r.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD')) >= ${od}
      ORDER BY r.id DESC, i.position LIMIT 5000` as any[];
    for (const r of rows) {
      const smi = pravo.uctenky || Number(r.user_id) === pravo.meId;
      nakupy.push({
        name: String(r.name), itemId: cislo(r.item_id), qty: cislo(r.qty) ?? 0, unit: String(r.unit ?? 'ks'),
        price: smi ? cenaZDb(r.price) : null, date: r.purchase_date ? String(r.purchase_date) : pragueDaySafe(r.created_at),
        supplier: r.supplier ?? null, receiptId: Number(r.receipt_id), poradi: Date.parse(String(r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at)) || 0,
      });
    }
  } catch { /* před migrací */ }
  try {
    const objednavky = await sql`
      SELECT supplier, items, received_at FROM orders
      WHERE team_id = ${teamId} AND status = 'received' AND received_at >= NOW() - (${HISTORIE_NAKUPU_DNI}::int * INTERVAL '1 day')
      ORDER BY received_at DESC LIMIT 500` as any[];
    for (const o of objednavky) {
      for (const it of Array.isArray(o.items) ? o.items : []) {
        const qty = cislo(it?.received) ?? cislo(it?.qty) ?? 0;
        if (!it || typeof it.name !== 'string' || !(qty > 0)) continue;
        const zaBaleni = cislo(it.unitCost);
        nakupy.push({
          name: it.name, itemId: cislo(it.itemId), qty, unit: String(it.unit ?? 'ks'),
          price: pravo.objednavky && zaBaleni != null ? zaBaleni * qty : null, date: pragueDaySafe(o.received_at),
          supplier: o.supplier ?? null, receiptId: null, poradi: Date.parse(String(o.received_at instanceof Date ? o.received_at.toISOString() : o.received_at)) || 0,
        });
      }
    }
  } catch { /* před migrací */ }
  return nakupy;
}

/** Jména dodavatelů a obchodů: z účtenek, objednávek a z adresáře (jen jména, žádné kontakty). */
export async function dodavateleNakupu(teamId: number, dnes = pragueToday()): Promise<{ nakupy: { supplier: string | null; date: string }[]; adresar: string[] }> {
  const od = dayPlus(dnes, -HISTORIE_NAKUPU_DNI);
  const nakupy: { supplier: string | null; date: string }[] = [];
  const adresar: string[] = [];
  try {
    for (const r of await sql`
      SELECT supplier, purchase_date, created_at FROM receipts
      WHERE team_id = ${teamId} AND supplier IS NOT NULL ORDER BY id DESC LIMIT 1000` as any[]) {
      const date = r.purchase_date ? String(r.purchase_date) : pragueDaySafe(r.created_at);
      if (date >= od) nakupy.push({ supplier: r.supplier, date });
    }
  } catch { /* před migrací */ }
  try {
    for (const r of await sql`SELECT name FROM suppliers WHERE team_id = ${teamId} ORDER BY name LIMIT 300` as any[]) adresar.push(String(r.name ?? ''));
  } catch { /* před migrací */ }
  return { nakupy, adresar };
}

// ---------------------------------------------------------------------------
// Uložení řádků a srovnání skladu
// ---------------------------------------------------------------------------

export interface KontextUctenky {
  teamId: number; meId: number;
  receiptId: number;
  /** „Makro" do poznámky v historii skladu. */
  dodavatel: string | null;
  /** Den nákupu — starší účtenka nesmí přepsat novější nákupní cenu. */
  den: string;
  /** Smí měnit sklad (sklad.zapsat_stav) a nákupní ceny (sklad.ceny_upravit). */
  smiSklad: boolean; smiCeny: boolean;
}

export interface VysledekSkladu {
  /** Kolik řádků se naskladnilo (nebo jim přibylo) a kolik se jich odebralo (nebo ubralo). */
  naskladneno: number; odebrano: number;
  /** Názvy položek, kde se sklad nezměnil podle očekávání (položka zmizela, stav by šel pod nulu). */
  neuplne: string[];
}

export type VysledekPolozek = { ok: true; sklad: VysledekSkladu } | { ok: false; status: 400 | 403; chyba: string };

const popisUctenky = (k: KontextUctenky) => `#${k.receiptId}${k.dodavatel ? ` (${k.dodavatel})` : ''}`;

interface RadekDb { id: number; key: string; name: string; qty: number; unit: string; price: number | null; itemId: number | null; stocked: number; stockedItem: number | null }

async function nactiRadky(teamId: number, receiptId: number): Promise<RadekDb[]> {
  const rows = await sql`
    SELECT id, client_key, name, qty, unit, price, item_id, stocked_qty, stocked_item_id
    FROM receipt_items WHERE team_id = ${teamId} AND receipt_id = ${receiptId} ORDER BY position, id` as any[];
  return rows.map(r => ({
    id: Number(r.id), key: String(r.client_key), name: String(r.name), qty: cislo(r.qty) ?? 0, unit: String(r.unit),
    price: cenaZDb(r.price), itemId: cislo(r.item_id), stocked: cislo(r.stocked_qty) ?? 0, stockedItem: cislo(r.stocked_item_id),
  }));
}

/** Změní se tím, co řádek naskladňuje? Přejmenování a cena ne. */
const jinyProSklad = (a: RadekDb, b: PolozkaUctenky) => a.qty !== b.qty || a.unit !== b.unit || a.itemId !== b.itemId;

interface Plan {
  stare: RadekDb[];
  sklad: Map<number, PolozkaSkladuNakup>;
  /** Kolik má z řádku být ve skladu; stejně jako dosud, dokud se na řádku nic podstatného nezměnilo. null = nejde převést. */
  cil: (p: PolozkaUctenky, s: RadekDb | undefined) => number | null;
}

/** Ověří všechno, na čem může uložení položek ztroskotat, dřív než se cokoli zapíše. */
async function naplanuj(k: KontextUctenky, polozky: readonly PolozkaUctenky[], doSkladu: boolean): Promise<Plan | { status: 400 | 403; chyba: string }> {
  const stare = k.receiptId ? await nactiRadky(k.teamId, k.receiptId) : [];
  const podleKlice = new Map(stare.map(r => [r.key, r]));
  const klice = new Set(polozky.map(p => p.key));
  const ids = [...new Set(polozky.map(p => p.itemId).filter((x): x is number => x != null))];
  const sklad = new Map((ids.length ? await skladProUctenky(k.teamId, ids) : []).map(s => [s.id, s]));
  const zaokrouhli = await zaokrouhleniSkladu();
  const cil: Plan['cil'] = (p, s) => {
    if (!doSkladu || p.itemId == null) return 0;
    // Už naskladněný a nezměněný řádek se nepřepočítává: změna velikosti balení ve skladu by jinak
    // při opravě překlepu v názvu potichu přidala nebo ubrala zboží.
    if (s && s.stocked > 0 && s.stockedItem === p.itemId && !jinyProSklad(s, p)) return s.stocked;
    const i = sklad.get(p.itemId);
    if (!i) return 0;
    const q = mnozstviDoSkladu(p.qty, p.unit, i);
    return q == null ? null : zaokrouhli(q);
  };
  let meniSklad = stare.some(s => !klice.has(s.key) && s.stocked > 0);
  for (const p of polozky) {
    const s = podleKlice.get(p.key);
    if (p.itemId != null && !sklad.has(p.itemId) && s?.itemId !== p.itemId) {
      return { status: 400, chyba: `Položka „${p.name}“ už ve skladu není. Vyber ji znovu, nebo ji nech bez skladu.` };
    }
    const c = cil(p, s);
    if (c == null) {
      const i = sklad.get(p.itemId!)!;
      return { status: 400, chyba: `„${p.name}“ se ve skladu vede v jednotce ${i.unit}. Množství v jednotce ${p.unit} na ni nejde převést.` };
    }
    if (c !== (s?.stocked ?? 0) || (s && s.stocked > 0 && s.stockedItem !== p.itemId)) meniSklad = true;
  }
  if (meniSklad && !k.smiSklad) return { status: 403, chyba: 'Tahle změna by změnila i stav skladu a na ten nemáš oprávnění.' };
  return { stare, sklad, cil };
}

/** Kontrola před založením nové účtenky, ať po odmítnutí nezůstane účtenka bez položek. */
export async function overPolozky(k: KontextUctenky, polozky: readonly PolozkaUctenky[], doSkladu: boolean): Promise<{ status: 400 | 403; chyba: string } | null> {
  const p = await naplanuj(k, polozky, doSkladu);
  return 'chyba' in p ? p : null;
}

/**
 * Převezme řádky z formuláře a srovná podle nich sklad. `doSkladu` = přepínač
 * „Přidat do skladu"; vypnutý vrátí, co účtenka naskladnila.
 */
export async function ulozPolozky(k: KontextUctenky, polozky: readonly PolozkaUctenky[], doSkladu: boolean): Promise<VysledekPolozek> {
  const plan = await naplanuj(k, polozky, doSkladu);
  if ('chyba' in plan) return { ok: false, ...plan };
  const { stare, sklad, cil } = plan;
  const podleKlice = new Map(stare.map(r => [r.key, r]));
  const novyKlic = new Set(polozky.map(p => p.key));

  const vysledek: VysledekSkladu = { naskladneno: 0, odebrano: 0, neuplne: [] };
  const popis = popisUctenky(k);

  for (const s of stare) {
    if (novyKlic.has(s.key)) continue;
    if (s.stocked > 0) await presun(k, s, null, 0, `Oprava účtenky ${popis}`, vysledek);
    await sql`DELETE FROM receipt_items WHERE id = ${s.id} AND team_id = ${k.teamId}`;
  }
  for (let i = 0; i < polozky.length; i++) {
    const p = polozky[i];
    await sql`
      INSERT INTO receipt_items (team_id, receipt_id, client_key, position, name, qty, unit, price, item_id)
      VALUES (${k.teamId}, ${k.receiptId}, ${p.key}, ${i}, ${p.name}, ${p.qty}, ${p.unit}, ${p.price}, ${p.itemId})
      ON CONFLICT (receipt_id, client_key) DO UPDATE
      SET position = EXCLUDED.position, name = EXCLUDED.name, qty = EXCLUDED.qty, unit = EXCLUDED.unit, price = EXCLUDED.price, item_id = EXCLUDED.item_id`;
  }

  // Co je naskladněné, se čte znovu: souběžný stejný požadavek mohl být rychlejší.
  const ted = new Map((await nactiRadky(k.teamId, k.receiptId)).map(r => [r.key, r]));
  for (const p of polozky) {
    const r = ted.get(p.key);
    if (!r) continue;
    const pred = podleKlice.get(p.key);
    const ma = cil(p, pred) ?? 0;
    const zmenaSkladu = ma !== r.stocked || (r.stocked > 0 && r.stockedItem !== p.itemId);
    if (zmenaSkladu) {
      const poznamka = !pred || pred.stocked === 0 ? `Příjem z účtenky ${popis}` : `Oprava účtenky ${popis}`;
      await presun(k, r, ma > 0 ? p.itemId : null, ma, poznamka, vysledek);
    }
    const i = p.itemId != null ? sklad.get(p.itemId) : undefined;
    if (doSkladu && i && k.smiSklad && k.smiCeny && ma > 0 && (zmenaSkladu || pred?.price !== p.price)) {
      const c = jednotkovaCena(p, i);
      if (c && await jePosledniNakup(k, i.id)) await zapisNakupniCenu(k.teamId, i.id, c.cena);
    }
  }
  if (vysledek.naskladneno > 0) { try { await ensureProductionTasks(k.teamId, k.meId); } catch { /* před migrací */ } }
  return { ok: true, sklad: vysledek };
}

/** Žádná novější účtenka tuhle věc nekoupila — jinak by zpětně dopsaná účtenka vrátila starou cenu. */
async function jePosledniNakup(k: KontextUctenky, itemId: number): Promise<boolean> {
  const [novejsi] = await sql`
    SELECT 1 AS je FROM receipt_items i JOIN receipts r ON r.id = i.receipt_id AND r.team_id = i.team_id
    WHERE i.team_id = ${k.teamId} AND i.item_id = ${itemId} AND i.price IS NOT NULL AND r.id <> ${k.receiptId}
      AND COALESCE(r.purchase_date, to_char((r.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD')) > ${k.den}
    LIMIT 1`;
  return !novejsi;
}

/** Dostane sklad ze stavu „řádek naskladnil r.stocked do r.stockedItem" do „naskladnil `ma` do `kam`". */
async function presun(k: KontextUctenky, r: RadekDb, kam: number | null, ma: number, poznamka: string, v: VysledekSkladu): Promise<void> {
  const [zabrano] = await sql`
    UPDATE receipt_items SET stocked_qty = ${ma > 0 ? ma : null}, stocked_item_id = ${ma > 0 ? kam : null}
    WHERE id = ${r.id} AND team_id = ${k.teamId}
      AND COALESCE(stocked_qty, 0) = ${r.stocked} AND stocked_item_id IS NOT DISTINCT FROM ${r.stockedItem}::int
    RETURNING id`;
  if (!zabrano) return; // srovnal to souběžný požadavek
  const zmeny: { itemId: number; zmena: number }[] = r.stocked > 0 && r.stockedItem === kam
    ? [{ itemId: kam!, zmena: ma - r.stocked }]
    : [...(r.stocked > 0 && r.stockedItem != null ? [{ itemId: r.stockedItem, zmena: -r.stocked }] : []), ...(ma > 0 && kam != null ? [{ itemId: kam, zmena: ma }] : [])];
  for (const z of zmeny) {
    const zmena = Math.round(z.zmena * 1000) / 1000;
    if (zmena === 0) continue;
    let pohyb: Awaited<ReturnType<typeof pohybSkladu>> = null;
    try {
      pohyb = await pohybSkladu({ teamId: k.teamId, meId: k.meId, itemId: z.itemId, zmena, poznamka });
    } catch (e) { console.error('[uctenky] sklad se nepodařilo změnit', e); }
    if (!pohyb && zmena > 0) {
      // Nepřičetlo se nic: řádek nesmí tvrdit, že je naskladněný.
      await sql`UPDATE receipt_items SET stocked_qty = NULL, stocked_item_id = NULL WHERE id = ${r.id} AND team_id = ${k.teamId}`;
    }
    if (!pohyb || pohyb.zmena !== zmena) v.neuplne.push(r.name);
    if (pohyb) { if (zmena > 0) v.naskladneno++; else v.odebrano++; }
  }
}

/** Vrátí ze skladu všechno, co účtenka naskladnila (smazání účtenky). */
export async function vratZeSkladu(k: KontextUctenky): Promise<VysledekSkladu> {
  const v: VysledekSkladu = { naskladneno: 0, odebrano: 0, neuplne: [] };
  const popis = popisUctenky(k);
  for (const r of await nactiRadky(k.teamId, k.receiptId)) {
    if (r.stocked > 0) await presun(k, r, null, 0, `Smazaná účtenka ${popis}`, v);
  }
  return v;
}

/** Odeslané řádky účtenky do tvaru API (GET, POST i PATCH vrací totéž). */
export async function polozkyUctenky(teamId: number, receiptId: number): Promise<PolozkaUctenky[]> {
  return (await polozkyUctenek(teamId, [receiptId])).get(receiptId) ?? [];
}
