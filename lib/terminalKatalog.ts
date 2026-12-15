// Terminál — katalog (menu jako jediný zdroj pravdy) a jeho zrcadlo v pos_products.
//
// Terminál prodává to, co je v menu: oddíly → položky → varianty (velikosti) a příplatky
// (modifikátory). Cena se bere VŽDY z databáze (`vyresPolozku`), nikdy z klienta.
// Zrcadlo do pos_products (`m:<položka>` / `m:<položka>:v<varianta>`) zajistí, že receptury,
// nenamapované produkty a marže fungují stejně jako se Storyous.

import { neon } from '@neondatabase/serverless';
import { cenaZDb } from './cena';
import { businessDayOf, pragueToday } from './pragueTime';
import { vyberVariantu, zkontrolujPriplatky, idProduktu, cenaOd } from './terminalPravidla';

const sql = neon(process.env.DATABASE_URL!);

export interface KatalogVarianta { id: number; name: string; price: number; productId: string }
export interface KatalogPriplatek { id: number; name: string; price: number }
export interface KatalogSkupina { id: number; name: string; min: number; max: number; /** Povinný výběr (min ≥ 1); min 1 + max 1 = povinná volba jedné možnosti. */ required: boolean; modifiers: KatalogPriplatek[] }
export interface KatalogPolozka {
  id: number;
  name: string;
  /** Základní cena; u položky s variantami je to „od" (nejnižší varianta). */
  price: number;
  /** Cena je „od" — položka má varianty a před přidáním se musí vybrat. */
  priceFrom: boolean;
  description: string | null;
  soldOut: boolean;
  onTerminal: boolean;
  onMenu: boolean;
  color: string | null;
  vatRate: number | null;
  productId: string;
  variants: KatalogVarianta[];
  /** Skupiny výběru v pořadí položky (každá další „rozměr“ výběru: druh čaje, mléko, velikost …). */
  modifierGroups: KatalogSkupina[];
  /** Nejnižší možná cena včetně povinných výběrů (pro „od“ na dlaždici). */
  fromPrice: number;
  /** Před přidáním je nutná volba (varianta nebo povinná skupina). */
  needsChoice: boolean;
  /** Varianty zobrazit jako samostatné dlaždice. */
  variantsAsTiles: boolean;
  /** Oblíbená položka (hvězdička) a volitelný obrázek na dlaždici. */
  favorite: boolean;
  imageUrl: string | null;
}
export interface KatalogOddil { id: number; title: string; position: number; items: KatalogPolozka[] }
export interface Katalog {
  boardId: number | null; boardName: string | null; currency: string; sections: KatalogOddil[];
  /** Id oblíbených položek v pořadí menu a 12 nejprodávanějších dnes (`qty` = kusů na účtech dnešního obchodního dne). */
  favorites: number[]; topToday: { id: number; qty: number }[];
}

export { idProduktu };
export const produktPolozky = (itemId: number) => `m:${itemId}`;
export const produktVarianty = (itemId: number, variantId: number) => `m:${itemId}:v${variantId}`;

/** Které menu Terminál prodává: nastavené → menu klientské sekce → první menu podniku. */
export async function menuProTerminal(teamId: number): Promise<{ id: number; name: string } | null> {
  const najdi = async (q: Promise<any[]>) => { try { return (await q)[0] ?? null; } catch { return null; } };
  let b = await najdi(sql`
    SELECT b.id, b.name FROM teams t JOIN menu_boards b ON b.id = t.terminal_board_id AND b.team_id = t.id
    WHERE t.id = ${teamId}` as Promise<any[]>);
  if (!b) b = await najdi(sql`
    SELECT b.id, b.name FROM client_profiles p JOIN menu_boards b ON b.slug = p.menu_slug AND b.team_id = p.team_id
    WHERE p.team_id = ${teamId}` as Promise<any[]>);
  if (!b) b = await najdi(sql`
    SELECT id, name FROM menu_boards WHERE team_id = ${teamId} ORDER BY id LIMIT 1` as Promise<any[]>);
  return b ? { id: Number(b.id), name: String(b.name) } : null;
}

