// Terminál: fronta bonů jedné stanice pro obrazovku stanice (KDS). Tablet ji obnovuje pollingem.
//   GET ?status=pending|done|all&since=<ISO čas>  → { station, bons: [{ id, billId, billName, tableName, waiter, course, sentAt, doneAt, doneBy, cancelled, items }], serverTime, pending }
//   `pending` (výchozí) = nehotové, `done` = hotové za posledních 8 h; `since` = jen bony, které vznikly nebo se změnily od té doby
//   (příští dotaz pošli `since = serverTime`). Oprávnění `terminal.stanice`.
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { bonyStanice } from '@/lib/terminalBony';
import { odpoved } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozaduj('terminal.stanice');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Stanice nenalezena.' }, { status: 404 });
  const sp = new URL(req.url).searchParams;
  const r = await bonyStanice(c.teamId, id, { status: sp.get('status') ?? undefined, since: sp.get('since') });
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ station: r.station, bons: r.bons, serverTime: r.serverTime, pending: r.pending });
}
