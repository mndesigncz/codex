// Terminál — úpravy menu navíc: příznaky položky, varianty (velikosti), skupiny příplatků.
// Volá je uložení menu (app/api/menu) a API Terminálu; vždy podle podniku (team_id).

import { variantyMeniCeny as variantyMeniCenePravidlo, cistaObrazek } from './terminalPravidla';
import { neon } from '@neondatabase/serverless';
import { cleanText, cleanPrice, MAX_NAME, type MenuItem } from './menu';
import { cenaZDb } from './cena';

const sql = neon(process.env.DATABASE_URL!);

export const MAX_VARIANT = 12;
export const MAX_GROUPS_PER_ITEM = 8;
export const MAX_MODIFIERS = 30;

/** Barva dlaždice je token z palety (např. „accent", „sage"), ne CSS: jen malá písmena, číslice a pomlčka. */
export const cistaBarva = (raw: unknown): string | null => {
  const t = String(raw ?? '').trim().toLowerCase();
  return /^[a-z0-9-]{1,24}$/.test(t) ? t : null;
};

export const cistaSazbaDph = (raw: unknown): number | null => {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : null;
};

export interface RozsireniPolozky {
  onTerminal?: unknown; onMenu?: unknown; color?: unknown; vatRate?: unknown;
  variants?: unknown; modifierGroupIds?: unknown; variantsAsTiles?: unknown;
  favorite?: unknown; imageUrl?: unknown;
}

/** Zda požadavek sahá do cen variant (pak je potřeba menu.ceny). */
export function maVarianty(it: unknown): boolean {
  return Array.isArray((it as RozsireniPolozky | null)?.variants);
}

/**
 * Mění odeslané varianty položky ceny nebo sadu variant oproti uloženým? Editor menu posílá `variants` vždy; beze změny
 * to není důvod chtít `menu.ceny` (kdo smí jen upravovat obsah, by jinak menu s velikostmi nikdy neuložil).
 */
export async function variantyMeniCeny(teamId: number, it: unknown): Promise<boolean> {
  if (!maVarianty(it)) return false;
  const odeslane = (it as RozsireniPolozky).variants as any[];
  const itemId = Number((it as any)?.id);
  if (!Number.isInteger(itemId) || itemId <= 0) return odeslane.length > 0;
  const ulozene = await sql`SELECT id, price FROM menu_item_variants WHERE team_id = ${teamId} AND item_id = ${itemId}` as any[];
  return variantyMeniCenePravidlo(ulozene.map(v => ({ id: Number(v.id), price: Number(v.price) })), odeslane);
}

/**
 * Uloží to, co klient poslal (co nepřišlo, se nemění): příznaky, barvu, sazbu DPH, varianty, skupiny příplatků.
 * Položka musí patřit podniku — ověřuje volající (id vzniklo z menu podniku).
 */
export async function ulozRozsireniPolozky(teamId: number, itemId: number, it: RozsireniPolozky): Promise<void> {
  const ma = (k: keyof RozsireniPolozky) => Object.prototype.hasOwnProperty.call(it ?? {}, k);
  if (ma('onTerminal') && typeof it.onTerminal === 'boolean') await sql`UPDATE menu_items SET on_terminal = ${it.onTerminal} WHERE id = ${itemId}`;
  if (ma('onMenu') && typeof it.onMenu === 'boolean') await sql`UPDATE menu_items SET on_menu = ${it.onMenu} WHERE id = ${itemId}`;
  if (ma('color')) await sql`UPDATE menu_items SET color = ${cistaBarva(it.color)} WHERE id = ${itemId}`;
  if (ma('vatRate')) await sql`UPDATE menu_items SET vat_rate = ${cistaSazbaDph(it.vatRate)} WHERE id = ${itemId}`;
  if (ma('favorite') && typeof it.favorite === 'boolean') await sql`UPDATE menu_items SET favorite = ${it.favorite} WHERE id = ${itemId}`;
  if (ma('imageUrl')) await sql`UPDATE menu_items SET image_url = ${cistaObrazek(it.imageUrl)} WHERE id = ${itemId}`;
  if (ma('variantsAsTiles') && typeof it.variantsAsTiles === 'boolean') await sql`UPDATE menu_items SET variants_as_tiles = ${it.variantsAsTiles} WHERE id = ${itemId}`;

  if (Array.isArray(it.variants)) {
    const stare = await sql`SELECT id FROM menu_item_variants WHERE team_id = ${teamId} AND item_id = ${itemId}` as any[];
    const zname = new Set(stare.map(r => Number(r.id)));
    const ponechat: number[] = [];
    let pos = 0;
    for (const v of (it.variants as any[]).slice(0, MAX_VARIANT)) {
      const nazev = cleanText(v?.name, MAX_NAME);
      if (!nazev) continue;
      const cena = cleanPrice(v?.price);
      const id = Number(v?.id);
      if (Number.isInteger(id) && zname.has(id)) {
        await sql`UPDATE menu_item_variants SET name = ${nazev}, price = ${cena}, position = ${pos} WHERE id = ${id} AND team_id = ${teamId}`;
        ponechat.push(id);
      } else {
        const [n] = await sql`
          INSERT INTO menu_item_variants (team_id, item_id, name, price, position) VALUES (${teamId}, ${itemId}, ${nazev}, ${cena}, ${pos}) RETURNING id`;
        ponechat.push(Number(n.id));
      }
      pos++;
    }
    for (const id of zname) if (!ponechat.includes(id)) await sql`DELETE FROM menu_item_variants WHERE id = ${id} AND team_id = ${teamId}`;
  }

  if (Array.isArray(it.modifierGroupIds)) {
    const chci = Array.from(new Set((it.modifierGroupIds as unknown[]).map(Number).filter(n => Number.isInteger(n) && n > 0))).slice(0, MAX_GROUPS_PER_ITEM);
    const platne = chci.length
      ? (await sql`SELECT id FROM menu_modifier_groups WHERE team_id = ${teamId} AND id = ANY(${chci})` as any[]).map(r => Number(r.id))
      : [];
    await sql`DELETE FROM menu_item_modifier_groups WHERE team_id = ${teamId} AND item_id = ${itemId}`;
    // Pořadí skupin u položky = pořadí v požadavku (jednotlivé „rozměry“ výběru jdou za sebou).
    const poradi = chci.filter(g => platne.includes(g));
    let pos = 0;
    for (const g of poradi) {
      await sql`INSERT INTO menu_item_modifier_groups (team_id, item_id, group_id, position) VALUES (${teamId}, ${itemId}, ${g}, ${pos++}) ON CONFLICT DO NOTHING`;
    }
  }
}

