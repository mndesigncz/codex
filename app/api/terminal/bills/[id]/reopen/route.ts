// Terminál: znovu otevřít zaplacený účet — terminal.storno jednající osoby, nebo schválení vedoucím (`needs_approval`, akce `vraceni`).
//   POST { uid?, reason? } → { refunded, bill, duplicate }
// Stávající vrácení (záporná účtenka v den vrácení, EET storno) + nový otevřený účet s kopií položek, stolu, hosta, slevy a obsluhy.
// Odeslané položky zůstanou odeslané. `uid` = idempotence operace.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { znovuOtevri } from '@/lib/terminalHistorie';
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
  const kdo = await kdoJedna(c, req, b.actingAs, b.schvaleni);
  if (!kdo.prava.storno) return odpoved({ ok: false, status: 403, error: 'Na vrácení účtu nemáš oprávnění.', code: 'needs_approval', akce: 'vraceni' });
  const r = await znovuOtevri(c.teamId, kdo.user, ref, b);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ refunded: r.refunded, bill: r.bill, duplicate: r.duplicate });
}
