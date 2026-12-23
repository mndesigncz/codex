// Terminál: stanice (bar, kuchyň) a jejich přiřazení k sekcím menu.
//   GET → { stations: [{ id, name, kind, position, active }], sections: [{ id, title, boardId, stationId, effectiveStationId }] }
//     čtení: terminal.prodavat nebo terminal.stanice; výchozí „Bar“ a „Kuchyň“ se založí při prvním čtení.
//     `stationId` = nastavená stanice sekce (null = výchozí podle názvu), `effectiveStationId` = kam položky skutečně půjdou.
//   PUT { stations?: [{ id?, name, kind?: 'bar'|'kitchen', active? }], sections?: { "<sectionId>": stationId|null } } → totéž   terminal.nastavit
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { stanice, sekceStanic, ulozStanice } from '@/lib/terminalBony';
import { teloJson, odpoved } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function GET() {
  const c = await pozadujTerminal(['terminal.prodavat', 'terminal.stanice']);
  if (jeOdpoved(c)) return c;
  const st = await stanice(c.teamId);
  return NextResponse.json({ stations: st, sections: await sekceStanic(c.teamId, st) });
}

export async function PUT(req: Request) {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const r = await ulozStanice(c.teamId, c.meId, await teloJson(req));
  if (!r.ok) return odpoved(r);
  const st = await stanice(c.teamId);
  return NextResponse.json({ stations: st, sections: await sekceStanic(c.teamId, st) });
}
