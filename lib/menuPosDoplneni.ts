// Doplnění menu produkty z pokladny Storyous (zrcadlo pos_products) — společné pro /api/menu/pos (mode 'fill')
// a Terminál (/api/terminal/storyous-doplnit). Nic nepřepisuje: jen přidá produkty, které v menu ještě nejsou,
// pod sekce podle kategorií ve Storyous (nová sekce vznikne, až když pro kategorii žádná není).

import { neon } from '@neondatabase/serverless';
import { cleanPrice } from './menu';
import { cenaKZapisu } from './cenaSloupce';
import { sectionTitles, type PosCatalogItem } from './menuPos';

const sql = neon(process.env.DATABASE_URL!);

/** Stejné stropy jako při ukládání menu, ať se import nevejde tam, kde uložení ne. */
export const MAX_SECTIONS = 40;
export const MAX_ITEMS = 100;

/** Katalog kasy ze zrcadla. Prodejné a viditelné produkty, seřazené jako v kase. */
export async function katalogPokladny(teamId: number): Promise<PosCatalogItem[]> {
  const rows = await sql`
    SELECT product_id, name, category, price FROM pos_products
    WHERE team_id = ${teamId} AND active = TRUE AND show_in_pos IS NOT FALSE
    ORDER BY category NULLS LAST, name` as any[];
  return rows.map(r => ({
    productId: String(r.product_id), name: String(r.name ?? '').trim(),
    category: r.category ? String(r.category) : null,
    price: r.price != null && Number.isFinite(Number(r.price)) ? Number(r.price) : null,
  })).filter(p => p.name);
}

export interface VysledekDoplneni { added: number; newSections: number; skippedFull: number }

/**
 * Vloží `produkty` do menu `boardId` (sekce podle kategorií). `naTerminal` = položky jen pro Terminál
 * (on_terminal = TRUE, on_menu = FALSE), jinak se chovají jako dosud (viditelné všude).
 */
export async function doplnPolozky(boardId: number, produkty: PosCatalogItem[], opts: { naTerminal?: boolean } = {}): Promise<VysledekDoplneni> {
  const titles = sectionTitles(produkty.map(p => p.category ?? ''));
  const groups = new Map<string, PosCatalogItem[]>();
  for (const p of produkty) {
    const key = titles.get(String(p.category ?? '').trim()) ?? 'Ostatní';
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(p);
  }
  const existing = await sql`SELECT id, title, position FROM menu_sections WHERE board_id = ${boardId} ORDER BY position, id` as any[];
  const sectionByTitle = new Map<string, number>(existing.map(r => [String(r.title).trim().toLowerCase(), Number(r.id)]));
  let nextPos = existing.length;
  let added = 0, newSections = 0, skippedFull = 0;
  for (const [title, list] of Array.from(groups.entries())) {
    if (!list.length) continue;
    let sectionId = sectionByTitle.get(title.trim().toLowerCase()) ?? null;
    if (sectionId == null) {
      if (nextPos >= MAX_SECTIONS) { skippedFull += list.length; continue; }
      const [s] = await sql`
        INSERT INTO menu_sections (board_id, title, column_no, position)
        VALUES (${boardId}, ${title.slice(0, 80)}, ${nextPos % 2 === 0 ? 1 : 2}, ${nextPos}) RETURNING id`;
      sectionId = Number(s.id); sectionByTitle.set(title.trim().toLowerCase(), sectionId);
      nextPos++; newSections++;
    }
    const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM menu_items WHERE section_id = ${sectionId}` as any[];
    let pos = Number(n);
    for (const p of list) {
      if (pos >= MAX_ITEMS) { skippedFull++; continue; }
      const cena = (await cenaKZapisu('menu_items.price', cleanPrice(p.price ?? 0))) ?? 0;
      if (opts.naTerminal) {
        await sql`
          INSERT INTO menu_items (section_id, name, price, description, sold_out, pos_product_id, position, on_terminal, on_menu)
          VALUES (${sectionId}, ${p.name.slice(0, 80)}, ${cena}, ${null}, ${false}, ${p.productId}, ${pos}, TRUE, FALSE)`;
      } else {
        await sql`
          INSERT INTO menu_items (section_id, name, price, description, sold_out, pos_product_id, position)
          VALUES (${sectionId}, ${p.name.slice(0, 80)}, ${cena}, ${null}, ${false}, ${p.productId}, ${pos})`;
      }
      pos++; added++;
    }
  }
  return { added, newSections, skippedFull };
}

export interface RozdilStoryous { chybi: PosCatalogItem[]; rozdilneCeny: number; polozekMenu: number }

const klicNazvu = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Porovná katalog kasy s menu Terminálu (podle pos_product_id i názvu). */
export async function rozdilStoryous(teamId: number, boardId: number | null): Promise<RozdilStoryous> {
  const produkty = await katalogPokladny(teamId);
  const polozky = boardId == null ? [] : await sql`
    SELECT i.id, i.name, i.price, i.pos_product_id FROM menu_items i
    JOIN menu_sections s ON s.id = i.section_id JOIN menu_boards b ON b.id = s.board_id
    WHERE b.id = ${boardId} AND b.team_id = ${teamId}` as any[];
  const poId = new Map<string, any>();
  const poNazvu = new Map<string, any>();
  for (const r of polozky) {
    if (r.pos_product_id) poId.set(String(r.pos_product_id), r);
    const k = klicNazvu(String(r.name ?? ''));
    if (k && !poNazvu.has(k)) poNazvu.set(k, r);
  }
  const chybi: PosCatalogItem[] = []; let rozdilneCeny = 0;
  for (const p of produkty) {
    const m = poId.get(p.productId) ?? poNazvu.get(klicNazvu(p.name));
    if (!m) { chybi.push(p); continue; }
    if (p.price != null && Math.abs(Number(m.price) - p.price) > 0.005) rozdilneCeny++;
  }
  return { chybi, rozdilneCeny, polozekMenu: polozky.length };
}
