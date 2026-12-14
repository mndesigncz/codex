// Terminál: účty.
//   GET  ?status=open|paid&day=YYYY-MM-DD   otevřené účty, nebo zaplacené za obchodní den (pro opětovné zobrazení a vrácení)
//   POST { uid, tableId?, name? }           otevře účet; stejné uid vrátí ten samý účet (idempotence při výpadku)
import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { otevriUcet, stavTerminalu, nastaveniTerminalu, nactiUctyHromadne } from '@/lib/terminalUctyDb';
import { teloJson, jednajici, odpoved, terminalZapnuty } from '@/lib/terminalRoute';
import { businessDayOf, pragueToday } from '@/lib/pragueTime';

export const dynamic = 'force-dynamic';
const sql = neon(process.env.DATABASE_URL!);

export async function GET(req: Request) {
  const c = await pozaduj('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const sp = new URL(req.url).searchParams;
  if (sp.get('status') === 'paid') {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('day') ?? '') ? String(sp.get('day')) : (businessDayOf(new Date()) || pragueToday());
    const n = await nastaveniTerminalu(c.teamId);
    const rows = await sql`
      SELECT id FROM terminal_bills
      WHERE team_id = ${c.teamId} AND status IN ('paid', 'void') AND paid_at IS NOT NULL
        AND ((((paid_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date = ${day}::date)
      ORDER BY paid_at DESC, id DESC LIMIT 300` as any[];
    // Dva dotazy na všechny účty dne (dřív dva na každý účet, až 600 sekvenčních volání).
    const bills = (await nactiUctyHromadne(c.teamId, rows.map(r => Number(r.id)), n))
      .map(b => ({ ...b, items: undefined, itemCount: b.items.filter(i => i.status === 'active').length }));
    return NextResponse.json({ day, bills });
  }
  const st = await stavTerminalu(c.teamId);
  return NextResponse.json({ bills: st.bills });
}

export async function POST(req: Request) {
  const c = await pozaduj('terminal.prodavat');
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
