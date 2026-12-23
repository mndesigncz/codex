// Terminál: účty.
//   GET  ?status=open|paid&day=YYYY-MM-DD&q=&refunded=1   otevřené účty, nebo historie obchodního dne (zaplacené i vrácené) s hledáním → { day, bills, count, total }
//   POST { uid, tableId?, name? }           otevře účet; stejné uid vrátí ten samý účet (idempotence při výpadku)
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { otevriUcet, stavTerminalu } from '@/lib/terminalUctyDb';
import { historieUctu } from '@/lib/terminalHistorie';
import { teloJson, jednajici, odpoved, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const sp = new URL(req.url).searchParams;
  if (sp.get('status') === 'paid') {
    // Historie dne (zaplacené a vrácené účty) s hledáním: `q` = číslo účtenky, jméno, stůl, částka nebo název položky; `refunded=1` jen vrácené.
    return NextResponse.json(await historieUctu(c.teamId, { day: sp.get('day'), q: sp.get('q'), refunded: sp.get('refunded'), limit: sp.get('limit') }));
  }
  const st = await stavTerminalu(c.teamId);
  return NextResponse.json({ bills: st.bills });
}

export async function POST(req: Request) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const b = await teloJson(req);
  const r = await otevriUcet(c.teamId, await jednajici(c, req, b.actingAs), b);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill, existed: r.existed }, { status: r.existed ? 200 : 201 });
}
