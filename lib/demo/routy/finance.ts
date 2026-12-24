// Peníze a doplňky: tržby z pokladny po dnech, finance měsíce, marže,
// nápady, plánovací tabule. Čísla se skládají z uzávěrek ve stavu
// (routy/uzaverky.ts), takže odeslaná uzávěrka změní i přehledy financí.

import { chyba, ok, type Obsluha } from '../typy';
import { LIDE, NAZEV_PODNIKU, clen } from '../data/lide';
import { upravyDema } from './trestyPenize';
import { mzdyZaObdobi, upravyVRozmezi, zaznamyVRozmezi, VYCHOZI_PRAVIDLA_PRIPLATKU } from '@/lib/dochazkaPrehled';
import { posunDen } from '../cas';
import type { DemoStav } from '../stav';
import { posSouhrn } from './zaklad';
import { uctenkyDema } from './uctenky';
import { formatMoney } from '@/lib/money';
import { czForm } from '@/lib/czech';
import { MENU } from '../data/menu';

const HODINY_PODIL = [0, 0, 0, 0, 0, 0, 0, 0.04, 0.1, 0.13, 0.11, 0.09, 0.1, 0.09, 0.07, 0.06, 0.07, 0.06, 0.05, 0.03, 0, 0, 0, 0];

function trzbaDne(s: DemoStav, den: string): { total: number; cash: number; card: number; bills: number; tips: number } {
  if (den === s.dnes) { const p = posSouhrn(); return { total: p.total, cash: p.cash, card: p.card, bills: p.bills, tips: p.tips }; }
  const u = s.uzaverky.filter(x => x.shift_date === den);
  const cash = u.reduce((a, x) => a + x.cash_revenue, 0);
  const card = u.reduce((a, x) => a + x.card_revenue, 0);
  return { total: cash + card, cash, card, bills: u.reduce((a, x) => a + x.customers, 0), tips: u.reduce((a, x) => a + x.tips, 0) };
}

function dnyRozsahu(od: string, doo: string): string[] {
  const out: string[] = [];
  for (let d = od, n = 0; d <= doo && n < 400; d = posunDen(d, 1), n++) out.push(d);
  return out;
}

