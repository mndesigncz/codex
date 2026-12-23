// Terminál: katalog pro tablet — oddíly menu → položky s variantami (velikostmi) a skupinami příplatků.
// `?all=1` (jen s menu.upravit) vrátí i položky skryté z Terminálu, pro editor.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { zdrojTrzeb } from '@/lib/zdrojTrzeb';
import { nactiKatalog, zrcadliKatalog } from '@/lib/terminalKatalog';
import { jednajici, smiUpravitMenu } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

/** Zrcadlo do pos_products se při čtení katalogu dorovná nejvýš jednou za minutu na podnik. */
const zrcadleno = new Map<number, number>();

export async function GET(req: Request) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const vse = new URL(req.url).searchParams.get('all') === '1';
  if (vse && !c.role.opravneni.has('menu.upravit')) {
    return NextResponse.json({ error: 'Na úpravu menu nemáš oprávnění.' }, { status: 403 });
  }
  const katalog = await nactiKatalog(c.teamId, { vse });
  if ((zrcadleno.get(c.teamId) ?? 0) < Date.now() - 60_000 && (await zdrojTrzeb(c.teamId)) === 'terminal') {
    zrcadleno.set(c.teamId, Date.now());
    try { await zrcadliKatalog(c.teamId); } catch { /* receptury a marže se dorovnají příště */ }
  }
  // canAddToMenu: smí jednající osoba (za tabletem odpíchnutý člověk) uložit volnou položku do menu (menu.upravit)?
  const canAddToMenu = await smiUpravitMenu(c, await jednajici(c, req, new URL(req.url).searchParams.get('actingAs')));
  return NextResponse.json({ ...katalog, canAddToMenu });
}
