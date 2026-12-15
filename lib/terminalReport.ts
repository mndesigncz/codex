// Terminál — X report (průběžný stav směny) a Z report (uzávěrka směny): čistá skladba čísel z řádků zrcadla pokladny (bez databáze).
// Směna = obchodní den (končí v 6:00), případně jeho část od posledního Z reportu. Čísla jsou stejná jako v uzávěrce (Kasa):
// hotově, nehotově podle způsobu platby, dýško, slevy, vratky (záporné účtenky), storna a hotovostní pohyby.

import { naHalere, naKoruny, radekHalere } from './terminalUcet.ts';
import { rozpisMetod } from './uzaverkaTerminal.ts';

export interface RadekZrcadla {
  finalPrice: number; cash: number; other: number; otherMethods: Record<string, number> | null;
  tips: number; discount: number; rounding: number; refundedBillId: string | null;
}
export interface RadekStorna { unitPrice: number; qty: number; modifiers: { price: number }[]; lineAmount: number | null; discountPct: number | null }

export interface VstupReportu {
  day: string; from: string | null; to: string;
  bills: RadekZrcadla[];
  voidedItems: RadekStorna[]; voidedBills: number;
  cashIn: number; cashOut: number;
  open: { count: number; total: number };
}

export interface ReportSmeny {
  day: string; from: string | null; to: string;
  /** Počet zaplacených účtů (vratky se nepočítají) a čistá tržba po vratkách. */
  bills: number; total: number; average: number;
  cash: number;
  /** Nehotově celkem a podle způsobu (čistě, po vratkách). */
  nonCash: number; methods: Record<'qr' | 'voucher' | 'transfer' | 'other', number>;
  tips: number; tipsCash: number; tipsNonCash: number;
  discounts: number; rounding: number;
  refunds: { count: number; total: number };
  voids: { items: { count: number; total: number }; bills: number };
  moves: { in: number; out: number };
  /** Hotovost, která má být v zásuvce: hotově z účtů + vklady − výběry (bez počátečního stavu). */
  expectedCash: number;
  open: { count: number; total: number };
}

const kc = (h: number) => naKoruny(h);

export function slozReport(v: VstupReportu): ReportSmeny {
  let n = 0, totalH = 0, cashH = 0, nonCashH = 0, tipsH = 0, tipsCashH = 0, tipsNcH = 0, discH = 0, roundH = 0, refN = 0, refH = 0;
  const methodsH: Record<string, number> = { qr: 0, voucher: 0, transfer: 0, other: 0 };
  for (const b of v.bills) {
    const jeVratka = b.refundedBillId != null || b.finalPrice < 0;
    totalH += naHalere(b.finalPrice); cashH += naHalere(b.cash); nonCashH += naHalere(b.other); roundH += naHalere(b.rounding);
    const m = rozpisMetod(b.other, b.otherMethods);
    for (const k of Object.keys(methodsH)) methodsH[k] += naHalere((m as Record<string, number>)[k] ?? 0);
    if (jeVratka) { refN++; refH += -naHalere(b.finalPrice); continue; }
    n++;
    tipsH += naHalere(b.tips); discH += naHalere(b.discount);
    // Dýško jde tam, kam šla většina peněz z účtenky (stejně jako v uzávěrce).
    if (naHalere(b.cash) >= naHalere(b.other)) tipsCashH += naHalere(b.tips); else tipsNcH += naHalere(b.tips);
  }
  const stornoH = v.voidedItems.reduce((s, r) => s + radekHalere({ unitPrice: r.unitPrice, qty: r.qty, modifiers: r.modifiers, lineAmount: r.lineAmount, discountPct: r.discountPct }), 0);
  return {
    day: v.day, from: v.from, to: v.to, bills: n, total: kc(totalH), average: n ? kc(Math.round(totalH / n)) : 0,
    cash: kc(cashH), nonCash: kc(nonCashH), methods: Object.fromEntries(Object.entries(methodsH).map(([k, h]) => [k, kc(h)])) as ReportSmeny['methods'],
    tips: kc(tipsH), tipsCash: kc(tipsCashH), tipsNonCash: kc(tipsNcH), discounts: kc(discH), rounding: kc(roundH),
    refunds: { count: refN, total: kc(refH) },
    voids: { items: { count: v.voidedItems.length, total: kc(stornoH) }, bills: v.voidedBills },
    moves: { in: kc(naHalere(v.cashIn)), out: kc(naHalere(v.cashOut)) },
    expectedCash: kc(cashH + naHalere(v.cashIn) - naHalere(v.cashOut)),
    open: { count: v.open.count, total: kc(naHalere(v.open.total)) },
  };
}
