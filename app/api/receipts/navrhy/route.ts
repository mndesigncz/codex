// Našeptávání k účtence: věci ze skladu a z dřívějších nákupů, dodavatelé.
//
// Názvy vidí každý, kdo smí účtenku přidat nebo vidět (co se v podniku kupuje, není
// tajemství). Ceny dostane jen ten, kdo vidí účtenky podniku nebo ceny skladu;
// jinak jen z účtenek, které sám nafotil.

import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pragueToday } from '@/lib/pragueTime';
import { sloupecJeDesetinny } from '@/lib/cenaSloupce';
import { sestavDodavatele, sestavNavrhy } from '@/lib/uctenkyPolozky';
import { dodavateleNakupu, nakupyPodniku, skladProUctenky } from '@/lib/uctenkyPolozkyDb';

export const dynamic = 'force-dynamic';

export async function GET() {
  const c = await pozaduj(['finance.uctenky_pridat', 'finance.uctenky_upravit', 'finance.uctenky_zobrazit']);
  if (jeOdpoved(c)) return c;
  const smi = (k: string) => c.role.opravneni.has(k);
  const dnes = pragueToday();
  const vidiCenySkladu = smi('sklad.zobrazit') && smi('sklad.ceny');
  try {
    const [sklad, nakupy, dod, desetinne] = await Promise.all([
      skladProUctenky(c.teamId),
      nakupyPodniku(c.teamId, { meId: c.meId, uctenky: smi('finance.uctenky_zobrazit'), objednavky: vidiCenySkladu }, dnes),
      dodavateleNakupu(c.teamId, dnes),
      sloupecJeDesetinny('inventory_items.quantity'),
    ]);
    return NextResponse.json({
      items: sestavNavrhy({ sklad: vidiCenySkladu ? sklad : sklad.map(s => ({ ...s, unitCost: null })), nakupy, dnes }),
      suppliers: sestavDodavatele(dod.nakupy, dod.adresar, dnes),
      // Smí člověk naskladnit a unese sklad desetinné množství? Formulář podle toho ukáže přepínač a zaokrouhlení.
      canStock: smi('sklad.zapsat_stav'), decimalStock: desetinne,
    });
  } catch (e) {
    console.error('[uctenky] návrhy se nepodařilo načíst', e);
    return NextResponse.json({ error: 'Návrhy se nepodařilo načíst.' }, { status: 500 });
  }
}
