// Finance: where the money goes. One month of truth for the employer —
// revenue from closings, every expense the app knows about (receipts, cash
// movements, supplier orders, daily payouts), computed wages, and rule-based
// advice built from the numbers the app already collects.
//
// Kolo 8 (R8-4): místo jednoho měsíce libovolný rozsah měsíců (`?from=RRRR-MM&to=RRRR-MM`,
// strop 24; `?month=` dál funguje jako rozsah o jednom měsíci). Každý dotaz bere celý rozsah
// najednou (od prvního dne `from` do prvního dne po `to`), ne měsíc po měsíci — čtvrtletí
// je pořád jedna sada dotazů. Pevné náklady se násobí počtem měsíců; srovnání
// (`prevRevenue`) je proti stejně dlouhému rozsahu bezprostředně před tímhle.

import { NextRequest, NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { neon } from '@neondatabase/serverless';
import { cashDifference, normalizeMovements } from '@/lib/closing';
import { pragueToday, pragueDaySafe } from '@/lib/pragueTime';
import { countsTowardWages } from '@/lib/wages';
import { mzdyPodnikuZaObdobi } from '@/lib/mzdyObdobiDb';
import { menaPodniku } from '@/lib/menaPodniku';
import { hodnotaZasobTymu } from '@/lib/hodnotaZasobDb';
import type { PolozkaUctenky } from '@/lib/uctenkyPolozky';
import { polozkyUctenek } from '@/lib/uctenkyPolozkyDb';
import { normName } from '@/lib/menuPos';
import {
  cistyVysledek, jeKategorieUctenky, pevneNakladyZDb, soucetPevnychNakladu, type KategorieUctenky, type PolozkaObjednavky,
} from '@/lib/financeWidgety';

export const dynamic = 'force-dynamic';

const sql = neon(process.env.DATABASE_URL!);

const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const WEEKDAYS = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];

/** Uzávěrky od prvního dne měsíce `od` do posledního dne měsíce `doM` (oba „RRRR-MM"). */
async function closingsRozsahu(teamId: number, od: string, doM: string) {
  try {
    return await sql`
      SELECT cc.*, ev.title AS event_title
      FROM cash_closings cc LEFT JOIN events ev ON ev.id = cc.event_id
      WHERE cc.team_id = ${teamId}
        AND COALESCE(cc.shift_date, cc.date) >= ${od + '-01'}
        AND COALESCE(cc.shift_date, cc.date) <= ${doM + '-31'}`;
  } catch {
    return await sql`
      SELECT cc.* FROM cash_closings cc
      WHERE cc.team_id = ${teamId} AND cc.date >= ${od + '-01'} AND cc.date <= ${doM + '-31'}`;
  }
}

