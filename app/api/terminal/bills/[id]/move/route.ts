// Terminál: přesun položek na jiný účet nebo stůl — terminal.presun.
//   POST { uid?, items: [{ id | uid, qty? }], toBillId? | toBillUid? | toTableId? | newBillUid?, name? }
// `uid` (UUID operace) dělá přesun idempotentní: opakování vrátí stav po prvním provedení (`duplicate: true`).
// Položka s menším množstvím, než je na účtu, se rozdělí na dva řádky. Zdrojový účet bez položek zaniká.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { presunNaUcet } from '@/lib/terminalUctyDb';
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
  // Přesun rozhoduje role jednající osoby (na tabletu odpíchnutý člověk), ne účet tabletu.
  const kdo = await kdoJedna(c, req, b.actingAs, b.schvaleni);
  if (!kdo.prava.presun) return odpoved({ ok: false, status: 403, error: 'Na přesun a rozdělení účtu nemáš oprávnění.', code: 'needs_approval', akce: 'presun' });
  const r = await presunNaUcet(c.teamId, kdo.user, ref, b, 'move');
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ from: r.from, to: r.to, duplicate: r.duplicate });
}
