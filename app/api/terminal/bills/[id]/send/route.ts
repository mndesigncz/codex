// Terminál: odeslání položek účtu na stanice (bar, kuchyň) — vzniknou bony.
//   POST { course?: 1|2|3|'takeaway'|'all' }  → { bill, bons, sent }
// Bez `course` se pošle 1. chod, položky bez chodu a „s sebou“; `2` / `3` pošle čekající chod později, `all` vše.
// Odeslaná položka se podruhé neodešle (opakování nic nezdvojí). Stačí `terminal.prodavat`.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { odesliUcet } from '@/lib/terminalBony';
import { teloJson, jednajici, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const ref = refZAdresy((await params).id);
  if (!ref) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  const b = await teloJson(req);
  const r = await odesliUcet(c.teamId, await jednajici(c, req, b.actingAs), ref, b);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill, bons: r.bons, sent: r.sent });
}
