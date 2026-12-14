// Kolik na čem vyděláváme. Prodeje z pokladny × receptury × ceny ve skladu:
// tržba, náklad na suroviny a marže po položkách za měsíc — a z toho konkrétní
// rady, kde jsou peníze.
//
// Čte prodeje z položek účtenek v našem zrcadle pokladny, ne živě —
// měsíc účtenek by znamenal jeden požadavek na účet.
//
// Kolo 67: `finance.marze` — obsahuje nákupní ceny surovin, proto na něm
// v katalogu visí i `sklad.ceny`.

import { NextRequest, NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { menuProducts } from '@/lib/storyous';
import { pripojeniTrzeb } from '@/lib/zdrojTrzeb';
import { productsFromMirror, soldLines, type SoldLine } from '@/lib/posMirror';
import { pragueToday } from '@/lib/pragueTime';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { menaPodniku } from '@/lib/menaPodniku';
import { nactiBaleniKategorii, baleniRadku } from '@/lib/baleniKategorii';
import { ingredientCost } from '@/lib/recipeCost';
import { cilMarze, prahyRadMarze } from '@/lib/recepturyPrehled';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const sql = neon(process.env.DATABASE_URL!);

export interface ProductMargin {
  productId: string;
  name: string;
  category: string | null;
  qty: number;
  price: number | null;
  revenue: number | null;
  /** Náklad na suroviny podle receptury; null = recepturu nemá, nevíme. */
  cost: number | null;
  margin: number | null;
  marginPct: number | null;
}

export async function GET(req: NextRequest) {
  const c = await pozaduj('finance.marze');
  if (jeOdpoved(c)) return c;
  const teamId = c.teamId;
  // Texty rad ukazují částky v měně podniku, ne natvrdo v korunách.
  const mena = await menaPodniku(teamId);

  const month = String(new URL(req.url).searchParams.get('month') ?? pragueToday().slice(0, 7));
  if (!/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ error: 'Neplatný měsíc' }, { status: 400 });

  const { conn, ma } = await pripojeniTrzeb(teamId);
  if (!ma) return NextResponse.json({ connected: false });

  // ---- what sold ----
  let sales: SoldLine[] = [];
  try {
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    sales = await soldLines(teamId, `${month}-01`, `${month}-${String(last).padStart(2, '0')}`);
  } catch {
    return NextResponse.json({ connected: true, ready: false, error: 'Zrcadlo pokladny se teprve plní — spusť synchronizaci v Nastavení → Pokladna.' });
  }

  // ---- recipes and what the ingredients cost ----
  const recipeRows = await sql`
    SELECT m.product_id AS "productId", m.item_id AS "itemId", m.amount_per_sale::float AS amount,
           i.name AS "itemName", i.unit_cost AS "unitCost", i.package_size::float AS "packageSize",
           i.content_unit AS "contentUnit", i.category AS "category", i.category_id AS "categoryId"
    FROM pos_product_map m
    JOIN inventory_items i ON i.id = m.item_id
    WHERE m.team_id = ${teamId}`;

  const baleniKat = await nactiBaleniKategorii(teamId);
  const recipeByProduct = new Map<string, any[]>();
  for (const r of recipeRows as any[]) {
    const list = recipeByProduct.get(r.productId) ?? [];
    list.push(r);
    recipeByProduct.set(r.productId, list);
  }

  /** Co stojí suroviny na jednu porci. Cena je za BALENÍ, receptura v obsahu —
   *  bez velikosti balení bychom dělili jablka hruškami, tak radši nic. */
  const costOf = (productId: string): { cost: number | null; missing: string[] } => {
    const rows = recipeByProduct.get(productId);
    if (!rows || !rows.length) return { cost: null, missing: [] };
    let total = 0;
    const missing: string[] = [];
    for (const r of rows) {
      const unitCost = Number(r.unitCost) || 0;
      // Velikost balení zděděná z kategorie platí jako vlastní; bez ní by se
      // cena celé lahve počítala jako cena jedné porce.
      const pkg = baleniRadku(r, baleniKat).packageSize ?? 0;
      if (unitCost <= 0) { missing.push(r.itemName); continue; }
      total += ingredientCost(unitCost, pkg, Number(r.amount));
    }
    // Chybí-li cena byť jedné suroviny, náklad by vyšel nižší, než je — a marže
    // vyšší. Nadhodnocená marže je horší než žádná, tak radši přiznáme, že
    // nevíme, a řekneme u čeho.
    if (missing.length) return { cost: null, missing };
    // Na haléře, ne na celé jednotky: náklad 0,62 € nesmí skončit jako 1 € (a marže
    // o pár procent vedle), u koruny se nic nemění tak, že by to člověk viděl.
    return { cost: Math.round(total * 100) / 100, missing };
  };

  // ---- menu prices ----
  // Ceny ze zrcadla katalogu; když je prázdné (první běh), sáhne se živě.
  let priceById = new Map<string, { price: number | null; category: string | null; name: string }>();
  let menuError: string | null = null;
  const mirrored = await productsFromMirror(teamId);
  if (mirrored.size) {
    priceById = new Map(Array.from(mirrored.entries()).map(([id, p]) => [id, { price: p.price, category: p.category, name: p.name }]));
  } else {
    try {
      // Terminál nemá co stahovat z pokladny — katalog je v zrcadle (pos_products), prázdný = menu bez cen.
      const products = conn ? await menuProducts(conn) : [];
      priceById = new Map(products.map(p => [p.productId, { price: p.price ?? null, category: p.category ?? null, name: p.name }]));
    } catch { menuError = 'Menu z pokladny se nepodařilo načíst — ceny chybí.'; }
  }

  const missingPrice = new Set<string>();
  const items: ProductMargin[] = sales.map(s => {
    const menu = priceById.get(s.productId);
    const qty = s.qty;
    // Skutečně vybraná cena z účtenek (průměr za měsíc); ceníková jen jako záloha.
    const price = s.hasPrice && qty > 0 ? Math.round((s.revenue / qty) * 100) / 100 : (menu?.price ?? null);
    const { cost, missing } = costOf(s.productId);
    missing.forEach(m => missingPrice.add(m));
    const revenue = s.hasPrice ? s.revenue : (price != null ? Math.round(price * qty) : null);
    const margin = price != null && cost != null ? Math.round((price - cost) * qty) : null;
    const marginPct = price != null && cost != null && price > 0
      ? Math.round(((price - cost) / price) * 100) : null;
    return {
      productId: s.productId,
      name: menu?.name ?? s.name ?? s.productId,
      category: menu?.category ?? null,
      qty, price, revenue, cost: cost != null ? cost : null, margin, marginPct,
    };
  }).sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0));

  const withCost = items.filter(i => i.cost != null && i.price != null);
  const revenueKnown = withCost.reduce((s, i) => s + (i.revenue ?? 0), 0);
  const cogs = withCost.reduce((s, i) => s + (i.cost ?? 0) * i.qty, 0);
  const totalRevenue = items.reduce((s, i) => s + (i.revenue ?? 0), 0);
  const noRecipe = items.filter(i => i.cost == null);
  const noRecipeShare = totalRevenue > 0
    ? Math.round((noRecipe.reduce((s, i) => s + (i.revenue ?? 0), 0) / totalRevenue) * 100) : 0;

  // ---- advice: only what the numbers actually support ----
  const insights: { icon: string; title: string; text: string; tone: 'good' | 'warn' | 'info' }[] = [];
  // Cílová marže podniku (Nastavení › Profil podniku, kolo 7). Bez ní dřívější prahy 65 / 50 / 45 %.
  let cil: number | null = null;
  try {
    const [t] = await sql`SELECT margin_target_pct FROM teams WHERE id = ${teamId}`;
    cil = cilMarze(t?.margin_target_pct);
  } catch { /* sloupec před /api/init */ }
  const prahy = prahyRadMarze(cil);

  if (noRecipe.length) {
    insights.push({
      icon: 'warning', tone: noRecipeShare > 30 ? 'warn' : 'info',
      title: `${noRecipe.length} položek nemá recepturu (${noRecipeShare} % tržby)`,
      text: noRecipeShare > 30
        ? 'U takhle velké části tržby nevíš, co tě stojí — ani se z ní neodepisuje sklad. Začni od těch nejprodávanějších v Recepturách.'
        : 'Doplň jim receptury, ať vidíš marži a sklad se odepisuje sám.',
    });
  }

  if (missingPrice.size) {
    const names = Array.from(missingPrice).slice(0, 4).join(', ');
    insights.push({
      icon: 'coins', tone: 'info',
      title: `${missingPrice.size} surovin nemá zadanou cenu`,
      text: `Bez ceny nejde spočítat marži položek, které je používají (${names}${missingPrice.size > 4 ? ' a další' : ''}). Doplň cenu za balení ve skladu.`,
    });
  }

  if (withCost.length && revenueKnown > 0) {
    const pct = Math.round(((revenueKnown - cogs) / revenueKnown) * 100);
    insights.push({
      icon: 'coins', tone: pct >= prahy.dobra ? 'good' : pct >= prahy.ujde ? 'info' : 'warn',
      title: `Hrubá marže ${pct} % na tom, co má recepturu`,
      text: pct >= prahy.dobra
        ? (cil != null ? `V cíli ${cil} %. Drž ceny surovin pod kontrolou a hlídej, ať se nezvedne odpad.` : 'Zdravé číslo. Drž ceny surovin pod kontrolou a hlídej, ať se nezvedne odpad.')
        : cil != null
          ? `Pod cílem ${cil} %. Podívej se na položky s nejhorší marží níž — často stačí upravit gramáž nebo cenu.`
          : 'Nižší, než bývá v gastru zvykem. Podívej se na položky s nejhorší marží níž — často stačí upravit gramáž nebo cenu.',
    });
  }

  const worst = withCost.filter(i => i.marginPct != null && i.qty >= 3)
    .sort((a, b) => (a.marginPct ?? 0) - (b.marginPct ?? 0))[0];
  if (worst && (worst.marginPct ?? 100) < prahy.nejhorsi) {
    insights.push({
      icon: 'warning', tone: 'warn',
      title: `Nejhorší marže: ${worst.name} (${worst.marginPct} %)`,
      text: `Prodalo se ${worst.qty}×, suroviny stojí ${mena.cost(worst.cost ?? 0)} z ceny ${mena.cost(worst.price ?? 0)}. Zvaž cenu, gramáž nebo levnější surovinu.`,
    });
  }

  const best = withCost.filter(i => i.marginPct != null && i.qty >= 3)
    .sort((a, b) => (b.margin ?? 0) - (a.margin ?? 0))[0];
  if (best) {
    insights.push({
      icon: 'award', tone: 'good',
      title: `Nejvíc vydělává: ${best.name}`,
      text: `Za měsíc přineslo ${mena.money(best.margin ?? 0)} nad náklady na suroviny (${best.qty}× prodáno). Tohle se vyplatí tlačit.`,
    });
  }

  // Položky z menu, které se za měsíc neprodaly ani jednou — držet je v nabídce
  // něco stojí (sklad, pozornost hosta).
  const soldIds = new Set(items.map(i => i.productId));
  const dead = Array.from(priceById.entries()).filter(([id]) => !soldIds.has(id));
  if (dead.length >= 5) {
    insights.push({
      icon: 'box', tone: 'info',
      title: `${dead.length} položek menu se za měsíc neprodalo`,
      text: 'Mrtvé položky drží suroviny a rozptylují hosta. Projdi je a zvaž vyřazení nebo přeřazení do sezónní nabídky.',
    });
  }

  return NextResponse.json({
    connected: true,
    ready: true,
    month,
    menuError,
    // Cílová marže podniku pro poznámku widgetu Marže („cíl 60 %"); nastaveno = podnik ji vyplnil.
    target: { pct: cil ?? prahy.dobra, nastaveno: cil != null },
    totals: {
      revenue: totalRevenue,
      revenueKnown,
      cogs,
      margin: revenueKnown - cogs,
      marginPct: revenueKnown > 0 ? Math.round(((revenueKnown - cogs) / revenueKnown) * 100) : null,
      products: items.length,
      noRecipe: noRecipe.length,
      noRecipeShare,
    },
    items: items.slice(0, 60),
    insights,
  });
}
