// Terminál: doplní do menu Terminálu produkty ze Storyous, které tam chybí (stejná logika jako /api/menu/pos mode 'fill').
//   POST {} → { pridano, sekci }   menu.upravit
// Nové položky: on_terminal = TRUE, on_menu = FALSE (neobjeví se v menu pro hosty), sekce podle kategorie Storyous.
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { getConnection } from '@/lib/storyous';
import { syncMenu } from '@/lib/posMirror';
import { audit } from '@/lib/audit';
import { menuProTerminal, zrcadliPoZmeneMenu } from '@/lib/terminalKatalog';
import { doplnPolozky, rozdilStoryous } from '@/lib/menuPosDoplneni';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST() {
  const c = await pozaduj('menu.upravit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const conn = await getConnection(c.teamId);
  if (!conn) return NextResponse.json({ error: 'Pokladna Storyous není připojená. Připoj ji v Nastavení.' }, { status: 400 });
  const board = await menuProTerminal(c.teamId);
  if (!board) return NextResponse.json({ error: 'Terminál nemá žádné menu. Založ menu v klientské sekci.' }, { status: 409 });
  try { await syncMenu(c.teamId, conn, false); } catch { /* zrcadlo z minula je pořád lepší než nic */ }
  const r = await rozdilStoryous(c.teamId, board.id);
  const v = await doplnPolozky(board.id, r.chybi, { naTerminal: true });
  await audit(c.teamId, c.meId, 'menu.pos.import', 'menu', board.id, `terminál: ${v.added} položek, ${v.newSections} sekcí`);
  await zrcadliPoZmeneMenu(c.teamId);
  return NextResponse.json({ pridano: v.added, sekci: v.newSections });
}
