// Terminál: rychlá úprava položky z dlaždice (dlouhý stisk) a nastavení položky pro Terminál.
//   PATCH { price?, soldOut?, variantId?, favorite? }   cena: menu.ceny, vyprodáno: menu.vyprodano, oblíbená (hvězdička): stačí terminal.prodavat
//   PUT   { onTerminal?, onMenu?, color?, vatRate?, variants?, modifierGroupIds? (pořadí = pořadí skupin), variantsAsTiles?, favorite?, imageUrl? }   menu.upravit (+ menu.ceny u variant)
import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { cenaKZapisu } from '@/lib/cenaSloupce';
import { cleanPrice } from '@/lib/menu';
import { teloJson } from '@/lib/terminalRoute';
import { ulozRozsireniPolozky, variantyMeniCeny } from '@/lib/terminalMenuDb';
import { zrcadliPoZmeneMenu, nactiKatalog } from '@/lib/terminalKatalog';

export const dynamic = 'force-dynamic';
const sql = neon(process.env.DATABASE_URL!);

async function polozkaPodniku(teamId: number, id: number) {
  const [r] = await sql`
    SELECT i.id FROM menu_items i JOIN menu_sections s ON s.id = i.section_id JOIN menu_boards b ON b.id = s.board_id
    WHERE i.id = ${id} AND b.team_id = ${teamId}` as any[];
  return !!r;
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0 || !(await polozkaPodniku(c.teamId, id))) return NextResponse.json({ error: 'Položka v menu není.' }, { status: 404 });
  const b = await teloJson(req);
  if (b.price !== undefined) {
    if (!c.role.opravneni.has('menu.ceny')) return NextResponse.json({ error: 'Na změnu cen v menu nemáš oprávnění.' }, { status: 403 });
    const cena = Number(b.price);
    if (!Number.isFinite(cena) || cena < 0) return NextResponse.json({ error: 'Cena musí být číslo, třeba 4,99.' }, { status: 400 });
    if (b.variantId != null) {
      const upd = await sql`UPDATE menu_item_variants SET price = ${cleanPrice(cena)} WHERE id = ${Number(b.variantId)} AND item_id = ${id} AND team_id = ${c.teamId} RETURNING id`;
      if (!upd.length) return NextResponse.json({ error: 'Taková velikost u položky není.' }, { status: 404 });
    } else {
      const zapis = (await cenaKZapisu('menu_items.price', cleanPrice(cena))) ?? 0;
      await sql`UPDATE menu_items SET price = ${zapis} WHERE id = ${id}`;
    }
  }
  if (b.favorite !== undefined) {
    if (typeof b.favorite !== 'boolean') return NextResponse.json({ error: 'Oblíbená musí být ano, nebo ne.' }, { status: 400 });
    await sql`UPDATE menu_items SET favorite = ${b.favorite} WHERE id = ${id}`;
  }
  if (b.soldOut !== undefined) {
    if (!c.role.opravneni.has('menu.vyprodano')) return NextResponse.json({ error: 'Na označení vyprodáno nemáš oprávnění.' }, { status: 403 });
    await sql`UPDATE menu_items SET sold_out = ${b.soldOut === true} WHERE id = ${id}`;
  }
  await zrcadliPoZmeneMenu(c.teamId);
  const k = await nactiKatalog(c.teamId, { vse: true });
  const polozka = k.sections.flatMap(s => s.items).find(p => p.id === id) ?? null;
  return NextResponse.json({ item: polozka });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozaduj('menu.upravit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0 || !(await polozkaPodniku(c.teamId, id))) return NextResponse.json({ error: 'Položka v menu není.' }, { status: 404 });
  const b = await teloJson(req);
  if (!c.role.opravneni.has('menu.ceny') && await variantyMeniCeny(c.teamId, { ...b, id })) return NextResponse.json({ error: 'Na změnu cen v menu nemáš oprávnění.' }, { status: 403 });
  await ulozRozsireniPolozky(c.teamId, id, b);
  await zrcadliPoZmeneMenu(c.teamId);
  const k = await nactiKatalog(c.teamId, { vse: true });
  return NextResponse.json({ item: k.sections.flatMap(s => s.items).find(p => p.id === id) ?? null });
}