export const finance: Obsluha = (p, k) => {
  const s = k.stav;
  const { cesta, q } = p;

  if (cesta === '/api/pos/daily') {
    const od = q.get('from') ?? s.dnes;
    const doo = q.get('to') ?? od;
    const dny = dnyRozsahu(od, doo);
    const rady = dny.map(d => ({ d, ...trzbaDne(s, d) }));
    const total = rady.reduce((a, x) => a + x.total, 0);
    const cash = rady.reduce((a, x) => a + x.cash, 0);
    const card = rady.reduce((a, x) => a + x.card, 0);
    const bills = rady.reduce((a, x) => a + x.bills, 0);
    const tips = rady.reduce((a, x) => a + x.tips, 0);
    const other = s.dnes >= od && s.dnes <= doo ? posSouhrn().other : 0;
    const items = MENU.map(m => {
      const revenue = Math.round(total * m.podil / 10) * 10;
      return { productId: m.productId, name: m.name, category: m.category, qty: Math.round(revenue / m.price), price: m.price, revenue };
    });
    return ok({
      connected: true, from: od, to: doo, today: s.dnes, placeName: NAZEV_PODNIKU, menuError: null, lastSyncAt: new Date().toISOString(),
      totals: {
        bills, total, cash, card, other, tips, tipsCash: Math.round(tips * 0.4), tipsCard: Math.round(tips * 0.6), discounts: 0, refundCount: 0, refundTotal: 0,
        methods: other ? [{ id: 'meal', label: 'stravenky', amount: other }] : [], avgBill: bills ? Math.round(total / bills) : 0,
        soldQty: items.reduce((a, x) => a + x.qty, 0), productRevenue: items.reduce((a, x) => a + (x.revenue ?? 0), 0),
      },
      days: rady.map(x => ({ day: x.d, bills: x.bills, cash: x.cash, card: x.card, other: 0, total: x.total, tips: x.tips, tipsCash: Math.round(x.tips * 0.4), tipsCard: Math.round(x.tips * 0.6), discounts: 0, refundCount: 0, refundTotal: 0, persons: 0, closings: x.d === s.dnes ? 0 : 1, declared: null, diff: null })),
      hours: HODINY_PODIL.map(h => Math.round(total * h / 10) * 10),
      byPerson: [{ name: clen(2).name, total: Math.round(total * 0.55), bills: Math.round(bills * 0.55) }, { name: clen(3).name, total: Math.round(total * 0.45), bills: Math.round(bills * 0.45) }],
      items, notes: [], note: 'Účtenky vystavené do 6:00 patří k předchozímu dni.',
    });
  }
  if (cesta === '/api/pos/margins') {
    const mesic = q.get('month') ?? s.dnes.slice(0, 7);
    const tr = s.uzaverky.filter(u => u.shift_date.startsWith(mesic + '-')).reduce((a, u) => a + u.cash_revenue + u.card_revenue, 0) || 180000;
    // Náklad položky = suroviny z její receptury × cena za jednotku ve skladu; bez receptury náklad neznáme.
    const naklad = (productId: string): number | null => {
      const r = s.receptury[productId];
      if (!r?.length) return null;
      return Math.round(r.reduce((a, x) => a + x.amount * (s.zasoby.find(z => z.id === x.itemId)?.unitCost ?? 0), 0) * 100) / 100;
    };
    const items = MENU.map(m => {
      const revenue = Math.round(tr * m.podil / 10) * 10;
      const qty = Math.round(revenue / m.price);
      const cost = naklad(m.productId);
      return { productId: m.productId, name: m.name, category: m.category, qty, price: m.price, revenue, cost, margin: cost == null ? null : Math.round((m.price - cost) * qty), marginPct: cost == null ? null : Math.round((1 - cost / m.price) * 100) };
    });
    const sCenou = items.filter(x => x.cost != null);
    const bez = items.filter(x => x.cost == null);
    const revenueKnown = sCenou.reduce((a, x) => a + x.revenue, 0);
    const cogs = Math.round(sCenou.reduce((a, x) => a + (x.cost ?? 0) * x.qty, 0));
    const revenue = items.reduce((a, x) => a + x.revenue, 0);
    const insights: { icon: string; tone: string; title: string; text: string }[] = [];
    if (bez.length) insights.push({ icon: 'warning', tone: 'info', title: `Bez receptury: ${bez.length} ${czForm(bez.length, { one: 'položka', few: 'položky', many: 'položek' })} (${Math.round(bez.reduce((a, x) => a + x.revenue, 0) / revenue * 100)} % tržby)`, text: 'Doplň jim receptury, ať vidíš marži a sklad se odepisuje sám.' });
    if (revenueKnown) insights.push({ icon: 'coins', tone: 'good', title: `Hrubá marže ${Math.round((revenueKnown - cogs) / revenueKnown * 100)} % na tom, co má recepturu`, text: 'Zdravé číslo. Drž ceny surovin pod kontrolou a hlídej, ať se nezvedne odpad.' });
    return ok({
      connected: true, ready: true, month: mesic, menuError: null,
      totals: { revenue, revenueKnown, cogs, margin: revenueKnown - cogs, marginPct: revenueKnown ? Math.round((1 - cogs / revenueKnown) * 100) : null, products: items.length, noRecipe: bez.length, noRecipeShare: Math.round(bez.reduce((a, x) => a + x.revenue, 0) / revenue * 100) },
      items, insights,
    });
  }
  if (cesta === '/api/pos/products') {
    if (p.metoda === 'POST' || p.metoda === 'PATCH') {
      // Uložení receptury (POST = celá, prázdná = smazat) a úprava jedné suroviny (PATCH: amount <= 0 odebere).
      const b = p.telo ?? {};
      const id = String(b.productId ?? '').trim();
      if (!id) return chyba('Chybí produkt', 400);
      if (p.metoda === 'POST') {
        const ing = (Array.isArray(b.ingredients) ? b.ingredients : []).slice(0, 12)
          .map((x: any) => ({ itemId: parseInt(x?.itemId), amount: Number(x?.amount) > 0 ? Number(x.amount) : 1 }))
          .filter((x: { itemId: number }) => Number.isFinite(x.itemId) && s.zasoby.some(z => z.id === x.itemId));
        if (ing.length) s.receptury[id] = ing; else delete s.receptury[id];
      } else {
        const itemId = parseInt(b.itemId);
        const amount = Number(b.amount);
        const stara = (s.receptury[id] ?? []).filter(x => x.itemId !== itemId);
        if (Number.isFinite(itemId) && amount > 0) stara.push({ itemId, amount });
        if (stara.length) s.receptury[id] = stara; else delete s.receptury[id];
      }
      k.hlas('receptura-ulozena', { id });
      return ok({ ok: true });
    }
    if (p.metoda === 'DELETE') { delete s.receptury[String(q.get('productId') ?? '')]; return ok(); }
    const recepty = MENU.filter(m => s.receptury[m.productId]?.length).map(m => ({
      productId: m.productId, productName: m.name,
      ingredients: s.receptury[m.productId].map(x => {
        const z = s.zasoby.find(y => y.id === x.itemId);
        return { itemId: x.itemId, amount: x.amount, itemName: z?.name ?? '', itemUnit: z?.unit ?? '', packageSize: null };
      }),
    }));
    return ok({
      connected: true,
      products: MENU.map(m => ({ productId: m.productId, name: m.name, category: m.category, price: m.price, vatRate: 12 })),
      recipes: recepty,
      unmapped: MENU.filter(m => !s.receptury[m.productId]?.length).map(m => ({ productId: m.productId, productName: m.name, soldCount: Math.round(m.podil * 400) })),
    });
  }
  if (cesta === '/api/pos/insights') return ok({ hours: HODINY_PODIL.map(h => Math.round(180000 * h / 10) * 10), byWeekday: [] });
  if (cesta === '/api/pos/margins/status' || cesta === '/api/pos/places') return ok({ connected: true });
  // Kolo 8 (R8-5): návrhy úprav receptur a historie verzí — ukázka žádné nemá; počty poznámek v seznamech prázdné.
  if (cesta === '/api/pos/recipe-proposals') return p.metoda === 'GET' ? ok({ proposals: [], schvaluje: true }) : ok({ ok: true });
  if (cesta === '/api/pos/recipe-history') return ok({ versions: [] });
  if (cesta === '/api/notes/pocty') return ok({ pocty: {} });

  if (cesta === '/api/finance') {
    const mesic = q.get('month') ?? s.dnes.slice(0, 7);
    const predchozi = posunDen(`${mesic}-01`, -1).slice(0, 7);
    const uz = s.uzaverky.filter(u => u.shift_date.startsWith(mesic + '-'));
    const cash = uz.reduce((a, u) => a + u.cash_revenue, 0);
    const card = uz.reduce((a, u) => a + u.card_revenue, 0);
    const tips = uz.reduce((a, u) => a + u.tips, 0);
    const revenue = cash + card;
    // Mzdy měsíce ze STEJNÝCH záznamů docházky a stejnou funkcí jako widgety Docházky (D8) —
    // dřív vymyšlených 27 % tržeb, které s Docházkou neseděly (69 755 proti 12 389 Kč).
    const odM = `${mesic}-01`, doM = `${mesic}-31`;
    const zaznamy = s.pichacky.map(x => ({ id: x.id, employeeId: x.employeeId, employeeName: clen(x.employeeId).name, clockIn: x.clockIn, clockOut: x.clockOut }));
    const mzdy = Math.round(mzdyZaObdobi(
      zaznamyVRozmezi(zaznamy, odM, doM), Date.now(), new Map(LIDE.filter(l => l.hourlyRate > 0).map(l => [String(l.id), l.hourlyRate])), upravyVRozmezi(upravyDema(), odM, doM),
      { priplatky: VYCHOZI_PRAVIDLA_PRIPLATKU, lide: new Map(LIDE.map(l => [String(l.id), { jmeno: l.name, avatar: l.avatar ?? null }])) },
    ).celkem);
    const nakupy = Math.round(revenue * 0.31);
    const stockValue = Math.round(s.zasoby.reduce((a, z) => a + z.quantity * z.unitCost, 0));
    return ok({
      month: mesic, prevMonth: predchozi,
      summary: {
        revenue, cash, card, tips, purchases: nakupy, wagesCash: 0, wagesWorked: mzdy, totalOut: nakupy + mzdy, gross: revenue - nakupy - mzdy,
        stockValue, prevRevenue: Math.round(revenue * 0.93), closingsCount: uz.length, diffSum: -60, diffAbs: 180, eventsRevenue: 0,
        stockTop: s.zasoby.slice().sort((a, b) => b.quantity * b.unitCost - a.quantity * a.unitCost).slice(0, 3).map(z => ({ name: z.name, value: Math.round(z.quantity * z.unitCost) })),
        laborTargetPct: 30, mzdySkryte: false,
      },
      guest: { orders: 0, total: 0, offPos: 0, offPosTotal: 0, members: 0, newMembers: 0, couponsRedeemed: 0 },
      ledger: uctenkyDema(s).filter(u => u.purchaseDate.startsWith(mesic + '-')).sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate) || b.id - a.id).map(u => ({
        date: u.purchaseDate, kind: 'receipt', label: u.supplier ?? 'Účtenka', amount: u.amount ?? 0, receiptId: u.id, photoUrl: u.photoUrl, note: u.note,
        category: u.category, supplier: u.supplier, receiptItems: u.items, toStock: u.toStock,
      })),
      insights: [
        { icon: 'trend', title: 'Tržba roste', text: 'Proti minulému měsíci o 7 %, hlavně díky víkendům.', tone: 'good' },
        { icon: 'coins', title: 'Kasa sedí', text: `Za měsíc rozdíl −${formatMoney(60)} celkem.`, tone: 'info' },
      ],
    });
  }
  if (cesta === '/api/finance/advice') {
    return ok({
      month: q.get('month') ?? s.dnes.slice(0, 7), prevMonth: '',
      advice: [
        { group: 'revenue', tone: 'info', icon: 'calendar', title: 'Pondělí je nejslabší den', text: `Průměr ${formatMoney(14600)} proti ${formatMoney(26100)} v sobotu.`, action: 'Zkus pondělní nabídku na snídani.' },
        { group: 'stock', tone: 'warn', icon: 'box', title: 'Ovesný nápoj se spotřebovává rychleji', text: 'Za týden o třetinu víc než dřív.' },
      ],
      blind: ['Marže u položek bez receptury se nedá spočítat.'], counts: { revenue: 1, products: 0, people: 0, stock: 1, guests: 0 },
    });
  }
  if (cesta === '/api/suggestions') {
    return ok({
      isEmployer: s.role === 'vedeni', meId: s.role === 'vedeni' ? 1 : 3,
      suggestions: [
        { id: 11, title: 'Druhý mlýnek na kávu', content: 'Ráno se na jediný mlýnek čeká, druhý by ušetřil fronty.', status: 'new', authorId: 3, authorName: clen(3).name, authorAvatar: clen(3).avatar, createdAt: new Date(Date.now() - 6 * 86400000).toISOString(), votes: 4, hasVoted: false },
        { id: 12, title: 'Ovesný nápoj v akci', content: null, status: 'planned', authorId: 6, authorName: clen(6).name, authorAvatar: clen(6).avatar, createdAt: new Date(Date.now() - 16 * 86400000).toISOString(), votes: 9, hasVoted: true },
      ],
    });
  }
  if (cesta === '/api/planning') {
    return ok([
      { id: 1, title: 'Sezónní káva: dýňové latte', description: 'Ochutnávka pro tým v pondělí.', column: 'ideas', position: 0 },
      { id: 2, title: 'Servis mlýnku', description: 'Technik přijede ve čtvrtek.', column: 'in_progress', position: 0 },
      { id: 3, title: 'Podzimní ceník', description: null, column: 'review', position: 0 },
      { id: 4, title: 'Nový sklad kelímků', description: null, column: 'done', position: 0 },
    ]);
  }
  if (cesta === '/api/noisium') return ok({ connected: false, projectId: null, teamName: NAZEV_PODNIKU });
  return undefined;
};