/** Měsíc posunutý o `o` měsíců („RRRR-MM"). */
function posunMesic(mesic: string, o: number): string {
  const [y, m] = mesic.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + o, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Kolik měsíců je od `od` do `doM` včetně. */
const pocetMesicu = (od: string, doM: string) => {
  const [y1, m1] = od.split('-').map(Number); const [y2, m2] = doM.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + 1;
};

const MAX_MESICU = 24;

export async function GET(req: NextRequest) {
  // Kolo 67: finance podle oprávnění, podnik z databáze. Mzdy jsou zvlášť
  // (finance.mzdy) — role může vidět tržby a výdaje, a přitom ne, kolik kdo
  // bere. Vedení má obojí, jeho odpověď je stejná jako dřív.
  const c = await pozaduj('finance.zobrazit');
  if (jeOdpoved(c)) return c;
  const u = { team_id: c.teamId };
  // Texty rad ukazují částky v měně podniku, ne natvrdo v korunách.
  const mena = await menaPodniku(c.teamId);
  const mzdy = c.role.opravneni.has('finance.mzdy');
  const { searchParams } = new URL(req.url);
  const month = searchParams.get('from') ?? searchParams.get('month') ?? pragueToday().slice(0, 7);
  const doM = searchParams.get('to') ?? month;
  if (!/^\d{4}-\d{2}$/.test(month) || !/^\d{4}-\d{2}$/.test(doM)) return NextResponse.json({ error: 'Neplatný měsíc' }, { status: 400 });
  if (doM < month) return NextResponse.json({ error: 'Období je obráceně' }, { status: 400 });
  const mesicu = pocetMesicu(month, doM);
  if (mesicu > MAX_MESICU) return NextResponse.json({ error: `Nejvýš ${MAX_MESICU} měsíců najednou.` }, { status: 400 });
  // Srovnání: stejně dlouhý rozsah bezprostředně před tímhle (u jednoho měsíce minulý měsíc).
  const prevMonth = posunMesic(month, -mesicu);
  const prevDo = posunMesic(month, -1);
  /** První den měsíce po konci rozsahu — horní mez „< …" pro všechny dotazy. */
  const dalsiMesic = `${posunMesic(doM, 1)}-01`;
  const jedenMesic = mesicu === 1;

  // ---- Revenue: closings are the source of truth. Stubs (covered coworkers)
  // carry no revenue of their own; event closings count and stay labelled. ----
  const closings = await closingsRozsahu(u.team_id, month, doM);
  const real = (closings as any[]).filter((c) => !c.covered_by);
  let cash = 0, card = 0, tips = 0, diffSum = 0, diffAbs = 0;
  const byWeekday = new Map<number, { total: number; n: number }>();
  for (const c of real) {
    cash += num(c.cash_revenue); card += num(c.card_revenue); tips += num(c.tips);
    const diff = cashDifference({
      opening_cash: num(c.opening_cash), cash_revenue: num(c.cash_revenue),
      expenses: num(c.expenses), cash_removed: num(c.cash_removed),
      self_payout: num(c.self_payout), closing_cash: num(c.closing_cash),
      tips: num(c.tips), payout_from_register: c.payout_from_register ?? null,
      tips_in_drawer: c.tips_in_drawer ?? null, tips_card: num(c.tips_card),
    });
    diffSum += diff; diffAbs += Math.abs(diff);
    const day = String(c.shift_date ?? c.date);
    const wd = new Date(day + 'T12:00:00').getDay();
    const slot = byWeekday.get(wd) ?? { total: 0, n: 0 };
    slot.total += num(c.cash_revenue) + num(c.card_revenue); slot.n += 1;
    byWeekday.set(wd, slot);
  }
  const revenue = cash + card;

  const prevClosings = await closingsRozsahu(u.team_id, prevMonth, prevDo);
  const prevRevenue = (prevClosings as any[])
    .filter((c) => !c.covered_by)
    .reduce((s, c) => s + num(c.cash_revenue) + num(c.card_revenue), 0);

  // ---- The ledger: every outgoing crown the app knows about. ----
  type Row = {
    date: string; kind: string; label: string; amount: number;
    receiptId?: number; photoUrl?: string | null; note?: string | null;
    // Kolo 81: kategorie účtenky, detail objednávky a dodavatel pro seskupení v knize výdajů.
    category?: KategorieUctenky | null;
    orderId?: number; items?: PolozkaObjednavky[]; orderedBy?: string | null;
    supplier?: string | null;
    receiptItems?: PolozkaUctenky[]; toStock?: boolean;
  };
  const ledger: Row[] = [];
  // Jméno dodavatele očištěné pro seskupení („MAKRO" = „Makro"); prázdné = bez dodavatele.
  const dodavatel = (v: unknown): string | null => (normName(v) ? String(v).trim() : null);

  // Receipts (purchases on the go). Měsíc podle data nákupu, když ho účtenka má
  // (kolo 81): účtenka za zářijový nákup nafocená 1. října patří do září.
  let receiptRows: any[] = [];
  try {
    receiptRows = await sql`
      SELECT id, photo_url, supplier, amount, note, created_at, purchase_date, category,
             (to_jsonb(receipts)->>'to_stock')::boolean AS to_stock FROM receipts
      WHERE team_id = ${u.team_id}
        AND COALESCE(purchase_date, to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD')) >= ${month + '-01'}
        AND COALESCE(purchase_date, to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD')) < ${dalsiMesic}`;
  } catch {
    // Před migrací sloupců (purchase_date, category) jako dřív: podle dne nafocení.
    try {
      receiptRows = await sql`
        SELECT id, photo_url, supplier, amount, note, created_at FROM receipts
        WHERE team_id = ${u.team_id}
          AND ((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') >= ${month + '-01'}::timestamp
          AND ((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') < ${dalsiMesic}::timestamp`;
    } catch { /* not migrated */ }
  }
  const polozkyUct = await polozkyUctenek(u.team_id, receiptRows.map(r => Number(r.id)));
  for (const r of receiptRows) {
    ledger.push({
      date: typeof r.purchase_date === 'string' && r.purchase_date ? r.purchase_date : pragueDaySafe(r.created_at), kind: 'receipt',
      // Bez dodavatele je `supplier` null a rozhraní místo tohohle českého textu ukáže „Účtenka" ve svém jazyce (N47).
      label: r.supplier || 'Účtenka', amount: num(r.amount),
      receiptId: r.id, photoUrl: r.photo_url ?? null, note: r.note ?? null,
      category: jeKategorieUctenky(r.category) ? r.category : null,
      supplier: dodavatel(r.supplier),
      receiptItems: polozkyUct.get(Number(r.id)) ?? [], toStock: r.to_stock === true,
    });
  }

  // Cash movements + aggregates from closings.
  for (const c of real) {
    const day = String(c.shift_date ?? c.date);
    const movements = normalizeMovements(c.movements);
    const evSuffix = c.event_title ? ` (akce ${c.event_title})` : '';
    if (movements.length) {
      for (const mv of movements) {
        if (mv.kind === 'deposit') continue;
        ledger.push({
          date: day,
          kind: mv.kind === 'payout' ? 'wage' : mv.kind === 'removal' ? 'removal' : 'expense',
          label: (mv.note || (mv.kind === 'payout' ? 'Výplata z kasy' : mv.kind === 'removal' ? 'Odloženo ven' : 'Výdaj z kasy')) + evSuffix,
          amount: mv.amount,
        });
      }
    } else {
      if (num(c.expenses) > 0) ledger.push({ date: day, kind: 'expense', label: 'Výdaje z kasy' + evSuffix, amount: num(c.expenses) });
      if (num(c.self_payout) > 0) ledger.push({ date: day, kind: 'wage', label: 'Denní výplata' + evSuffix, amount: num(c.self_payout) });
    }
  }
  // Covered coworkers' daily payouts live on stub rows.
  for (const c of (closings as any[]).filter((x) => x.covered_by)) {
    if (num(c.self_payout) > 0) {
      ledger.push({ date: String(c.shift_date ?? c.date), kind: 'wage', label: 'Denní výplata (kolega)', amount: num(c.self_payout) });
    }
  }

  // Supplier orders with a price. Kolo 81: i položky a kdo objednal — kniha výdajů
  // objednávku rozklikne, nejen ukáže částku.
  try {
    const orders = await sql`
      SELECT o.id, o.supplier, o.total_cost, o.received_at, o.created_at, o.items, us.name AS ordered_by
      FROM orders o LEFT JOIN users us ON us.id = o.created_by
      WHERE o.team_id = ${u.team_id} AND o.total_cost IS NOT NULL AND o.total_cost > 0
        AND ((COALESCE(o.received_at, o.created_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') >= ${month + '-01'}::timestamp
        AND ((COALESCE(o.received_at, o.created_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') < ${dalsiMesic}::timestamp`;
    for (const o of orders as any[]) {
      const items: PolozkaObjednavky[] = (Array.isArray(o.items) ? o.items : [])
        .filter((i: any) => i && typeof i.name === 'string')
        .map((i: any) => ({ name: String(i.name), qty: num(i.qty), unit: typeof i.unit === 'string' ? i.unit : '' }));
      ledger.push({
        date: pragueDaySafe(o.received_at ?? o.created_at), kind: 'order',
        label: `Objednávka — ${o.supplier ?? 'dodavatel'}`, amount: num(o.total_cost),
        orderId: Number(o.id), items, orderedBy: o.ordered_by ?? null, supplier: dodavatel(o.supplier),
      });
    }
  } catch { /* ignore */ }

  // ---- Akce: ruční náklady do výdajů ----------------------------------------
  // events.costs se dosud počítaly jen uvnitř Akcí. Nákup na akci je ale
  // výdaj jako každý jiný, takže patří do přehledu peněz.
  let eventsRevenue = 0, eventsWithClosing = 0, eventsRevenueNoClosing = 0;
  try {
    const evs = await sql`
      SELECT id, title, date, revenue, costs, (SELECT COUNT(*)::int FROM cash_closings cc WHERE cc.event_id = events.id) AS closings
      FROM events
      WHERE team_id = ${u.team_id} AND date >= ${month + '-01'} AND date < ${dalsiMesic}
        AND status <> 'cancelled'`;
    for (const e of evs as any[]) {
      if (num(e.costs) > 0) ledger.push({ date: String(e.date), kind: 'expense', label: `Náklady akce — ${e.title}`, amount: num(e.costs) });
      if (num(e.revenue) > 0) {
        eventsRevenue += num(e.revenue);
        // Akce s uzávěrkou už má tržbu v `revenue` (přes uzávěrku). Akce bez
        // uzávěrky ji má jen tady — a její náklady se výš odečítají z hrubého
        // zisku, takže bez připočtení tržby by zisk trestal náklady bez výnosu.
        if (Number(e.closings) > 0) eventsWithClosing++;
        else eventsRevenueNoClosing += num(e.revenue);
      }
    }
  } catch { /* akce nemusí existovat */ }

  // ---- Hostovská strana: objednávky od stolu ---------------------------------
  // Objednávka, která nedotekla do pokladny (nespárovaný stůl nebo položka bez
  // produktu), není v tržbě z uzávěrek. Vedení to má vidět, ne hádat.
  let guest = { orders: 0, total: 0, offPos: 0, offPosTotal: 0, members: 0, newMembers: 0, couponsRedeemed: 0 };
  try {
    const [go] = await sql`
      SELECT COUNT(*)::int AS n, COALESCE(SUM(total), 0)::int AS total,
             COUNT(*) FILTER (WHERE storyous_order_id IS NULL)::int AS off_n,
             COALESCE(SUM(total) FILTER (WHERE storyous_order_id IS NULL), 0)::int AS off_total
      FROM client_orders
      WHERE team_id = ${u.team_id} AND status = 'done'
        AND ((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') >= ${month + '-01'}::timestamp AND ((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') < ${dalsiMesic}::timestamp` as any[];
    const [gm] = await sql`
      SELECT COUNT(*)::int AS members,
             COUNT(*) FILTER (WHERE ((joined_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') >= ${month + '-01'}::timestamp AND ((joined_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') < ${dalsiMesic}::timestamp)::int AS new_members
      FROM client_memberships WHERE team_id = ${u.team_id}` as any[];
    const [gc] = await sql`
      SELECT COUNT(*)::int AS n FROM client_coupon_claims
      WHERE team_id = ${u.team_id} AND ((redeemed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') >= ${month + '-01'}::timestamp AND ((redeemed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') < ${dalsiMesic}::timestamp` as any[];
    guest = {
      orders: Number(go?.n) || 0, total: Number(go?.total) || 0,
      offPos: Number(go?.off_n) || 0, offPosTotal: Number(go?.off_total) || 0,
      members: Number(gm?.members) || 0, newMembers: Number(gm?.new_members) || 0,
      couponsRedeemed: Number(gc?.n) || 0,
    };
  } catch { /* hostovská část nemusí být zapnutá */ }

  ledger.sort((a, b) => b.date.localeCompare(a.date));

  // ---- Wages from attendance × hourly rates (the payroll view of labour). ----
  // Kolo 8 (R8-4): k částce i odpracované hodiny (tržba na hodinu práce — SPLH jako Toast
  // a 7shifts) za tento i minulý měsíc a po dnech v týdnu. Hodiny jen ze záznamů, které
  // se počítají do mezd (lib/wages): zapomenuté odpíchnutí není osm hodin práce.
  let wagesWorked = 0, wagesHours = 0, prevWagesHours = 0;
  const hoursByWeekday = new Array(7).fill(0);
  if (mzdy) try {
    // Sazba z členství v podniku ZÁZNAMU, ne ze zrcadla (kolo 62): člen
    // přepnutý jinam by měl mzdu z cizí sazby nebo 0. Stejný výraz jako
    // Přehled organizace, ať dají totéž číslo.
    const nactiZaznamy = (odMesice: string, doMesice: string) => sql`
      SELECT te.clock_in, te.clock_out,
             to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') AS den,
             CASE WHEN m.user_id IS NOT NULL THEN COALESCE(m.hourly_rate, 0)
                  WHEN us.team_id = te.team_id THEN COALESCE(us.hourly_rate, 0) ELSE 0 END AS hourly_rate
      FROM time_entries te
      JOIN users us ON us.id = te.employee_id
      LEFT JOIN team_members m ON m.user_id = te.employee_id AND m.team_id = te.team_id
      WHERE te.team_id = ${u.team_id} AND te.clock_out IS NOT NULL
        AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM') >= ${odMesice}
        AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM') <= ${doMesice}`;
    const entries = await nactiZaznamy(month, doM);
    const radky = (entries as any[]).map(e => ({
      ms: new Date(e.clock_out).getTime() - new Date(e.clock_in).getTime(),
      rate: num(e.hourly_rate), den: String(e.den),
    }));
    // Jedno číslo pro celou aplikaci: stejná funkce jako Mzdy za období a Souhrn hodin v Docházce,
    // tedy včetně příplatků (víkend, noc, svátek) a prémií a srážek. Dřív tu byly jen hodiny × sazba
    // a Finance ukazovaly za stejný měsíc míň než Docházka.
    wagesWorked = (await mzdyPodnikuZaObdobi(u.team_id, `${month}-01`, `${doM}-31`)).celkem;
    for (const r of radky) {
      if (!countsTowardWages(r.ms, r.rate)) continue;
      const h = r.ms / 3600000;
      wagesHours += h;
      hoursByWeekday[(new Date(r.den + 'T12:00:00Z').getUTCDay() + 6) % 7] += h;
    }
    const prevEntries = await nactiZaznamy(prevMonth, prevDo);
    for (const e of prevEntries as any[]) {
      const ms = new Date(e.clock_out).getTime() - new Date(e.clock_in).getTime();
      if (countsTowardWages(ms, num(e.hourly_rate))) prevWagesHours += ms / 3600000;
    }
  } catch { /* ignore */ }
  // Dny v týdnu (pondělí = 0): tržba z uzávěrek, počet dní s uzávěrkou a odpracované hodiny — widget z toho spočítá Kč/h.
  const weekdays = Array.from({ length: 7 }, (_, i) => {
    const wd = byWeekday.get((i + 1) % 7) ?? { total: 0, n: 0 };
    return { wd: i, revenue: wd.total, days: wd.n, hours: Math.round(hoursByWeekday[i] * 10) / 10 };
  });

  const spent = (kind: string) => ledger.filter((r) => r.kind === kind).reduce((s, r) => s + r.amount, 0);
  const purchases = spent('receipt') + spent('order') + spent('expense');
  // Bez finance.mzdy se mzdové řádky knihy (denní výplaty) nepošlou vůbec
  // a součty mezd jsou nula — odečtem hrubého výsledku od tržeb by šly
  // dopočítat. `mzdySkryte` říká rozhraní, že nula neznamená „nic".
  if (!mzdy) for (let i = ledger.length - 1; i >= 0; i--) if (ledger[i].kind === 'wage') ledger.splice(i, 1);
  const wagesCash = spent('wage');
  const totalOut = purchases + wagesCash;

  // ---- Stock value: money sitting on the shelves. ----
  let stockValue = 0; let stockTop: { name: string; value: number }[] = [];
  try {
    // Jedna funkce pro Finance, Sklad i rady (lib/hodnotaZasobDb → hodnotaZasob).
    // N8 (kolo 69): pět nejdražších položek jde i do odpovědi, ať si widget Hodnota
    // zásob nepočítá znovu jinak — dvě čísla za totéž.
    const h = await hodnotaZasobTymu(u.team_id);
    if (h) {
      stockValue = h.hodnota;
      stockTop = h.top.map(x => ({ name: x.nazev, value: x.hodnota }));
    }
  } catch { /* ignore */ }

  // ---- Advice, computed from the month's own numbers. ----
  const insights: { icon: string; title: string; text: string; tone: 'good' | 'warn' | 'info' }[] = [];
  if (prevRevenue > 0 && revenue > 0) {
    const pct = Math.round(((revenue - prevRevenue) / prevRevenue) * 100);
    insights.push({
      icon: 'trend', tone: pct >= 0 ? 'good' : 'warn',
      title: `Tržby ${pct >= 0 ? '+' : ''}${pct} % proti ${jedenMesic ? 'minulému měsíci' : 'předchozímu období'}`,
      text: pct >= 0
        ? 'Držíte růst — mrkni, který den táhne nejvíc, a zopakuj, co tam funguje.'
        : 'Pokles stojí za pozornost: srovnej slabé dny níže a zvaž akci nebo úpravu otevíracích hodin.',
    });
  }
  const laborBase = Math.max(wagesWorked, wagesCash);
  // Cíl podílu mezd podniku (kolo 69): posílá se i v souhrnu, aby widget Tržby vs. mzdy
  // nemusel kvůli jednomu číslu na /api/teams (to patří správě týmu a jiným oprávněním).
  let target: number | null = null;
  try {
    const [t] = await sql`SELECT labor_target_pct FROM teams WHERE id = ${u.team_id}`;
    target = t?.labor_target_pct != null && Number.isFinite(Number(t.labor_target_pct)) ? Number(t.labor_target_pct) : null;
  } catch { /* ignore */ }
  // Pevné náklady podniku (kolo 81): nájem, energie… Výsledek měsíce bez nich lhal —
  // kavárna s nájmem 40 000 byla „v plusu" i v měsíci, který ho nevydělal.
  let fixedCostsRows: ReturnType<typeof pevneNakladyZDb> = [];
  try {
    const [t] = await sql`SELECT fixed_costs FROM teams WHERE id = ${u.team_id}`;
    fixedCostsRows = pevneNakladyZDb(t?.fixed_costs);
  } catch { /* sloupec ještě není */ }
  // Pevné náklady jsou za měsíc — za čtvrtletí třikrát.
  const fixedCosts = soucetPevnychNakladu(fixedCostsRows) * mesicu;
  const fixedCostsSet = fixedCostsRows.length > 0;
  const gross = revenue + eventsRevenueNoClosing - purchases - Math.max(wagesCash, wagesWorked);
  const net = cistyVysledek(gross, fixedCosts);
  if (fixedCostsSet && net < 0) {
    insights.push({
      icon: 'warning', tone: 'warn',
      title: `Po nájmu a energiích je ${jedenMesic ? 'měsíc' : 'období'} ${mena.money(Math.abs(net))} v minusu`,
      text: `Pevné náklady dělají ${mena.money(fixedCosts)}${jedenMesic ? ' měsíčně' : ` za ${mesicu} měsíce`}. Hrubý výsledek je ${mena.money(gross)} — buď víc tržby, nebo levnější nákupy a kratší směny.`,
    });
  }
  if (revenue > 0 && laborBase > 0) {
    const share = Math.round((laborBase / revenue) * 100);
    const goal = target ?? 30;
    insights.push({
      icon: 'users', tone: share <= goal ? 'good' : 'warn',
      title: `Mzdy tvoří ${share} % tržeb${target != null ? ` (cíl ${goal} %)` : ''}`,
      text: share <= goal
        ? 'Podíl mezd je v pořádku.'
        : 'Podíl mezd je nad cílem — pomůže kratší překryv směn v slabých hodinách nebo víc směn v silných dnech.',
    });
  }
  const wk = Array.from(byWeekday.entries()).filter(([, v]) => v.n >= 2)
    .map(([wd, v]) => ({ wd, avg: v.total / v.n })).sort((a, b) => a.avg - b.avg);
  if (wk.length >= 3) {
    const worst = wk[0], best = wk[wk.length - 1];
    if (best.avg > 0 && worst.avg / best.avg < 0.6) {
      insights.push({
        icon: 'calendar', tone: 'info',
        title: `Nejslabší den je ${WEEKDAYS[worst.wd]} (Ø ${mena.money(worst.avg)})`,
        text: `Nejsilnější ${WEEKDAYS[best.wd]} dělá Ø ${mena.money(best.avg)}. Slabý den unese kratší směnu, akci nebo speciální nabídku.`,
      });
    }
  }
  if (diffAbs > mena.prah(200)) {
    insights.push({
      icon: 'warning', tone: 'warn',
      title: `Rozdíly v kase za ${jedenMesic ? 'měsíc' : 'období'}: ${diffSum >= 0 ? '+' : ''}${mena.money(diffSum)} (celkem ±${mena.money(diffAbs)})`,
      text: 'Projdi uzávěrky s rozdílem v Přehledech — nejčastěji jde o nezapsaný výdaj nebo rozměňování. Počítání bankovek v uzávěrce rozdíly srazí.',
    });
  }
  const supplierSums = new Map<string, number>();
  for (const r of ledger) if (r.kind === 'receipt' || r.kind === 'order') {
    supplierSums.set(r.label, (supplierSums.get(r.label) ?? 0) + r.amount);
  }
  const topSup = Array.from(supplierSums.entries()).sort((a, b) => b[1] - a[1])[0];
  if (topSup && purchases > 0 && topSup[1] / purchases > 0.5 && topSup[1] > mena.prah(1000)) {
    insights.push({
      icon: 'box', tone: 'info',
      title: `${Math.round((topSup[1] / purchases) * 100)} % nákupů jde přes „${topSup[0]}"`,
      text: 'U dominantního dodavatele se vyplatí vyjednat množstevní slevu — nebo aspoň jednou za čas porovnat ceny jinde.',
    });
  }
  if (revenue > 0 && card > 0) {
    const cardShare = Math.round((card / revenue) * 100);
    insights.push({
      icon: 'clipboard', tone: 'info',
      title: `${cardShare} % tržeb jde přes kartu`,
      text: cardShare > 60
        ? 'Vysoký podíl karet = poplatky. Zkontroluj sazbu u svého terminálu; u vysokých objemů jde často vyjednat nižší.'
        : 'Poměr hotovost/karta je zdravý.',
    });
  }
  if (stockValue > 0 && revenue > 0 && stockValue > revenue * 0.5) {
    insights.push({
      icon: 'box', tone: 'warn',
      title: `Ve skladu leží ${mena.money(stockValue)}`,
      text: `Nejvíc drží ${stockTop.slice(0, 3).map((i) => `${i.name} (${mena.money(i.value)})`).join(', ')}. Zvaž menší objednávky častěji — peníze ve skladu nevydělávají.`,
    });
  }
  if (tips > 0) {
    insights.push({
      icon: 'award', tone: 'good',
      title: `Spropitné za ${jedenMesic ? 'měsíc' : 'období'}: ${mena.money(tips)}`,
      text: 'Hezký signál spokojenosti hostů — propiš ho do odměn, ať ho tým vidí.',
    });
  }

  if (guest.offPos > 0) {
    insights.push({
      tone: 'warn', icon: 'warning',
      title: `${guest.offPos}× objednávka od stolu nedotekla do pokladny (${mena.money(guest.offPosTotal)})`,
      text: 'Tyhle tržby nejsou v uzávěrce ani v pokladně. Spáruj stoly s pokladnou a doplň produktům položky z kasy, jinak čísla nesedí.',
    });
  }
  if (eventsWithClosing > 0) {
    insights.push({
      tone: 'info', icon: 'calendarCheck',
      title: `${eventsWithClosing}× akce má vyplněnou tržbu i uzávěrku`,
      text: 'Tržba z uzávěrky je v přehledu; ruční výsledek u akce je jen pro ni. Ať nepočítáš totéž dvakrát, drž se jednoho zdroje.',
    });
  }
  if (guest.couponsRedeemed > 0) {
    insights.push({
      tone: 'info', icon: 'gift',
      title: `Uplatněno ${guest.couponsRedeemed} věrnostních kuponů`,
      text: 'Odměny se vydávají ze skladu, ale nemají vlastní náklad. Počítej s nimi při marži, nebo jim dej cenu v Menu.',
    });
  }

  return NextResponse.json({
    month, prevMonth,
    // Rozsah měsíců (kolo 8): u jednoho měsíce from = to = month; prevFrom–prevTo je srovnávané období.
    from: month, to: doM, months: mesicu, prevFrom: prevMonth, prevTo: prevDo,
    summary: {
      revenue, cash, card, tips,
      purchases, wagesCash, wagesWorked, totalOut,
      // Kolo 8 (R8-4): odpracované hodiny (jen s finance.mzdy, jinak 0) pro tržbu na hodinu práce.
      wagesHours: Math.round(wagesHours * 10) / 10, prevWagesHours: Math.round(prevWagesHours * 10) / 10,
      gross,
      fixedCosts, net, fixedCostsSet,
      stockValue,
      stockTop,
      laborTargetPct: target,
      prevRevenue,
      closingsCount: real.length,
      diffSum, diffAbs,
      eventsRevenue,
      mzdySkryte: !mzdy,
    },
    guest,
    weekdays,
    ledger,
    insights,
  });
}
