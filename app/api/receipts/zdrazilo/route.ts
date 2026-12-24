// Co zdražilo: poslední nákup každé věci proti předchozímu (účtenky i přijaté objednávky).

import { NextRequest, NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { dayPlus, pragueToday } from '@/lib/pragueTime';
import { coZdrazilo, PRAH_ZDRAZENI_PCT, sestavNavrhy } from '@/lib/uctenkyPolozky';
import { nakupyPodniku, skladProUctenky } from '@/lib/uctenkyPolozkyDb';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const c = await pozaduj('finance.uctenky_zobrazit');
  if (jeOdpoved(c)) return c;
  if (!c.role.opravneni.has('sklad.ceny')) return NextResponse.json({ error: 'Na nákupní ceny nemáš oprávnění.' }, { status: 403 });
  const dni = Math.min(180, Math.max(7, parseInt(new URL(req.url).searchParams.get('dni') ?? '') || 30));
  const dnes = pragueToday();
  try {
    const [sklad, nakupy] = await Promise.all([
      skladProUctenky(c.teamId),
      nakupyPodniku(c.teamId, { meId: c.meId, uctenky: true, objednavky: true }, dnes),
    ]);
    const sCenou = nakupy.filter(n => n.price != null);
    return NextResponse.json({
      days: dni, threshold: PRAH_ZDRAZENI_PCT,
      items: coZdrazilo(sklad, nakupy, dayPlus(dnes, -dni)),
      // U kolika věcí je s čím srovnávat — ať „nic nezdražilo" neznamená „nic nevíme".
      compared: sestavNavrhy({ sklad, nakupy: sCenou, dnes, cen: 2 }).filter(n => n.ceny.length > 1).length,
    });
  } catch (e) {
    console.error('[uctenky] zdražení se nepodařilo spočítat', e);
    return NextResponse.json({ error: 'Zdražení se nepodařilo spočítat.' }, { status: 500 });
  }
}
