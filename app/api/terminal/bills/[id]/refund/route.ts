// Terminál: vrácení zaplaceného účtu (storno po zaplacení) — terminal.storno.
//   POST { reason }
// Účet se označí, tržba se z přehledů a uzávěrky odečte (pos_bills.refunded). Hotovost vrací obsluha z pokladny
// a zapíše ji jako výběr (POST /api/terminal/cash-moves).
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { vratUcet } from '@/lib/terminalUctyDb';
import { teloJson, jednajici, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozaduj('terminal.storno');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const ref = refZAdresy((await params).id);
  if (!ref) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  const b = await teloJson(req);
  const r = await vratUcet(c.teamId, await jednajici(c, req, b.actingAs), ref, b.reason);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill });
}
