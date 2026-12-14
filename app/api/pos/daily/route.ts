// Co se dnes protočilo — živě z pokladny, po dnech a po produktech.
//
// Tři pohledy na tytéž peníze, které se musí potkat:
//   1. účtenky z pokladny (pravda o tom, co se prodalo a jak se platilo),
//   2. naše uložené prodeje po produktech (z nich se odepisuje sklad),
//   3. uzávěrky (co lidé napočítali v kase).
//
// Když se rozejdou, je to informace, ne chyba k zamlčení. Endpoint proto ke
// každému rozdílu vrací i důvod: nesesynchronizované účtenky, položka bez
// ceny v menu, refundace, účtenka po půlnoci.
//
// Kolo 67: tržby vidí `finance.trzby`; tržby po jednotlivých lidech (kdo
// kolik namarkoval) jsou hodnocení konkrétních lidí a mají vlastní klíč
// `finance.trzby_lide` — směnový vedoucí může vidět tržbu bez žebříčku.

import { NextRequest, NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { paymentLabel } from '@/lib/storyous';
import { pripojeniTrzeb } from '@/lib/zdrojTrzeb';
import { jeVraceniTerminalu } from '@/lib/terminalPravidla';
import { billsOfDays, productsFromMirror, mirrorCovers, soldLines, soldDays, type SoldLine } from '@/lib/posMirror';
import { pragueToday, businessDayOf, dayPlus, pragueHourOf, NIGHT_CUTOFF_HOUR } from '@/lib/pragueTime';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { menaPodniku } from '@/lib/menaPodniku';
import { jeOtevrenyUcet } from '@/lib/financeWidgety';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const sql = neon(process.env.DATABASE_URL!);

interface DayRow {
  day: string;
  bills: number;
  cash: number;
  card: number;
  other: number;
  total: number;
  tips: number;
  tipsCash: number;
  tipsCard: number;
  discounts: number;
  refundCount: number;
  refundTotal: number;
  persons: number;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: NextRequest) {
  const c = await pozaduj('finance.trzby');
  if (jeOdpoved(c)) return c;
  const teamId = c.teamId;
  // Texty poznámek ukazují částky v měně podniku, ne natvrdo v korunách.
  const mena = await menaPodniku(teamId);
  const poLidech = c.role.opravneni.has('finance.trzby_lide');

  const sp = new URL(req.url).searchParams;
  const today = pragueToday();
  const from = ISO.test(sp.get('from') ?? '') ? (sp.get('from') as string) : today;
  const to = ISO.test(sp.get('to') ?? '') ? (sp.get('to') as string) : from;
  if (to < from) return NextResponse.json({ error: 'Období je obráceně' }, { status: 400 });
  // Strop drží jeden požadavek v rozumné době — delší období patří do měsíčních
  // přehledů, ne do živého pohledu na dnešek.
  // `lite=1`: jen dny, součty, hodiny a otevřené účty (bez rozpisu po produktech a poznámek) — snese až 400 dní
  // (roční graf); plný pohled zůstává na tři měsíce.
  const lite = sp.get('lite') === '1';
  // `heat=1` (kolo 8, R8-4): k hodinám i teplotní mapa den v týdnu × hodina (tržba, účtenky, dny
  // s prodejem a průměrný počet lidí na směně z rozvrhu) — widget Kdy se prodává. Jen na vyžádání,
  // ať běžný dotaz nenese 168 buněk navíc.
  const chceHeat = sp.get('heat') === '1';
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  if (!Number.isFinite(span) || span > (lite ? 400 : 92)) {
    return NextResponse.json({ error: lite ? 'Nejvýš 400 dní najednou.' : 'Nejvýš tři měsíce najednou.' }, { status: 400 });
  }

  const { conn, ma } = await pripojeniTrzeb(teamId);
  if (!ma) return NextResponse.json({ connected: false });

  const days = new Map<string, DayRow>();
  const blank = (day: string): DayRow => ({
    day, bills: 0, cash: 0, card: 0, other: 0, total: 0,
    tips: 0, tipsCash: 0, tipsCard: 0, discounts: 0,
    refundCount: 0, refundTotal: 0, persons: 0,
  });

  let byPerson = new Map<string, { total: number; bills: number }>();
  const openList: { id: string; desk: string | null; since: string; total: number; persons: number | null; who: string | null; day: string }[] = [];
  // Otevřené účty v období: kolik jich je, na kolik se vyšplhaly a které to jsou (nejstarší první).
  const sestavOtevrene = () => {
    const items = [...openList].sort((a, b) => a.since.localeCompare(b.since));
    const byDay: Record<string, { count: number; total: number }> = {};
    for (const o of items) { const d = byDay[o.day] ?? { count: 0, total: 0 }; d.count += 1; d.total += o.total; byDay[o.day] = d; }
    return {
      count: items.length,
      total: Math.round(items.reduce((s2, o) => s2 + o.total, 0)),
      oldestSince: items[0]?.since ?? null,
      byDay,
      items: items.slice(0, 40).map(o => ({ id: o.id, desk: o.desk, since: o.since, total: o.total, persons: o.persons, who: o.who, day: o.day })),
    };
  };
  const hours = new Array(24).fill(0);
  // Teplotní mapa: [den v týdnu, pondělí = 0][hodina] → tržba a účtenky; dny s prodejem po dnech v týdnu.
  const heat = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ trzba: 0, ucty: 0 })));
  const dnyRadku = Array.from({ length: 7 }, () => new Set<string>());
  const denVTydnu = (day: string) => (new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7;

  // Účtenky ze zrcadla — pokladna se tu už nevolá. Když zrcadlo období
  // nepokrývá (starší než první synchronizace), řekne se to místo nul.
  const methodsTotal: Record<string, number> = {};
  // Storna (kolo 81): smazané účty v období — počet a částka zvlášť, smazaný účet bez položek má 0.
  // Do ostatních součtů (tržba, hodiny, lidé) dál nejdou — `continue` zůstává.
  let voidCount = 0, voidTotal = 0;
  let covered = true;
  try {
    covered = await mirrorCovers(teamId, from);
    for (const b of await billsOfDays(teamId, from, to)) {
      if (b.deleted) { voidCount++; voidTotal += b.finalPrice; continue; }
      const day = b.day;
      const row = days.get(day) ?? blank(day);
      const price = b.finalPrice;
      // Otevřený účet = ještě nezaplacený (bez `paid_at`) a nevyúčtovaný (bez fiskalizace) a s částkou. Je to
      // rozpracovaná tržba, ne tržba: do součtů nepatří (dřív se počítal, jako by už byl zaplacený), ukazuje se zvlášť.
      // Účet bez `paid_at`, který už je fiskalizovaný, je uzavřený a počítá se jako dřív.
      if (jeOtevrenyUcet(b)) {
        openList.push({
          id: b.billId, desk: b.deskId, since: b.createdAt, total: price, persons: b.personCount, who: b.createdByName ?? null, day,
        });
        continue;
      }
      if (b.refunded) {
        row.refundCount++; row.refundTotal += price;
        days.set(day, row);
        continue;
      }
      // Vrácení z Terminálu: záporná účtenka v den vrácení. Tržbu snižuje a vykáže se jako vrácení; počet účtů a hodiny se nemění.
      if (jeVraceniTerminalu(b)) {
        row.refundCount++; row.refundTotal += -price;
        row.total += price; row.tips += b.tips;
        row.cash += b.buckets.cash; row.card += b.buckets.card; row.other += b.buckets.other;
        for (const [m, v] of Object.entries(b.buckets.methods)) methodsTotal[m] = (methodsTotal[m] ?? 0) + v;
        days.set(day, row);
        continue;
      }
      row.bills++;
      row.total += price;
      row.tips += b.tips;
      row.cash += b.buckets.cash; row.card += b.buckets.card; row.other += b.buckets.other;
      if (b.buckets.cash >= b.buckets.card) row.tipsCash += b.tips; else row.tipsCard += b.tips;
      for (const [m, v] of Object.entries(b.buckets.methods)) methodsTotal[m] = (methodsTotal[m] ?? 0) + v;
      row.discounts += b.discount;
      if (b.personCount) row.persons += b.personCount;
      days.set(day, row);

      // Hodina podle pražských hodin na zdi — getHours() by na serveru dalo UTC.
      const when = new Date(b.paidAt ?? b.createdAt);
      const localH = pragueHourOf(when);
      if (localH != null) hours[localH] += price;
      if (chceHeat && localH != null) {
        const wd = denVTydnu(day);
        heat[wd][localH].trzba += price; heat[wd][localH].ucty += 1;
        dnyRadku[wd].add(day);
      }

      const who = b.paidByName ?? b.createdByName;
      if (who) {
        const cur = byPerson.get(who) ?? { total: 0, bills: 0 };
        cur.total += price; cur.bills++;
        byPerson.set(who, cur);
      }
    }
  } catch {
    return NextResponse.json({ connected: true, error: 'Zrcadlo pokladny není připravené — spusť migraci a synchronizaci v Nastavení → Pokladna.' }, { status: 502 });
  }

  // Teplotní mapa (kolo 8): průměrný počet lidí na směně v buňce z rozvrhu — stejná smyčka jako obsazení
  // v /api/pos/insights (směna 18:00–02:00 se počítá i po půlnoci, nedokončená „auto" směna ne).
  let heatOut: { trzba: number; ucty: number; dni: number; lidi: number | null }[][] | null = null;
  if (chceHeat) {
    const lidi = Array.from({ length: 7 }, () => new Array(24).fill(0));
    let rozvrh = false;
    try {
      const shifts = await sql`
        SELECT s.date, s.start_time, s.end_time FROM shifts s
        WHERE s.team_id = ${teamId} AND s.date >= ${dayPlus(from, -1)} AND s.date <= ${to}`;
      rozvrh = true;
      for (const sh of shifts as any[]) {
        const st = String(sh.start_time ?? '').slice(0, 5), en = String(sh.end_time ?? '').slice(0, 5);
        if (!/^\d{2}:\d{2}$/.test(st) || !/^\d{2}:\d{2}$/.test(en) || en === st) continue;
        const h0 = parseInt(st.slice(0, 2), 10), h1 = parseInt(en.slice(0, 2), 10);
        const span = en < st ? (24 - h0) + h1 : h1 - h0;
        for (let k = 0; k < span && k < 24; k++) {
          const h = (h0 + k) % 24;
          const day = h0 + k >= 24 ? dayPlus(String(sh.date), 1) : String(sh.date);
          if (day < from || day > to) continue;
          lidi[denVTydnu(day)][h] += 1;
        }
      }
    } catch { /* bez rozvrhu se lidé neukážou */ }
    heatOut = heat.map((radek, wd) => radek.map((c, h) => ({
      trzba: Math.round(c.trzba), ucty: c.ucty, dni: dnyRadku[wd].size,
      lidi: rozvrh && dnyRadku[wd].size > 0 ? Math.round((lidi[wd][h] / dnyRadku[wd].size) * 10) / 10 : null,
    })));
  }

  // Odlehčený pohled (grafy v čase): dny a součty, bez rozpisu po produktech, bez poznámek a bez uzávěrek.
  if (lite) {
    const dl = Array.from(days.values()).sort((a, b) => a.day.localeCompare(b.day));
    const sm = <K extends keyof DayRow>(k: K) => dl.reduce((t, d) => t + (d[k] as number), 0);
    return NextResponse.json({
      connected: true, from, to, today, placeName: conn?.placeName ?? null, lastSyncAt: null,
      totals: { bills: sm('bills'), total: sm('total'), cash: sm('cash'), card: sm('card'), other: sm('other'), tips: sm('tips'), tipsCash: sm('tipsCash'), tipsCard: sm('tipsCard'),
        discounts: sm('discounts'), refundCount: sm('refundCount'), refundTotal: sm('refundTotal'), voidCount, voidTotal: Math.round(voidTotal), methods: [], avgBill: sm('bills') > 0 ? Math.round(sm('total') / sm('bills')) : 0, soldQty: 0, productRevenue: 0 },
      days: dl.map(d => ({ ...d, closings: 0, declared: null, diff: null })),
      hours, heat: heatOut, byPerson: [], items: [], notes: [], note: '', open: sestavOtevrene(),
    });
  }

  // ---- co se prodalo, po produktech (z položek účtenek v zrcadle) ----
  let sales: SoldLine[] = [];
  let itemsPending = 0;
  try {
    sales = await soldLines(teamId, from, to);
    const [pend] = await sql`
      SELECT COUNT(*)::int AS n FROM pos_bills
      WHERE team_id = ${teamId} AND day >= ${from} AND day <= ${to} AND deleted = FALSE AND items_synced = FALSE`;
    itemsPending = Number(pend?.n) || 0;
  } catch { /* tabulka ještě není — zůstane prázdné */ }

  const priceById = await productsFromMirror(teamId);
  const menuError: string | null = priceById.size === 0 ? 'Katalog z pokladny se ještě nesynchronizoval — u položek zatím chybí ceny.' : null;

  const noPrice: string[] = [];
  const items = sales.map(s => {
    const menu = priceById.get(s.productId);
    const qty = s.qty;
    // Skutečná cena z účtenky má přednost; ceníková jen když na řádku chybí.
    const price = s.hasPrice && qty > 0 ? Math.round((s.revenue / qty) * 100) / 100 : (menu?.price ?? null);
    if (price == null) noPrice.push(menu?.name ?? s.name ?? s.productId);
    return {
      productId: s.productId,
      name: menu?.name ?? s.name ?? s.productId,
      category: menu?.category ?? null,
      qty,
      price,
      revenue: s.hasPrice ? s.revenue : (price != null ? Math.round(price * qty) : null),
    };
  }).sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0));

  // ---- uzávěrky za stejné období ----
  let closingRows: any[] = [];
  try {
    closingRows = await sql`
      SELECT COALESCE(cc.shift_date, cc.date) AS day,
             SUM(COALESCE(cc.cash_revenue, 0))::int AS cash,
             SUM(COALESCE(cc.card_revenue, 0))::int AS card,
             COUNT(*)::int AS n
      FROM cash_closings cc
      WHERE cc.team_id = ${teamId} AND cc.covered_by IS NULL AND cc.event_id IS NULL
        AND COALESCE(cc.shift_date, cc.date) >= ${from}
        AND COALESCE(cc.shift_date, cc.date) <= ${to}
      GROUP BY 1`;
  } catch { /* bez uzávěrek se prostě neporovná */ }
  const closingByDay = new Map(closingRows.map((c: any) => [String(c.day), c]));

  // ---- jak čerstvá data máme ----
  let lastSyncAt: string | null = null;
  let recordedDays = 0;
  try {
    const [c] = await sql`SELECT last_sync_at FROM pos_connections WHERE team_id = ${teamId}`;
    lastSyncAt = c?.last_sync_at ?? null;
    recordedDays = await soldDays(teamId, from, to);
  } catch { /* volitelné */ }

  const list = Array.from(days.values()).sort((a, b) => a.day.localeCompare(b.day));
  const sum = <K extends keyof DayRow>(k: K) => list.reduce((s, d) => s + (d[k] as number), 0);
  const posTotal = sum('total');
  const productRevenue = items.reduce((s, i) => s + (i.revenue ?? 0), 0);
  const soldQty = items.reduce((s, i) => s + i.qty, 0);

  // ---- proč to nesedí ----
  const notes: { tone: 'good' | 'warn' | 'info'; title: string; text: string }[] = [];
  const gap = posTotal - productRevenue;
  const expectedDays = span + 1;

  if (items.length === 0 && posTotal > 0) {
    notes.push({
      tone: itemsPending > 0 ? 'info' : 'warn',
      title: itemsPending > 0 ? `Položky ${itemsPending} účtenek se ještě stahují` : 'Rozpis po produktech chybí',
      text: itemsPending > 0
        ? 'Účtenky už tu jsou, jejich položky pokladna posílá po jedné — za chvíli se rozpis doplní sám.'
        : 'Účtenky pokladna vrátila, ale bez položek. Zkus Synchronizovat teď v Nastavení → Pokladna; do té doby jsou dole jen peníze, ne položky.',
    });
  } else if (itemsPending > 0 && posTotal > 0) {
    notes.push({
      tone: 'info',
      title: `Položky ${itemsPending} účtenek se ještě stahují`,
      text: 'Rozpis po produktech se doplní sám, jak pokladna položky pošle.',
    });
  }

  if (noPrice.length) {
    const uniq = Array.from(new Set(noPrice));
    notes.push({
      tone: 'info',
      title: `${uniq.length} položek nemá v menu cenu`,
      text: `Do součtu po produktech se nezapočítaly (${uniq.slice(0, 4).join(', ')}${uniq.length > 4 ? ' a další' : ''}). Peníze nahoře jsou z účtenek, takže platí i tak.`,
    });
  }

  if (items.length > 0 && Math.abs(gap) > Math.max(mena.prah(50), posTotal * 0.02)) {
    notes.push({
      tone: 'info',
      title: `Rozpis po produktech je o ${mena.money(Math.abs(gap))} ${gap > 0 ? 'nižší' : 'vyšší'}`,
      text: gap > 0
        ? 'Rozdíl dělají položky bez ceny v menu, slevy na účtence a spropitné — účtenka je vždycky ta hlavní pravda.'
        : 'Ceníková cena je vyšší než co se opravdu vybralo — obvykle slevy nebo ruční úprava ceny na účtence.',
    });
  }

  const refunds = sum('refundTotal');
  if (refunds > 0) {
    notes.push({
      tone: 'warn',
      title: `Refundace ${mena.money(refunds)}`,
      text: `${sum('refundCount')}× vrácená účtenka. Do tržby se nepočítá; stojí za to vědět, co se vracelo.`,
    });
  }


  if (!covered) {
    notes.push({
      tone: 'info',
      title: 'Začátek období je před první synchronizací',
      text: 'Zrcadlo pokladny nemá účtenky tak daleko zpátky. V Nastavení → Pokladna jde načíst historii (třeba 180 dní).',
    });
  }
  if (posTotal === 0 && sum('refundCount') === 0) {
    // Ticho není odpověď: nula může znamenat zavřeno, ještě neotevřeno, nebo
    // že se markuje jinam. Řekneme, co z toho víme.
    const isToday = from === today && to === today;
    notes.push({
      tone: 'info',
      title: isToday ? 'Dnes zatím žádná účtenka' : 'V tomhle období nic neprošlo pokladnou',
      text: isToday
        ? 'Pokladna odpověděla, jen zatím nemá co poslat. Až padne první účtenka, čísla naskočí sama.'
        : 'Pokladna za tyhle dny nevrátila žádnou účtenku — buď bylo zavřeno, nebo se markovalo na jiné provozovně.',
    });
  } else if (!notes.length) {
    notes.push({
      tone: 'good',
      title: 'Data sedí',
      text: 'Peníze z účtenek i rozpis po produktech odpovídají. Žádné refundace, žádná chybějící cena.',
    });
  }

  return NextResponse.json({
    connected: true,
    from, to, today,
    placeName: conn?.placeName ?? null,
    menuError,
    lastSyncAt,
    totals: {
      bills: sum('bills'),
      total: posTotal,
      cash: sum('cash'),
      card: sum('card'),
      other: sum('other'),
      tips: sum('tips'),
      tipsCash: sum('tipsCash'),
      tipsCard: sum('tipsCard'),
      discounts: sum('discounts'),
      refundCount: sum('refundCount'),
      refundTotal: refunds,
      voidCount,
      voidTotal: Math.round(voidTotal),
      methods: Object.entries(methodsTotal).map(([id, amount]) => ({ id, label: paymentLabel(id), amount: Math.round(amount) }))
        .sort((a, b) => b.amount - a.amount),
      avgBill: sum('bills') > 0 ? Math.round(posTotal / sum('bills')) : 0,
      soldQty,
      productRevenue,
    },
    days: list.map(d => {
      const cl = closingByDay.get(d.day);
      const declared = cl ? Number(cl.cash) + Number(cl.card) : null;
      return {
        ...d,
        closings: cl ? Number(cl.n) : 0,
        declared,
        diff: declared != null ? declared - d.total : null,
      };
    }),
    hours,
    heat: heatOut,
    open: sestavOtevrene(),
    byPerson: poLidech
      ? Array.from(byPerson.entries())
        .map(([name, v]) => ({ name, ...v }))
        .sort((a, b) => b.total - a.total).slice(0, 10)
      : [],
    items: items.slice(0, 100),
    notes,
    note: `Účtenky vystavené do ${NIGHT_CUTOFF_HOUR}:00 patří k předchozímu dni.`,
  });
}
