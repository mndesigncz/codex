// Widgety oblasti „Finance" — metadata bez Reactu (kolo 68).
//
// Komponenty jsou v components/widgety/oblasti/finance.tsx. Soubor patří balíku B5b; převedeno
// z katalogu widgetů jednorázovým skriptem (spec §2.2), v kole 69 jsou hotové všechny widgety oblasti.
//
// Ikony (kolo 69): katalog dal celé oblasti `coins`; na Financích je ve výchozím rozložení sedm
// finančních widgetů a ikona se nesmí opakovat (AK-19). `coins` si nechal Souhrn měsíce, ostatní
// mají ikonu podle obsahu a nástroj Financí (kniha výdajů) má `book`.
import type { DefiniceWidgetu } from '../typy.ts';

/**
 * Měsíc widgetu z volby „Měsíc" (Tento / Minulý) a měsíce stránky.
 *
 * Proč relativně ke stránce: Finance i Všechny podniky mají v hlavičce přepínač měsíce
 * a katalog chce, aby ho widgety následovaly („Měsíc v hlavičce řídí všechny widgety").
 * Kdyby „Tento" znamenalo vždycky dnešní měsíc, souhrn nahoře by po přepnutí na srpen
 * ukazoval září a kniha výdajů pod ním srpen — dvě čísla za dva měsíce na jedné obrazovce.
 * Na stránce bez přepínače (Přehled, TO GO) je měsícem stránky dnešní pražský měsíc.
 *
 * `zaklad` je „RRRR-MM"; neznámá volba = „tento" (uložené nastavení z budoucí verze nesmí shodit widget).
 */
