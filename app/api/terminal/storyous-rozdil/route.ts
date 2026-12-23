// Terminál: co je v pokladně Storyous a v menu Terminálu chybí.
//   GET → { connected, chybi: n, ukazka: [{ name, category, price }] (max 10), rozdilneCeny: n }
// Porovnává se podle pos_product_id i názvu. Nic se nemění; doplnění dělá POST /api/terminal/storyous-doplnit.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { getConnection } from '@/lib/storyous';
import { menuProTerminal } from '@/lib/terminalKatalog';
import { rozdilStoryous } from '@/lib/menuPosDoplneni';

export const dynamic = 'force-dynamic';

export async function GET() {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  let conn: unknown = null;
  try { conn = await getConnection(c.teamId); } catch { conn = null; }
  if (!conn) return NextResponse.json({ connected: false, chybi: 0, ukazka: [], rozdilneCeny: 0 });
  const board = await menuProTerminal(c.teamId);
  const r = await rozdilStoryous(c.teamId, board?.id ?? null);
  return NextResponse.json({
    connected: true, chybi: r.chybi.length,
    ukazka: r.chybi.slice(0, 10).map(p => ({ name: p.name, category: p.category, price: p.price })),
    rozdilneCeny: r.rozdilneCeny,
  });
}
