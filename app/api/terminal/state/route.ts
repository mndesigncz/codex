// Terminál: stav pro obrazovku Stoly — stoly s otevřenými účty, seznam otevřených účtů, nastavení a oprávnění.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { zdrojTrzeb } from '@/lib/zdrojTrzeb';
import { stavTerminalu, nastaveniTerminalu } from '@/lib/terminalUctyDb';
import { ibanZVstupu } from '@/lib/spayd';
import { kdoJedna } from '@/lib/terminalRoute';
import { eetProTablet } from '@/lib/terminalEet';
import { stanice } from '@/lib/terminalBony';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const [zdroj, n, stav] = await Promise.all([zdrojTrzeb(c.teamId), nastaveniTerminalu(c.teamId), stavTerminalu(c.teamId)]);
  // `can` ukazuje, co smí JEDNAJÍCÍ osoba: za tabletem odpíchnutý člověk (?actingAs= nebo cookie), jinak přihlášený.
  const kdo = await kdoJedna(c, req, new URL(req.url).searchParams.get('actingAs'));
  const o = c.role.opravneni;
  const stanice_ = await stanice(c.teamId).catch(() => []); // bar, kuchyň (F4); výběr stanice pro obrazovku KDS
  const eet = await eetProTablet(c.teamId, n); // null, když je EET vypnuté; `aktivni` říká, jestli evidence opravdu běží
  return NextResponse.json({
    ...stav,
    teamId: c.teamId,
    enabled: zdroj === 'terminal',
    eet,
    stations: stanice_.filter(x => x.active).map(x => ({ id: x.id, name: x.name, kind: x.kind })),
    zdroj,
    settings: {
      teamName: n.nazev, currency: n.mena, vatPayer: n.vatPayer, cashRounding: n.cashRounding,
      qrReady: !!ibanZVstupu(n.payIban), receiptFooter: n.receiptFooter,
      // Tisk: šířka papíru účtenek a bonů, nabídka tisku bonu po odeslání, časová zóna podniku (datum na papíře).
      receiptWidth: n.receiptWidth, bonPrint: n.bonPrint, timeZone: n.timeZone,
      // Zapnuté způsoby platby a jejich názvy (F7); hotově je vždy první.
      payMethods: n.payMethods.filter(m => m.enabled).map(m => ({ key: m.key, label: m.label })),
    },
    can: {
      sell: true, storno: kdo.prava.storno, discount: kdo.prava.sleva, move: kdo.prava.presun,
      cash: kdo.prava.pokladna, settings: o.has('terminal.nastavit'),
      prices: o.has('menu.ceny'), soldOut: o.has('menu.vyprodano'), editMenu: o.has('menu.upravit'),
      station: o.has('terminal.stanice'), floorplan: o.has('stoly.upravit'),
    },
  });
}