export function mesicZVolby(volba: unknown, zaklad: string): string {
  if (volba !== 'minuly') return zaklad;
  // Kolo 8: základ může být rozsah měsíců „RRRR-MM:RRRR-MM" (Finance za čtvrtletí) — „Minulý" je pak
  // stejně dlouhý rozsah před ním (duben–červen k červenci–září).
  const [od, doM = od] = zaklad.split(':');
  const posun = (mesic: string, o: number) => {
    const [y, m] = mesic.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + o, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  const [y1, m1] = od.split('-').map(Number); const [y2, m2] = doM.split('-').map(Number);
  const n = Math.max(1, (y2 - y1) * 12 + (m2 - m1) + 1);
  const novyOd = posun(od, -n), novyDo = posun(od, -1);
  return n === 1 ? novyOd : `${novyOd}:${novyDo}`;
}

export const WIDGETY: DefiniceWidgetu[] = [
  // Data: GET /api/finance?month →
  // summary{revenue,prevRevenue,closingsCount,purchases,wagesCash,wagesWorked,gross,mzdySkryte}
  {
    id: 'finance.souhrn_mesice',
    oblast: 'finance',
    nazev: 'Souhrn měsíce',
    popis: 'Tržby (± % proti minulému měsíci), nákupy a výdaje, mzdy, výsledek po nájmu a energiích.',
    ikona: 'coins',
    velikosti: ['S', 'M', 'L'],
    vychoziVelikost: 'L',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.prehled', 'vedeni.finance'],
    opravneni: { vse: ['finance.zobrazit'], nektere: [], pole: { mzdy_a_vysledek_po_mzdach: 'finance.mzdy' } },
    tarif: 'zdarma',
    kostra: { S: 'cislo', M: 'cislo', L: 'cislo' },
    // Hlavní číslo peněz Financí: na stránce s `inkoust` nese jedinou inkoustovou plochu (DP §2.10).
    muzeInkoust: true,
    nastaveni: [
      {
        klic: 'mesic',
        nazev: 'Měsíc',
        typ: 'vyber',
        moznosti: [{ id: 'tento', nazev: 'Tento' }, { id: 'minuly', nazev: 'Minulý' }],
        vychozi: 'tento',
      },
      {
        klic: 'metrika',
        nazev: 'Metrika (S)',
        typ: 'vyber',
        moznosti: [
          { id: 'trzby', nazev: 'Tržby' },
          { id: 'nakupy', nazev: 'Nákupy' },
          { id: 'mzdy', nazev: 'Mzdy' },
          { id: 'spropitne', nazev: 'Spropitné' },
          { id: 'pevne', nazev: 'Pevné náklady' },
          { id: 'vysledek', nazev: 'Výsledek' },
        ],
        vychozi: 'trzby',
      },
    ],
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data: GET /api/finance?month → summary.revenue, summary.wagesWorked, summary.wagesCash, summary.prevRevenue,
  // summary.laborTargetPct (kolo 69: cíl podniku posílá /api/finance, dřív ho widget musel brát z /api/teams)
  {
    id: 'finance.trzby_vs_mzdy',
    oblast: 'finance',
    nazev: 'Tržby vs. mzdy',
    popis: 'Podíl mezd na tržbách proti cíli podniku (zelená pod cílem, červená nad).',
    ikona: 'users',
    velikosti: ['S', 'M'],
    vychoziVelikost: 'S',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.prehled', 'vedeni.dochazka', 'vedeni.finance'],
    opravneni: { vse: ['finance.zobrazit', 'finance.mzdy'], nektere: [] },
    tarif: 'zdarma',
    nastaveni: [
      {
        klic: 'mesic',
        nazev: 'Měsíc',
        typ: 'vyber',
        moznosti: [{ id: 'tento', nazev: 'Tento' }, { id: 'minuly', nazev: 'Minulý' }],
        vychozi: 'tento',
      },
    ],
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data (kolo 8, R8-4): GET /api/attendance?days=1 → roster[{id,name,hourlyRate,openSince,shiftStart,shiftEnd}],
  // entries[{employeeId,clockIn,clockOut}] (jen s dochazka.zobrazit); GET /api/pos/summary?date=<dnes> → total;
  // GET /api/finance?month → summary.laborTargetPct (cíl podniku, jen s finance.zobrazit). Obnova po 2 min jako Pokladna dnes.
  // Pozor: mzdy se počítají v prohlížeči z rosteru a dnešních záznamů (lib/financeWidgety mzdyDnes) — až přibude
  // GET /api/payroll, vezme se náklad odsud a tvar MzdyDnes zůstane.
  {
    id: 'finance.mzdy_dnes',
    oblast: 'finance',
    nazev: 'Mzdy dnes',
    popis: 'Kolik dnešek stojí na lidech: náklad odpracovaného času do teď proti dnešní tržbě z pokladny, odhad do konce plánu; ve střední kartě lidé na směně s nákladem.',
    ikona: 'coins',
    velikosti: ['S', 'M'],
    vychoziVelikost: 'S',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.prehled', 'vedeni.togo', 'vedeni.dochazka', 'vedeni.finance'],
    opravneni: { vse: ['finance.mzdy', 'finance.trzby'], nektere: [], pole: { hotove_smeny_dne: 'dochazka.zobrazit', cil_podniku: 'finance.zobrazit' } },
    tarif: 'max',
    kostra: { S: 'cislo', M: 'cislo' },
    cil: { pohled: 'attendance' },
    stav: 'hotovo',
  },
  // Data: GET /api/finance?month → ledger[{kind,amount}], summary{wagesCash,wagesWorked,stockValue,stockTop}
  // (N8: hodnota zásob jen odsud — jedním výpočtem pro Finance i sklad)
  {
    id: 'finance.kam_sly_penize',
    oblast: 'finance',
    nazev: 'Kam šly peníze',
    popis: 'Pruhy: nákupy a účtenky, výdaje z kasy, mzdy; pod tím hodnota zboží ve skladu.',
    ikona: 'cart',
    velikosti: ['M'],
    vychoziVelikost: 'M',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.finance'],
    opravneni: { vse: ['finance.zobrazit'], nektere: [], pole: { radek_mzdy: 'finance.mzdy' } },
    tarif: 'zdarma',
    nastaveni: [
      {
        klic: 'mesic',
        nazev: 'Měsíc',
        typ: 'vyber',
        moznosti: [{ id: 'tento', nazev: 'Tento' }, { id: 'minuly', nazev: 'Minulý' }],
        vychozi: 'tento',
      },
    ],
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data: GET /api/pos/margins?month → totals{marginPct,margin,cogs,revenueKnown,noRecipe,noRecipeShare},
  // items[], insights[]
  // Pozor: finance.marze v katalogu vyžaduje sklad.ceny a receptury.zobrazit
  {
    id: 'finance.marze',
    oblast: 'finance',
    nazev: 'Marže',
    popis: 'Marže na položkách s recepturou, co vydělává nejvíc a nejmíň, rady (drahé suroviny, položky bez receptury).',
    ikona: 'tag',
    velikosti: ['S', 'M', 'L'],
    vychoziVelikost: 'M',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.prehled', 'vedeni.receptury', 'vedeni.finance'],
    opravneni: { vse: ['finance.marze'], nektere: [] },
    tarif: 'max',
    nastaveni: [
      {
        klic: 'mesic',
        nazev: 'Měsíc',
        typ: 'vyber',
        moznosti: [{ id: 'tento', nazev: 'Tento' }, { id: 'minuly', nazev: 'Minulý' }],
        vychozi: 'tento',
      },
      {
        klic: 'razeni',
        nazev: 'Řadit',
        typ: 'vyber',
        moznosti: [{ id: 'marze', nazev: 'Marže' }, { id: 'trzba', nazev: 'Tržba' }, { id: 'kusy', nazev: 'Kusy' }],
        vychozi: 'trzba',
      },
    ],
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data: GET /api/finance?month → guest{orders,total,offPos,offPosTotal,members,newMembers,couponsRedeemed}
  {
    id: 'finance.hoste_vernost',
    oblast: 'finance',
    nazev: 'Hosté ve financích',
    popis: 'Objednávky od stolu (a kolik jich nedoteklo do pokladny), členové věrnosti, uplatněné kupony.',
    ikona: 'gift',
    velikosti: ['M', 'L'],
    vychoziVelikost: 'M',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.finance', 'vedeni.klient'],
    opravneni: { vse: ['finance.zobrazit'], nektere: [] },
    tarif: 'max',
    nastaveni: [
      {
        klic: 'mesic',
        nazev: 'Měsíc',
        typ: 'vyber',
        moznosti: [{ id: 'tento', nazev: 'Tento' }, { id: 'minuly', nazev: 'Minulý' }],
        vychozi: 'tento',
      },
    ],
    cil: { pohled: 'klient:loyalty' },
    stav: 'hotovo',
  },
  // Data: GET /api/finance/advice?month → advice[], blind[], counts{}
  {
    id: 'finance.doporuceni',
    oblast: 'finance',
    nazev: 'Doporučení',
    popis: 'Co s čísly udělat: rady ke tržbám, produktům a lidem, včetně přiznaných slepých míst.',
    ikona: 'bulb',
    velikosti: ['M', 'L'],
    vychoziVelikost: 'L',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.finance'],
    opravneni: { vse: ['finance.analyza'], nektere: [], pole: { skupina_lide: 'finance.mzdy' } },
    tarif: 'zdarma',
    nastaveni: [
      {
        klic: 'mesic',
        nazev: 'Měsíc',
        typ: 'vyber',
        moznosti: [{ id: 'tento', nazev: 'Tento' }, { id: 'minuly', nazev: 'Minulý' }],
        vychozi: 'tento',
      },
    ],
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data: GET /api/finance?month → insights[{icon,title,text,tone}]
  // Pozor: Překrývá se s Doporučeními; nabídnout oba, výchozí jen Doporučení.
  {
    id: 'finance.postrehy',
    oblast: 'finance',
    nazev: 'Postřehy měsíce',
    popis: 'Krátké postřehy z čísel měsíce: tržby proti minulému měsíci, podíl mezd proti cíli, nejslabší den, rozdíly v kase, závislost na dodavateli, podíl karet, sklad proti tržbám.',
    ikona: 'sparkle',
    velikosti: ['M', 'L'],
    vychoziVelikost: 'M',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.finance'],
    opravneni: { vse: ['finance.zobrazit'], nektere: [] },
    tarif: 'zdarma',
    nastaveni: [
      {
        klic: 'mesic',
        nazev: 'Měsíc',
        typ: 'vyber',
        moznosti: [{ id: 'tento', nazev: 'Tento' }, { id: 'minuly', nazev: 'Minulý' }],
        vychozi: 'tento',
      },
    ],
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data: GET /api/inventory/shrinkage?history=1 (kolo 7: + history[{id,completedAt,netValue,lostValue}] posledních 6) → ready, stocktake{completedAt,counted},
  // totals{lostValue,surplusValue,netValue,missing,surplus}, rows[], insights[]
  {
    id: 'finance.ztraty',
    oblast: 'finance',
    nazev: 'Ztráty a manka',
    popis: 'Poslední inventura v penězích: kolik chybí a přebývá, nejdražší ztráty, ztráta v % z prodaného, změna proti předchozí inventuře a ve velkém vývoj posledních inventur.',
    ikona: 'warning',
    velikosti: ['S', 'M', 'L'],
    vychoziVelikost: 'M',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.sklad', 'vedeni.finance'],
    opravneni: { vse: ['finance.ztraty'], nektere: [] },
    tarif: 'zdarma',
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data: GET /api/receipts → receipts[{photoUrl,supplier,amount,note,createdAt}] (bez finance.uctenky_zobrazit
  // jen vlastní)
  {
    id: 'finance.uctenky',
    oblast: 'finance',
    nazev: 'Účtenky z nákupů',
    popis: 'Nafotit účtenku jedním ťuknutím; poslední účtenky a součet za měsíc.',
    ikona: 'camera',
    velikosti: ['S', 'M', 'L'],
    vychoziVelikost: 'S',
    rozhrani: ['vedeni'],
    stranky: ['vedeni.finance', 'vedeni.togo'],
    opravneni: {
      vse: [],
      nektere: ['finance.uctenky_zobrazit', 'finance.uctenky_pridat'],
      pole: { 'akce:nafotit': 'finance.uctenky_pridat', 'akce:upravit_smazat': 'finance.uctenky_upravit' },
    },
    tarif: 'zdarma',
    cil: { pohled: 'finance' },
    stav: 'hotovo',
  },
  // Data: GET /api/receipts/zdrazilo?dni=30 → items[{name,pct,stara,nova,jednotka,den,novyDen,novyDodavatel}], compared
  {
    id: 'finance.zdrazilo',
    oblast: 'finance',
    nazev: 'Zdražilo',
    popis: 'Co jste naposledy koupili o víc než 10 % dráž než předtím: stará a nová cena a dodavatel, z položek účtenek a přijatých objednávek.',
    ikona: 'trend',
    velikosti: ['S', 'M', 'L'],
    vychoziVelikost: 'M',
    kostra: { S: 'cislo', M: 'seznam', L: 'seznam' },
    rozhrani: ['vedeni'],
    stranky: ['vedeni.finance', 'vedeni.sklad'],
    opravneni: { vse: ['finance.uctenky_zobrazit', 'sklad.ceny'], nektere: [] },
    tarif: 'zdarma',
    nastaveni: [
      {
        klic: 'dni',
        nazev: 'Období',
        typ: 'vyber',
        moznosti: [{ id: '30', nazev: '30 dní' }, { id: '90', nazev: '90 dní' }],
        vychozi: '30',
      },
    ],
    cil: { pohled: 'finance' },
    pridano: '2026-12-24',
    stav: 'hotovo',
  },
];
