// Terminál: stav pro obrazovku Stoly — stoly s otevřenými účty, seznam otevřených účtů, nastavení a oprávnění.
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { zdrojTrzeb } from '@/lib/zdrojTrzeb';
import { stavTerminalu, nastaveniTerminalu } from '@/lib/terminalUctyDb';
import { ibanZVstupu } from '@/lib/spayd';

export const dynamic = 'force-dynamic';

export async function GET() {
  const c = await pozaduj('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const [zdroj, n, stav] = await Promise.all([zdrojTrzeb(c.teamId), nastaveniTerminalu(c.teamId), stavTerminalu(c.teamId)]);
  const o = c.role.opravneni;
  return NextResponse.json({
    ...stav,
    enabled: zdroj === 'terminal',
    zdroj,
    settings: {
      teamName: n.nazev, currency: n.mena, vatPayer: n.vatPayer, cashRounding: n.cashRounding,
      qrReady: !!ibanZVstupu(n.payIban), receiptFooter: n.receiptFooter,
    },
    can: {
      sell: true, storno: o.has('terminal.storno'), discount: o.has('terminal.sleva'), move: o.has('terminal.presun'),
      cash: o.has('terminal.pokladna'), settings: o.has('terminal.nastavit'),
      prices: o.has('menu.ceny'), soldOut: o.has('menu.vyprodano'), editMenu: o.has('menu.upravit'),
    },
  });
}
