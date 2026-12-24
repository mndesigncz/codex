// Položky účtenek v databázi: uložení, naskladnění a historie nákupů.
//
// Jak je zaručené, že se nic nenaskladní dvakrát:
//  - řádek účtenky si pamatuje, kolik se z něj naskladnilo a kam (`stocked_qty`,
//    `stocked_item_id`). Sklad se mění jen o ROZDÍL proti tomu, takže úprava
//    6 → 8 ks přičte dvě a uložení beze změny nepřičte nic;
//  - před každou změnou skladu se nový stav řádku zabere podmíněným UPDATE
//    („… AND stocked_qty je pořád tolik, kolik jsem četl"). Ze dvou souběžných
//    požadavků (dvojklik, opakování po výpadku sítě) ho získá jen jeden;
//  - řádky i účtenka mají klíč z prohlížeče s unikátním indexem;
//  - celé uložení, úprava i smazání jedné účtenky běží pod jejím zámkem
//    (`zamkniUctenku`): Neon přes HTTP nemá transakci přes víc dotazů, takže
//    dvě úpravy téže účtenky by se jinak proplétaly řádek po řádku. Úprava
//    zastavená uprostřed + smazání nechávaly ve skladu zboží účtenky, která
//    už neexistovala (nález N39). Kdyby zámek vypršel dřív, než práce skončí,
//    uložení si na konci samo ověří, že účtenka pořád je, a jinak po sobě uklidí.
// Kdyby proces spadl mezi zabráním a změnou skladu, zboží ve skladu chybí, nikdy
// nepřebývá — a v historii skladu chybí i řádek, takže se to dá dohledat.

