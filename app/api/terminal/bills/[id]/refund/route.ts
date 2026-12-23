// Terminál: vrácení zaplaceného účtu (storno po zaplacení) — terminal.storno.
//   POST { reason }
// Původní účtenka zůstává, vrácení je záporná účtenka `mgr-r-<id>` (tržba dne vrácení se o ni sníží). EET 2.0: záporný
// záznam s vlastním číslem vratky (odpověď nese `eet`).
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { vratUcet } from '@/lib/terminalUctyDb';
import { teloJson, kdoJedna, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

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
  // Vrácení rozhoduje role jednající osoby (na tabletu odpíchnutý člověk), ne účet tabletu.
  const kdo = await kdoJedna(c, req, b.actingAs, b.schvaleni);
  if (!kdo.prava.storno) return odpoved({ ok: false, status: 403, error: 'Na vrácení účtu nemáš oprávnění.', code: 'needs_approval', akce: 'vraceni' });
  const r = await vratUcet(c.teamId, kdo.user, ref, b.reason);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill, eet: r.eet });
}
