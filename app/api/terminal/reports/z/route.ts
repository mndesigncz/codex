// Terminál: Z report — uzávěrka směny. `terminal.pokladna`.
//   GET  ?day=  → { shifts: [{ id, number, day, closedAt, closedBy, note, countedCash }] }   uzavřené směny dne
//   POST { day?, uid?, note?, countedCash?, force? } → { shift, report, closing: { date, summaryUrl, prefill }, duplicate }
// Uzavře směnu: čísla (stejná jako X report) se uloží a další X report počítá od teď. Nezaplacené účty bez `force: true` vrátí 409 `open_bills`.
// `closing` = odkaz na předvyplnění uzávěrky (Kasa): `summaryUrl` je `/api/pos/summary?date=` (celý den), `prefill` hodnoty kolonek podle této směny.
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { uzavriSmenu, zavrenySmeny } from '@/lib/terminalHistorie';
import { teloJson, jednajici, odpoved, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const c = await pozaduj('terminal.pokladna');
  if (jeOdpoved(c)) return c;
  return NextResponse.json({ shifts: await zavrenySmeny(c.teamId, new URL(req.url).searchParams.get('day')) });
}

export async function POST(req: Request) {
  const c = await pozaduj('terminal.pokladna');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const b = await teloJson(req);
  const r = await uzavriSmenu(c.teamId, await jednajici(c, req, b.actingAs), b);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ shift: r.shift, report: r.report, closing: r.closing, duplicate: r.duplicate });
}