/** Katalog pro tablet. `vse` = i položky skryté z Terminálu (pro editor v nastavení). */
export async function nactiKatalog(teamId: number, opts: { vse?: boolean } = {}): Promise<Katalog> {
  const board = await menuProTerminal(teamId);
  const [tym] = await sql`SELECT currency FROM teams WHERE id = ${teamId}` as any[];
  const mena = String(tym?.currency || 'CZK');
  if (!board) return { boardId: null, boardName: null, currency: mena, sections: [], favorites: [], topToday: [] };
  const sections = await sql`
    SELECT s.id, s.title, s.position FROM menu_sections s
    JOIN menu_boards b ON b.id = s.board_id
    WHERE b.id = ${board.id} AND b.team_id = ${teamId}
    ORDER BY s.position, s.id` as any[];
  const items = await sql`
    SELECT i.id, i.section_id, i.name, i.price, i.description, i.sold_out, i.position, i.on_terminal, i.on_menu, i.color, i.vat_rate, i.pos_product_id, i.variants_as_tiles, i.favorite, i.image_url
    FROM menu_items i
    JOIN menu_sections s ON s.id = i.section_id
    JOIN menu_boards b ON b.id = s.board_id
    WHERE b.id = ${board.id} AND b.team_id = ${teamId} AND (${!!opts.vse} OR i.on_terminal = TRUE)
    ORDER BY i.position, i.id` as any[];
  const varianty = await sql`
    SELECT v.id, v.item_id, v.name, v.price, v.pos_product_id FROM menu_item_variants v
    WHERE v.team_id = ${teamId} ORDER BY v.position, v.id` as any[];
  const skupiny = await sql`
    SELECT l.item_id, g.id, g.name, g.min_sel, g.max_sel FROM menu_item_modifier_groups l
    JOIN menu_modifier_groups g ON g.id = l.group_id AND g.team_id = l.team_id
    WHERE l.team_id = ${teamId} ORDER BY l.position, g.position, g.id` as any[];
  const priplatky = await sql`
    SELECT m.id, m.group_id, m.name, m.price FROM menu_modifiers m
    WHERE m.team_id = ${teamId} ORDER BY m.position, m.id` as any[];

  const mods = new Map<number, KatalogPriplatek[]>();
  for (const m of priplatky) {
    const g = Number(m.group_id);
    (mods.get(g) ?? mods.set(g, []).get(g)!).push({ id: Number(m.id), name: String(m.name), price: cenaZDb(m.price) ?? 0 });
  }
  const varPoPolozce = new Map<number, KatalogVarianta[]>();
  for (const v of varianty) {
    const it = Number(v.item_id);
    (varPoPolozce.get(it) ?? varPoPolozce.set(it, []).get(it)!).push({
      id: Number(v.id), name: String(v.name), price: cenaZDb(v.price) ?? 0, productId: idProduktu(v.pos_product_id, produktVarianty(it, Number(v.id))),
    });
  }
  const skPoPolozce = new Map<number, KatalogSkupina[]>();
  for (const g of skupiny) {
    const it = Number(g.item_id);
    (skPoPolozce.get(it) ?? skPoPolozce.set(it, []).get(it)!).push({
      id: Number(g.id), name: String(g.name), min: Number(g.min_sel) || 0, max: Math.max(Number(g.max_sel) || 1, 1), required: (Number(g.min_sel) || 0) >= 1, modifiers: mods.get(Number(g.id)) ?? [],
    });
  }
  const poOddilech = new Map<number, KatalogPolozka[]>();
  for (const r of items) {
    const id = Number(r.id);
    const vs = varPoPolozce.get(id) ?? [];
    const zaklad = cenaZDb(r.price) ?? 0;
    const polozka: KatalogPolozka = {
      id, name: String(r.name),
      price: vs.length ? Math.min(...vs.map(v => v.price)) : zaklad,
      priceFrom: vs.length > 0,
      description: r.description ? String(r.description) : null,
      soldOut: r.sold_out === true,
      onTerminal: r.on_terminal !== false, onMenu: r.on_menu !== false,
      color: r.color ? String(r.color) : null,
      vatRate: r.vat_rate != null ? Number(r.vat_rate) : null,
      productId: idProduktu(r.pos_product_id, produktPolozky(id)),
      variants: vs,
      modifierGroups: skPoPolozce.get(id) ?? [],
      fromPrice: 0, needsChoice: false, variantsAsTiles: r.variants_as_tiles === true, favorite: r.favorite === true, imageUrl: r.image_url ? String(r.image_url) : null,
    };
    polozka.fromPrice = cenaOd(zaklad, vs, polozka.modifierGroups);
    polozka.needsChoice = vs.length > 0 || polozka.modifierGroups.some(g => g.required);
    const sid = Number(r.section_id);
    (poOddilech.get(sid) ?? poOddilech.set(sid, []).get(sid)!).push(polozka);
  }
  const viditelne = new Set(items.map(r => Number(r.id)));
  const top = await sql`
    SELECT i.menu_item_id AS id, SUM(i.qty) AS qty FROM terminal_bill_items i
    JOIN terminal_bills b ON b.id = i.bill_id AND b.team_id = i.team_id
    WHERE i.team_id = ${teamId} AND i.status = 'active' AND i.menu_item_id IS NOT NULL AND b.status IN ('open', 'paid')
      AND ((((i.added_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date = ${businessDayOf(new Date()) || pragueToday()}::date)
    GROUP BY i.menu_item_id ORDER BY SUM(i.qty) DESC, i.menu_item_id LIMIT 40` as any[];
  const sekceSeznam = sections.map(s => ({ id: Number(s.id), title: String(s.title), position: Number(s.position) || 0, items: poOddilech.get(Number(s.id)) ?? [] }));
  return {
    boardId: board.id, boardName: board.name, currency: mena,
    sections: sekceSeznam,
    favorites: sekceSeznam.flatMap(s => s.items).filter(p => p.favorite).map(p => p.id),
    topToday: top.filter(t => viditelne.has(Number(t.id))).slice(0, 12).map(t => ({ id: Number(t.id), qty: Math.round(Number(t.qty) * 1000) / 1000 })),
  };
}

