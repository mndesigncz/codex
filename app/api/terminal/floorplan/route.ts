// Terminál: plán stolů a místnosti (editor plánu na tabletu).
//   GET → { rooms: [{ id, name, position, plan }], tables: [{ id, name, seats, roomId, form: 'round'|'square'|'rect', mapX, mapY, mapW, mapH, rot, active, tileOrder }] }   terminal.prodavat nebo stoly.upravit
//   PUT { rooms?: [{ id?, key?, name, plan? }], tables?: [{ id?, name, seats, roomId?, roomKey?, form, x, y, w, h, rot, active?, tileOrder? }] } → totéž + saved   stoly.upravit
// Hromadné uložení: místnosti v pořadí pole (chybějící se smažou, jejich stoly zůstanou bez místnosti), stoly se nikdy nemažou, jen vypnou (`active: false`).
// Souřadnice jsou středy stolů v % plánu (2–98), rozměry 4–60 %, otočení 0–359°, kapacita 1–40. Nový stůl dostane tajný kód pro QR jako stoly v nastavení klienta.
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { planPodniku, ulozPlan } from '@/lib/terminalMistnosti';
import { teloJson, odpoved } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function GET() {
  const c = await pozadujTerminal(['terminal.prodavat', 'stoly.upravit']);
  if (jeOdpoved(c)) return c;
  return NextResponse.json(await planPodniku(c.teamId));
}

export async function PUT(req: Request) {
  const c = await pozaduj('stoly.upravit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const r = await ulozPlan(c.teamId, c.meId, await teloJson(req));
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ ...(await planPodniku(c.teamId)), saved: r.saved });
}
