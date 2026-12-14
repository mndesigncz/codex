// Terminál: skupiny příplatků (Mléko, Med, Sirup…) menu — seznam a založení.
//   POST { name, min?, max?, modifiers: [{ name, price }], boardId? }   menu.upravit + menu.ceny
import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { teloJson } from '@/lib/terminalRoute';
import { ulozSkupinu, nactiSkupiny } from '@/lib/terminalMenuDb';
import { menuProTerminal } from '@/lib/terminalKatalog';

export const dynamic = 'force-dynamic';
const sql = neon(process.env.DATABASE_URL!);

export async function GET() {
  const c = await pozaduj('menu.upravit');
  if (jeOdpoved(c)) return c;
  return NextResponse.json({ groups: await nactiSkupiny(c.teamId) });
}

export async function POST(req: Request) {
  const c = await pozaduj(['menu.upravit']);
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  if (!c.role.opravneni.has('menu.ceny')) return NextResponse.json({ error: 'Na změnu cen v menu nemáš oprávnění.' }, { status: 403 });
  const b = await teloJson(req);
  const board = b.boardId != null ? { id: Number(b.boardId) } : await menuProTerminal(c.teamId);
  if (!board) return NextResponse.json({ error: 'Nejdřív vytvoř menu.' }, { status: 409 });
  const [ok] = await sql`SELECT id FROM menu_boards WHERE id = ${board.id} AND team_id = ${c.teamId}` as any[];
  if (!ok) return NextResponse.json({ error: 'Menu nenalezeno' }, { status: 404 });
  const id = await ulozSkupinu(c.teamId, null, board.id, b);
  if (id == null) return NextResponse.json({ error: 'Napiš název skupiny.' }, { status: 400 });
  return NextResponse.json({ group: (await nactiSkupiny(c.teamId, id))[0] }, { status: 201 });
}
