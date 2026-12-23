// Terminál: rozdělení položky na N stejných dílů (jeden čaj platí víc lidí).
//   POST { parts: 2–20, uid? } → { bill, duplicate }   díly jsou samostatné řádky (množství 1/N, částka v haléřích, zbytek na prvním dílu);
//   dál se dají přesunout / rozdělit na jiné účty (celé) a platit zvlášť. `uid` = idempotence operace. Stačí `terminal.prodavat`.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { rozdelPolozku } from '@/lib/terminalUctyDb';
import { teloJson, jednajici, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const p = await params;
  const ref = refZAdresy(p.id), pol = refZAdresy(p.itemId);
  if (!ref || !pol) return NextResponse.json({ error: 'Položka nenalezena.' }, { status: 404 });
  const b = await teloJson(req);
  const r = await rozdelPolozku(c.teamId, await jednajici(c, req, b.actingAs), ref, pol, b);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill, duplicate: r.duplicate });
}