export interface SkupinaVstup {
  boardId?: unknown; name?: unknown; min?: unknown; max?: unknown;
  modifiers?: unknown;
}

const cele = (v: unknown, lo: number, hi: number, vychozi: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : vychozi;
};

/** Uloží (nebo založí) skupinu příplatků včetně seznamu příplatků; id příplatků zůstávají stabilní. */
export async function ulozSkupinu(teamId: number, id: number | null, boardId: number, v: SkupinaVstup): Promise<number | null> {
  const nazev = cleanText(v.name, MAX_NAME);
  if (!nazev) return null;
  const min = cele(v.min, 0, 10, 0);
  const max = Math.max(cele(v.max, 1, 20, 1), min, 1);
  let gid = id;
  if (gid == null) {
    const [n] = await sql`
      INSERT INTO menu_modifier_groups (team_id, board_id, name, min_sel, max_sel) VALUES (${teamId}, ${boardId}, ${nazev}, ${min}, ${max}) RETURNING id`;
    gid = Number(n.id);
  } else {
    const upd = await sql`
      UPDATE menu_modifier_groups SET name = ${nazev}, min_sel = ${min}, max_sel = ${max} WHERE id = ${gid} AND team_id = ${teamId} RETURNING id`;
    if (!upd.length) return null;
  }
  if (Array.isArray(v.modifiers)) {
    const stare = await sql`SELECT id FROM menu_modifiers WHERE team_id = ${teamId} AND group_id = ${gid}` as any[];
    const zname = new Set(stare.map(r => Number(r.id)));
    const ponechat: number[] = [];
    let pos = 0;
    for (const m of (v.modifiers as any[]).slice(0, MAX_MODIFIERS)) {
      const mn = cleanText(m?.name, MAX_NAME);
      if (!mn) continue;
      const cena = cleanPrice(m?.price);
      const mid = Number(m?.id);
      if (Number.isInteger(mid) && zname.has(mid)) {
        await sql`UPDATE menu_modifiers SET name = ${mn}, price = ${cena}, position = ${pos} WHERE id = ${mid} AND team_id = ${teamId}`;
        ponechat.push(mid);
      } else {
        const [n] = await sql`INSERT INTO menu_modifiers (team_id, group_id, name, price, position) VALUES (${teamId}, ${gid}, ${mn}, ${cena}, ${pos}) RETURNING id`;
        ponechat.push(Number(n.id));
      }
      pos++;
    }
    for (const mid of zname) if (!ponechat.includes(mid)) await sql`DELETE FROM menu_modifiers WHERE id = ${mid} AND team_id = ${teamId}`;
  }
  return gid;
}

