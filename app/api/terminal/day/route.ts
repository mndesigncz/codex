// Terminál: přehled obchodního dne — hotově / QR / počet účtů / spropitné + hotovostní pohyby a očekávaná hotovost
// v zásuvce. Čísla jsou z pos_bills, tedy stejná, která předvyplní uzávěrku (Kasa).
//   GET ?day=YYYY-MM-DD   (výchozí dnes; den končí v 6:00)
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { prehledDne } from '@/lib/terminalUctyDb';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const c = await pozadujTerminal(['terminal.pokladna', 'terminal.prodavat']);
  if (jeOdpoved(c)) return c;
  return NextResponse.json(await prehledDne(c.teamId, new URL(req.url).searchParams.get('day') ?? undefined));
}
