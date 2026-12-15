// Terminál: X report — průběžný stav směny (nic nezapisuje). `terminal.pokladna`.
//   GET ?day=YYYY-MM-DD → { report, shiftNumber }   (výchozí je dnešní obchodní den; směna = den, nebo jeho část od posledního Z reportu)
// report: { day, from, to, bills, total, average, cash, nonCash, methods: { qr, voucher, transfer, other }, tips, tipsCash, tipsNonCash,
//           discounts, rounding, refunds: { count, total }, voids: { items: { count, total }, bills }, moves: { in, out }, expectedCash, open: { count, total } }
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { reportSmeny } from '@/lib/terminalHistorie';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const c = await pozaduj('terminal.pokladna');
  if (jeOdpoved(c)) return c;
  return NextResponse.json(await reportSmeny(c.teamId, new URL(req.url).searchParams.get('day')));
}