import { neon } from '@neondatabase/serverless';
import { cenaZDb } from './cena';
import { nactiBaleniKategorii, baleniRadku } from './baleniKategorii';
import { cenaKZapisu } from './cenaSloupce';
import { pohybSkladu, zaokrouhleniSkladu } from './naskladneni';
import { ensureProductionTasks } from './production';
import { dayPlus, pragueDaySafe, pragueToday } from './pragueTime';
import {
  HISTORIE_NAKUPU_DNI, jednotkovaCena, mnozstviDoSkladu, obsahJednotky,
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
      SELECT i.name, i.item_id, i.qty, i.unit, i.price, i.position, i.content_per_unit, r.id AS receipt_id, r.user_id, r.supplier, r.purchase_date, r.created_at
      FROM receipt_items i JOIN receipts r ON r.id = i.receipt_id AND r.team_id = i.team_id
      WHERE i.team_id = ${teamId}
        AND COALESCE(r.purchase_date, to_char((r.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD')) >= ${od}
      ORDER BY r.id DESC, i.position LIMIT 5000` as any[];
    for (const r of rows) {
      const smi = pravo.uctenky || Number(r.user_id) === pravo.meId;
      nakupy.push({
        name: String(r.name), itemId: cislo(r.item_id), qty: cislo(r.qty) ?? 0, unit: String(r.unit ?? 'ks'), obsah: cislo(r.content_per_unit),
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

export type VysledekPolozek = { ok: true; sklad: VysledekSkladu } | { ok: false; status: 400 | 403 | 409; chyba: string };

// ---------------------------------------------------------------------------
// Zámek účtenky
// ---------------------------------------------------------------------------

/** Jak dlouho zámek drží, když ho proces nestihne vrátit (pád funkce uprostřed). */
const ZAMEK_DRZI_S = 45;
/** Jak dlouho se na cizí zámek čeká, než se to vzdá s 409. */
const ZAMEK_CEKA_MS = 6000;
const ZAMEK_KROK_MS = 120;

export const UCTENKA_ZAMCENA = 'Účtenku právě ukládá někdo jiný. Zkus to za chvíli znovu.';

/** `token` = zámek je můj; 'neni' = účtenka neexistuje; null = drží ho někdo jiný déle, než se čeká. */
export type ZamekUctenky = { token: string } | 'neni' | null;

/**
 * Zabere účtenku pro jednu úpravu. Vrací token k odemčení. Když sloupce zámku
 * chybí a nejdou založit, pracuje se bez něj jako dřív (prázdný token).
 */
export async function zamkniUctenku(teamId: number, receiptId: number, cekatMs = ZAMEK_CEKA_MS): Promise<ZamekUctenky> {
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const konec = Date.now() + cekatMs;
  for (;;) {
    let mam: any[];
    try {
      mam = await sql`
        UPDATE receipts SET lock_token = ${token}, lock_until = NOW() + (${ZAMEK_DRZI_S}::int * INTERVAL '1 second')
        WHERE id = ${receiptId} AND team_id = ${teamId} AND (lock_token IS NULL OR lock_until IS NULL OR lock_until < NOW())
        RETURNING id` as any[];
    } catch (e) {
      console.error('[uctenky] zámek účtenky není k dispozici', e);
      return { token: '' };
    }
    if (mam.length) return { token };
    const [je] = await sql`SELECT 1 AS je FROM receipts WHERE id = ${receiptId} AND team_id = ${teamId}` as any[];
    if (!je) return 'neni';
    if (Date.now() >= konec) return null;
    await new Promise(r => setTimeout(r, ZAMEK_KROK_MS));
  }
}

export async function odemkniUctenku(teamId: number, receiptId: number, token: string): Promise<void> {
  if (!token) return;
  try {
    await sql`UPDATE receipts SET lock_token = NULL, lock_until = NULL WHERE id = ${receiptId} AND team_id = ${teamId} AND lock_token = ${token}`;
  } catch { /* vyprší sám */ }
}

const popisUctenky = (k: KontextUctenky) => `#${k.receiptId}${k.dodavatel ? ` (${k.dodavatel})` : ''}`;

interface RadekDb {
  id: number; key: string; name: string; qty: number; unit: string; price: number | null; itemId: number | null; stocked: number; stockedItem: number | null;
  /** Nákupní cena, kterou řádek zapsal do skladu, které položce a jaká tam byla před ním. */
  costSet: number | null; costPrev: number | null; costItem: number | null;
}

async function nactiRadky(teamId: number, receiptId: number): Promise<RadekDb[]> {
  const rows = await sql`
    SELECT id, client_key, name, qty, unit, price, item_id, stocked_qty, stocked_item_id, cost_set, cost_prev, cost_item_id
    FROM receipt_items WHERE team_id = ${teamId} AND receipt_id = ${receiptId} ORDER BY position, id` as any[];
  return rows.map(r => ({
    id: Number(r.id), key: String(r.client_key), name: String(r.name), qty: cislo(r.qty) ?? 0, unit: String(r.unit),
    price: cenaZDb(r.price), itemId: cislo(r.item_id), stocked: cislo(r.stocked_qty) ?? 0, stockedItem: cislo(r.stocked_item_id),
    costSet: cenaZDb(r.cost_set), costPrev: cenaZDb(r.cost_prev), costItem: cislo(r.cost_item_id),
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
    await vratCenu(k, s);
    await sql`DELETE FROM receipt_items WHERE id = ${s.id} AND team_id = ${k.teamId}`;
  }
  for (let i = 0; i < polozky.length; i++) {
    const p = polozky[i];
    // Kolik obsahu je dnes v jedné jednotce řádku; u už uloženého řádku se mění jen s jednotkou nebo položkou.
    const obsah = p.itemId != null ? obsahJednotky(p.unit, sklad.get(p.itemId)) : null;
    await sql`
      INSERT INTO receipt_items (team_id, receipt_id, client_key, position, name, qty, unit, price, item_id, content_per_unit)
      VALUES (${k.teamId}, ${k.receiptId}, ${p.key}, ${i}, ${p.name}, ${p.qty}, ${p.unit}, ${p.price}, ${p.itemId}, ${obsah})
      ON CONFLICT (receipt_id, client_key) DO UPDATE
      SET position = EXCLUDED.position, name = EXCLUDED.name, qty = EXCLUDED.qty, price = EXCLUDED.price,
          content_per_unit = CASE WHEN receipt_items.unit IS DISTINCT FROM EXCLUDED.unit OR receipt_items.item_id IS DISTINCT FROM EXCLUDED.item_id
                                    OR receipt_items.content_per_unit IS NULL THEN EXCLUDED.content_per_unit ELSE receipt_items.content_per_unit END,
          unit = EXCLUDED.unit, item_id = EXCLUDED.item_id`;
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
    const c = doSkladu && i && ma > 0 ? jednotkovaCena(p, i) : null;
    // Řádek už ve skladu není, vede jinam nebo přišel o cenu: nákupní cena, kterou zapsal, se vrací.
    let zapsal = r;
    if (r.costSet != null && (!c || r.costItem !== i!.id)) { await vratCenu(k, r); zapsal = { ...r, costSet: null, costPrev: null, costItem: null }; }
    if (c && i && k.smiSklad && k.smiCeny && (zmenaSkladu || pred?.price !== p.price) && await jePosledniNakup(k, i.id)) {
      await zapisCenuRadku(k, zapsal, i.id, c.cena);
    }
  }
  // Pojistka pro případ, že zámek vypršel a účtenku mezitím někdo smazal: nic po ní nesmí zůstat
  // ve skladu ani v tabulce řádků.
  const [zije] = await sql`SELECT 1 AS je FROM receipts WHERE id = ${k.receiptId} AND team_id = ${k.teamId}` as any[];
  if (!zije) {
    await vratZeSkladu(k);
    await sql`DELETE FROM receipt_items WHERE receipt_id = ${k.receiptId} AND team_id = ${k.teamId}`;
    return { ok: false, status: 409, chyba: 'Účtenku mezitím někdo smazal. Změny se neuložily a sklad zůstal, jak byl.' };
  }
  if (vysledek.naskladneno > 0) { try { await ensureProductionTasks(k.teamId, k.meId); } catch { /* před migrací */ } }
  return { ok: true, sklad: vysledek };
}

// ---------------------------------------------------------------------------
// Nákupní cena ve skladu
// ---------------------------------------------------------------------------

async function cenaVeSkladu(teamId: number, itemId: number): Promise<{ je: boolean; cena: number | null }> {
  const [row] = await sql`SELECT unit_cost FROM inventory_items WHERE id = ${itemId} AND team_id = ${teamId}` as any[];
  return { je: !!row, cena: cenaZDb(row?.unit_cost) };
}

/**
 * Zapíše nákupní cenu z řádku do skladu a k řádku si poznamená, co zapsal a co tam bylo před ním.
 * Stejná definice jako pole položky a hromadná úprava: cena balení, bez balení cena jednotky.
 */
async function zapisCenuRadku(k: KontextUctenky, r: RadekDb, itemId: number, cena: number): Promise<void> {
  try {
    const ted = await cenaVeSkladu(k.teamId, itemId);
    if (!ted.je) return;
    const nova = await cenaKZapisu('inventory_items.unit_cost', cena);
    // Druhý zápis téhož řádku (oprava ceny) si pamatuje původní „před"; když cenu mezitím změnil
    // někdo jiný, je „před" to, co tam je teď.
    const pred = r.costSet != null && r.costItem === itemId && ted.cena === r.costSet ? r.costPrev : ted.cena;
    await sql`UPDATE inventory_items SET unit_cost = ${nova} WHERE id = ${itemId} AND team_id = ${k.teamId}`;
    await sql`UPDATE receipt_items SET cost_set = ${nova}, cost_prev = ${pred}, cost_item_id = ${itemId} WHERE id = ${r.id} AND team_id = ${k.teamId}`;
  } catch (e) { console.error('[uctenky] nákupní cenu se nepodařilo zapsat', e); }
}

/**
 * Řádek přestal platit (smazaná účtenka, vypnutý sklad, jiná položka): když je ve skladu pořád
 * cena, kterou zapsal, vrátí se cena z nejnovějšího zbylého nákupu, a když žádný není, ta, která
 * tam byla před ním. Cenu, kterou mezitím změnil někdo jiný (ručně, novější nákup), nechá být.
 */
async function vratCenu(k: KontextUctenky, r: RadekDb): Promise<void> {
  if (r.costSet == null || r.costItem == null) return;
  try {
    // Kdo si jako „před" pamatuje cenu tohohle řádku, dostane tu, která byla před ním.
    await sql`
      UPDATE receipt_items SET cost_prev = ${r.costPrev}
      WHERE team_id = ${k.teamId} AND cost_item_id = ${r.costItem} AND id <> ${r.id} AND cost_set IS NOT NULL
        AND cost_prev IS NOT DISTINCT FROM ${r.costSet}::numeric`;
    const ted = await cenaVeSkladu(k.teamId, r.costItem);
    if (ted.je && ted.cena === r.costSet) {
      const [zbyly] = await sql`
        SELECT i.cost_set FROM receipt_items i JOIN receipts u ON u.id = i.receipt_id AND u.team_id = i.team_id
        WHERE i.team_id = ${k.teamId} AND i.cost_item_id = ${r.costItem} AND i.id <> ${r.id}
          AND i.cost_set IS NOT NULL AND COALESCE(i.stocked_qty, 0) > 0
        ORDER BY COALESCE(u.purchase_date, to_char((u.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD')) DESC, u.id DESC, i.position DESC
        LIMIT 1` as any[];
      const zpet = zbyly ? cenaZDb(zbyly.cost_set) : r.costPrev;
      await sql`UPDATE inventory_items SET unit_cost = ${zpet} WHERE id = ${r.costItem} AND team_id = ${k.teamId}`;
    }
    await sql`UPDATE receipt_items SET cost_set = NULL, cost_prev = NULL, cost_item_id = NULL WHERE id = ${r.id} AND team_id = ${k.teamId}`;
  } catch (e) { console.error('[uctenky] nákupní cenu se nepodařilo vrátit', e); }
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
    await vratCenu(k, r);
  }
  return v;
}

/** Odeslané řádky účtenky do tvaru API (GET, POST i PATCH vrací totéž). */
export async function polozkyUctenky(teamId: number, receiptId: number): Promise<PolozkaUctenky[]> {
  return (await polozkyUctenek(teamId, [receiptId])).get(receiptId) ?? [];
}
