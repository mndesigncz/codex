// Terminál: úprava a smazání skupiny příplatků.
import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { teloJson } from '@/lib/terminalRoute';
import { ulozSkupinu, nactiSkupiny } from '@/lib/terminalMenuDb';

export const dynamic = 'force-dynamic';
const sql = neon(process.env.DATABASE_URL!);

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozaduj('menu.upravit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  if (!c.role.opravneni.has('menu.ceny')) return NextResponse.json({ error: 'Na změnu cen v menu nemáš oprávnění.' }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Skupina nenalezena.' }, { status: 404 });
  const [g] = await sql`SELECT board_id FROM menu_modifier_groups WHERE id = ${id} AND team_id = ${c.teamId}` as any[];
  if (!g) return NextResponse.json({ error: 'Skupina nenalezena.' }, { status: 404 });
  const r = await ulozSkupinu(c.teamId, id, Number(g.board_id), await teloJson(req));
  if (r == null) return NextResponse.json({ error: 'Napiš název skupiny.' }, { status: 400 });
  return NextResponse.json({ group: (await nactiSkupiny(c.teamId, id))[0] });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozaduj('menu.upravit');
  if (jeOdpoved(c)) return c;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Skupina nenalezena.' }, { status: 404 });
  const del = await sql`DELETE FROM menu_modifier_groups WHERE id = ${id} AND team_id = ${c.teamId} RETURNING id`;
  if (!del.length) return NextResponse.json({ error: 'Skupina nenalezena.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
