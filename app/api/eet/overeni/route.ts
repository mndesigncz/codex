// EET 2.0: ověřovací zpráva (overeni="true", terminal.nastavit).
//   POST → { stav: 'ok' | 'chyba' | 'bez_certifikatu' | 'bez_nastaveni', ... }
// Finanční správa zprávu zkontroluje (podpis certifikátem, EIČ, evidenční jednotka), ale nic neeviduje a nevrací POK;
// do fronty se nic neukládá. Hodí se po nahrání certifikátu a po změně jednotky nebo pokladny.
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { overSpojeni } from '@/lib/eet2/fronta';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST() {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  try {
    return NextResponse.json(await overSpojeni(c.teamId));
  } catch {
    return NextResponse.json({ error: 'Odeslání tržeb se nepodařilo.' }, { status: 502 });
  }
}