/** Skupiny příplatků podniku (nebo jedna) i s příplatky a položkami, ke kterým patří. */
export async function nactiSkupiny(teamId: number, id?: number) {
  const g = await sql`
    SELECT id, board_id, name, min_sel, max_sel FROM menu_modifier_groups
    WHERE team_id = ${teamId} AND (${id ?? null}::int IS NULL OR id = ${id ?? null}::int) ORDER BY position, id` as any[];
  const m = await sql`SELECT id, group_id, name, price FROM menu_modifiers WHERE team_id = ${teamId} ORDER BY position, id` as any[];
  const l = await sql`SELECT item_id, group_id FROM menu_item_modifier_groups WHERE team_id = ${teamId}` as any[];
  return g.map(x => ({
    id: Number(x.id), boardId: Number(x.board_id), name: String(x.name), min: Number(x.min_sel) || 0, max: Number(x.max_sel) || 1,
    modifiers: m.filter(y => Number(y.group_id) === Number(x.id)).map(y => ({ id: Number(y.id), name: String(y.name), price: cenaZDb(y.price) ?? 0 })),
    itemIds: l.filter(y => Number(y.group_id) === Number(x.id)).map(y => Number(y.item_id)),
  }));
}


/** Rozšíření položky tak, jak ho čte editor menu (a vrací `GET /api/menu`). */
export interface RozsireniVystup {
  onTerminal: boolean; onMenu: boolean; color: string | null; vatRate: number | null; variantsAsTiles: boolean; favorite: boolean; imageUrl: string | null;
  variants: { id: number; name: string; price: number }[]; modifierGroupIds: number[];
}

/**
 * Příznaky, barva, sazba DPH, varianty a skupiny příplatků pro dané položky (podle id položky).
 * Před migrací Terminálu (chybí sloupce nebo tabulky) vrací prázdnou mapu: editor pak nic z toho nenabízí a nic nepřepíše.
 */
export async function nactiRozsireni(teamId: number, itemIds: number[]): Promise<Map<number, RozsireniVystup>> {
  const out = new Map<number, RozsireniVystup>();
  const ids = Array.from(new Set(itemIds.filter(n => Number.isInteger(n) && n > 0)));
  if (!ids.length) return out;
  try {
    const radky = await sql`SELECT id, on_terminal, on_menu, color, vat_rate, variants_as_tiles, favorite, image_url FROM menu_items WHERE id = ANY(${ids})` as any[];
    for (const r of radky) {
      out.set(Number(r.id), {
        onTerminal: r.on_terminal !== false, onMenu: r.on_menu !== false, color: r.color ?? null,
        vatRate: r.vat_rate == null ? null : Number(r.vat_rate), variantsAsTiles: r.variants_as_tiles === true, favorite: r.favorite === true, imageUrl: r.image_url ?? null, variants: [], modifierGroupIds: [],
      });
    }
    const varianty = await sql`
      SELECT id, item_id, name, price FROM menu_item_variants WHERE team_id = ${teamId} AND item_id = ANY(${ids}) ORDER BY position, id` as any[];
    for (const v of varianty) out.get(Number(v.item_id))?.variants.push({ id: Number(v.id), name: String(v.name), price: cenaZDb(v.price) ?? 0 });
    const skupiny = await sql`
      SELECT item_id, group_id FROM menu_item_modifier_groups WHERE team_id = ${teamId} AND item_id = ANY(${ids}) ORDER BY position, group_id` as any[];
    for (const s of skupiny) out.get(Number(s.item_id))?.modifierGroupIds.push(Number(s.group_id));
  } catch {
    return new Map();
  }
  return out;
}

/** Varianty (velikosti) položek pro hostovské menu: jen název a cena, podle id položky. */
export async function nactiVarianty(itemIds: number[]): Promise<Map<number, { name: string; price: number }[]>> {
  const out = new Map<number, { name: string; price: number }[]>();
  const ids = Array.from(new Set(itemIds.filter(n => Number.isInteger(n) && n > 0)));
  if (!ids.length) return out;
  try {
    const rows = await sql`SELECT item_id, name, price FROM menu_item_variants WHERE item_id = ANY(${ids}) ORDER BY position, id` as any[];
    for (const r of rows) {
      const a = out.get(Number(r.item_id)) ?? [];
      a.push({ name: String(r.name), price: cenaZDb(r.price) ?? 0 });
      out.set(Number(r.item_id), a);
    }
  } catch { /* tabulka variant ještě není */ }
  return out;
}

/**
 * Hostovské menu: položkám s velikostmi doplní `variants` a jako `price` dá cenu nejlevnější velikosti
 * („od X“). Mění jen kopii desky pro hosta, do databáze se nic nezapisuje.
 */
export async function pripojVarianty(deska: { sections: { items: MenuItem[] }[] }): Promise<void> {
  const mapa = await nactiVarianty(deska.sections.flatMap(s => s.items.map(i => i.id)));
  if (!mapa.size) return;
  for (const s of deska.sections) {
    for (const i of s.items) {
      const v = mapa.get(i.id);
      if (!v?.length) continue;
      i.variants = v;
      i.price = Math.min(...v.map(x => x.price));
    }
  }
}