// ---- Vyřešení položky z databáze (ceny nikdy od klienta) ----------------------

export interface VyresenaPolozka {
  menuItemId: number;
  variantId: number | null;
  productId: string;
  name: string;
  unitPrice: number;
  vatRate: number | null;
  modifiers: { id: number; name: string; price: number }[];
}

export type VyresPolozkuVysledek =
  | { ok: true; polozka: VyresenaPolozka }
  | { ok: false; error: string; status: number };

/**
 * Z id položky, varianty a příplatků sestaví řádek účtu podle databáze: název, cenu, sazbu DPH.
 * Zkontroluje, že položka patří do menu podniku a je na Terminálu, že není vyprodaná
 * (objednávka hosta `host`: skryté i vyprodané projdou, protože host objednával z menu; host velikost ani povinné příplatky
 * nevybírá — bez volby velikosti se účtuje cena z menu, kterou viděl, bez příplatků se povinné skupiny nevyžadují),
 * že varianta (je-li povinná) sedí a že příplatky patří k položce a počet vyhovuje skupinám.
 */
export async function vyresPolozku(
  teamId: number, menuItemId: number, variantId: number | null | undefined, modifierIds: number[] | null | undefined,
  opts: { host?: boolean } = {},
): Promise<VyresPolozkuVysledek> {
  const [r] = await sql`
    SELECT i.id, i.name, i.price, i.sold_out, i.on_terminal, i.vat_rate, i.pos_product_id
    FROM menu_items i
    JOIN menu_sections s ON s.id = i.section_id
    JOIN menu_boards b ON b.id = s.board_id
    WHERE i.id = ${menuItemId} AND b.team_id = ${teamId}` as any[];
  if (!r) return { ok: false, error: 'Položka v menu není.', status: 404 };
  if (r.on_terminal === false && !opts.host) return { ok: false, error: 'Položka se na Terminálu neprodává.', status: 409 };
  if (r.sold_out === true && !opts.host) return { ok: false, error: 'Položka je vyprodaná.', status: 409 };
  const varianty = await sql`
    SELECT id, name, price, pos_product_id FROM menu_item_variants WHERE team_id = ${teamId} AND item_id = ${menuItemId} ORDER BY position, id` as any[];
  // Objednávka hosta velikost nevybírá (hostovské menu ukazuje jen základní cenu): bez volby se účtuje právě ta cena,
  // kterou host viděl (menu_items.price), bez varianty. Když host velikost pošle, platí jako u obsluhy.
  const volba = vyberVariantu(!!opts.host, variantId, varianty.map(v => Number(v.id)));
  if (!volba.ok) return volba;
  const varianta: any = volba.variantaId != null ? varianty.find(v => Number(v.id) === volba.variantaId) : null;
  const ids = Array.from(new Set((modifierIds ?? []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
  const skupiny = await sql`
    SELECT g.id, g.min_sel, g.max_sel FROM menu_item_modifier_groups l
    JOIN menu_modifier_groups g ON g.id = l.group_id AND g.team_id = l.team_id
    WHERE l.team_id = ${teamId} AND l.item_id = ${menuItemId}` as any[];
  const priplatky = skupiny.length
    ? await sql`
        SELECT m.id, m.group_id, m.name, m.price FROM menu_modifiers m
        WHERE m.team_id = ${teamId} AND m.group_id = ANY(${skupiny.map(g => Number(g.id))})` as any[]
    : [];
  const vybrane: { id: number; name: string; price: number }[] = [];
  const poSkupine = new Map<number, number>();
  for (const id of ids) {
    const m = priplatky.find(x => Number(x.id) === id);
    if (!m) return { ok: false, error: 'Příplatek k téhle položce nepatří.', status: 400 };
    vybrane.push({ id, name: String(m.name), price: cenaZDb(m.price) ?? 0 });
    poSkupine.set(Number(m.group_id), (poSkupine.get(Number(m.group_id)) ?? 0) + 1);
  }
  // Host povinné příplatky nevybírá (hostovské menu je nenabízí), jinak by každý nápoj s povinným mlékem padl.
  const chybaPriplatku = zkontrolujPriplatky(skupiny.map(g => ({ id: Number(g.id), min: Number(g.min_sel), max: Number(g.max_sel) })), poSkupine, !!opts.host);
  if (chybaPriplatku) return { ok: false, error: chybaPriplatku.error, status: 400 };
  const nazev = varianta ? `${String(r.name)} – ${String(varianta.name)}` : String(r.name);
  return {
    ok: true,
    polozka: {
      menuItemId, variantId: varianta ? Number(varianta.id) : null,
      productId: varianta ? idProduktu(varianta.pos_product_id, produktVarianty(menuItemId, Number(varianta.id))) : idProduktu(r.pos_product_id, produktPolozky(menuItemId)),
      name: nazev, unitPrice: cenaZDb(varianta ? varianta.price : r.price) ?? 0,
      vatRate: r.vat_rate != null ? Number(r.vat_rate) : null,
      modifiers: vybrane,
    },
  };
}

// ---- Zrcadlo do pos_products -------------------------------------------------

/**
 * Nativní produkty menu → pos_products (idempotentní upsert jedním příkazem, mění jen řádky,
 * kde se něco liší). Produkty `m:…`, které už v menu nejsou, se vypnou (historie prodejů zůstane).
 */
export async function zrcadliKatalog(teamId: number): Promise<{ produktu: number }> {
  const k = await nactiKatalog(teamId, { vse: true });
  const ids: string[] = []; const nazvy: string[] = []; const kategorie: string[] = [];
  const ceny: (number | null)[] = []; const dph: (number | null)[] = [];
  for (const s of k.sections) {
    for (const p of s.items) {
      if (p.variants.length) {
        for (const v of p.variants) { if (!v.productId.startsWith('m:')) continue; ids.push(v.productId); nazvy.push(`${p.name} – ${v.name}`); kategorie.push(s.title); ceny.push(v.price); dph.push(p.vatRate); }
      } else if (p.productId.startsWith('m:')) { ids.push(p.productId); nazvy.push(p.name); kategorie.push(s.title); ceny.push(p.price); dph.push(p.vatRate); }
    }
  }
  if (ids.length) {
    await sql`
      INSERT INTO pos_products (team_id, product_id, name, category, price, vat_rate, show_in_pos, price_variable, type, active, updated_at)
      SELECT ${teamId}::int, x.id, x.name, x.category, x.price, x.vat, TRUE, FALSE, 'managero', TRUE, NOW()
      FROM unnest(${ids}::text[], ${nazvy}::text[], ${kategorie}::text[], ${ceny}::numeric[], ${dph}::numeric[]) AS x(id, name, category, price, vat)
      ON CONFLICT (team_id, product_id) DO UPDATE SET
        name = EXCLUDED.name, category = EXCLUDED.category, price = EXCLUDED.price, vat_rate = EXCLUDED.vat_rate,
        active = TRUE, updated_at = NOW()
      WHERE pos_products.name IS DISTINCT FROM EXCLUDED.name OR pos_products.category IS DISTINCT FROM EXCLUDED.category
         OR pos_products.price IS DISTINCT FROM EXCLUDED.price OR pos_products.vat_rate IS DISTINCT FROM EXCLUDED.vat_rate
         OR pos_products.active = FALSE`;
  }
  await sql`
    UPDATE pos_products SET active = FALSE, updated_at = NOW()
    WHERE team_id = ${teamId} AND product_id LIKE 'm:%' AND active = TRUE AND NOT (product_id = ANY(${ids}::text[]))`;
  return { produktu: ids.length };
}

/** Zrcadlení po změně menu: jen u podniku s Terminálem, nikdy nesmí shodit uložení menu. */
export async function zrcadliPoZmeneMenu(teamId: number): Promise<void> {
  try {
    const { zdrojTrzeb } = await import('./zdrojTrzeb');
    if ((await zdrojTrzeb(teamId)) === 'terminal') await zrcadliKatalog(teamId);
  } catch { /* zrcadlo se dorovná při dalším načtení katalogu */ }
}
