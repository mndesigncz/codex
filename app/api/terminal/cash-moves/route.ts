// Terminál: vklad a výběr hotovosti z pokladny (terminal.pokladna).
//   GET   ?day=YYYY-MM-DD   pohyby obchodního dne (výchozí dnes)
//   POST  { uid?, kind: 'in'|'out', amount, note? }   uid zajišťuje idempotenci při opakování z fronty
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { zapisPohyb, prehledDne } from '@/lib/terminalUctyDb';
import { teloJson, jednajici, odpoved, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const c = await pozaduj('terminal.pokladna');
  if (jeOdpoved(c)) return c;
  const d = await prehledDne(c.teamId, new URL(req.url).searchParams.get('day') ?? undefined);
  return NextResponse.json({ day: d.day, moves: d.moves, cashIn: d.cashIn, cashOut: d.cashOut });
}

export async function POST(req: Request) {
  const c = await pozaduj('terminal.pokladna');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const b = await teloJson(req);
  const r = await zapisPohyb(c.teamId, await jednajici(c, req, b.actingAs), b);
  if (!r.ok) return odpoved(r);
  const d = await prehledDne(c.teamId);
  return NextResponse.json({ duplicate: r.duplicate, moves: d.moves, expectedCash: d.expectedCash }, { status: r.duplicate ? 200 : 201 });
}
