// Adresy, které ukázka dřív neznala (štafeta 24. 12. 2026, nálezy D2 a D7).
//
// D2: „Pro účetní" je v navigaci, ale bez /api/ucetni/nastaveni a /api/ucetni/prehled
// dostala obrazovka prázdné pole místo objektu a spadla (TypeError `trim`).
// D7: /api/onboarding, /api/organization(+/overview), /api/rewards/challenges
// a /api/inventory/<id>/production končily v `__demoNezname` — odpověď měla
// náhodně správný tvar jen u některých.
//
// Čísla pro účetní se počítají z téhož stavu ukázky jako Uzávěrky a Účtenky,
// takže souhlasí s tím, co člověk v ukázce vidí jinde.

import { chyba, ok, type Obsluha } from '../typy';
import { KDO_JSEM, NAZEV_PODNIKU } from '../data/lide';
import { mojeRole } from './zaklad';

interface NastaveniUcetni { email: string; auto: boolean; mzdy: boolean; posledni: string | null }
let nastaveniUcetni: NastaveniUcetni = { email: '', auto: false, mzdy: false, posledni: null };
/**
 * Receptury výroby v ukázce (id položky → co poslal formulář). Limonáda má recepturu od začátku,
 * aby šla výroba projít celá (D7): sniž její stav pod 8 l, objeví se v „K výrobě“ a „Vyrobeno“
 * naskladní dávku a odepíše minerálku.
 */
interface RecepturaDemo { madeInHouse: boolean; batchYield: number | null; batchSteps: string; productionLabel: string; ingredients: { ingredientId: number; amount: number }[] }
const vyroba = new Map<number, RecepturaDemo>([
  [11, { madeInHouse: true, batchYield: 5, batchSteps: 'Vymačkej citrony, rozmíchej s cukrem a dolij minerálkou.', productionLabel: '', ingredients: [{ ingredientId: 12, amount: 2 }] }],
]);

const jeDen = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const r2 = (n: number) => Math.round(n * 100) / 100;

export const doplnky: Obsluha = (p, k) => {
  const s = k.stav;
  const { cesta, metoda, q } = p;
  const opr = new Set(mojeRole(s).opravneni);
  const smiMzdy = opr.has('finance.mzdy');

  // ---- Pro účetní ----
  if (cesta === '/api/ucetni/nastaveni') {
    const tvar = () => ({ ...nastaveniUcetni, denAutomatu: 5, smiMzdy, ico: null, dic: null, vyplatyVypnuty: false });
    if (metoda === 'GET') return ok(tvar());
    if (metoda === 'PATCH') {
      const b = p.telo ?? {};
      if (typeof b.email === 'string') {
        const email = b.email.trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return chyba('Zadej platný e-mail účetní, třeba ucetni@firma.cz.');
        nastaveniUcetni = { ...nastaveniUcetni, email };
      }
      if (typeof b.auto === 'boolean') {
        if (b.auto && !nastaveniUcetni.email) return chyba('Pro automatické posílání nejdřív vyplň e-mail účetní.');
        nastaveniUcetni = { ...nastaveniUcetni, auto: b.auto };
      }
      if (typeof b.mzdy === 'boolean') {
        if (b.mzdy && !smiMzdy) return chyba('Výplaty smí k podkladům přidat jen ten, kdo vidí mzdy.', 403);
        nastaveniUcetni = { ...nastaveniUcetni, mzdy: b.mzdy };
      }
      return ok(tvar());
    }
  }
  if (cesta === '/api/ucetni/prehled' && metoda === 'GET') {
    const od = q.get('od'), doD = q.get('do');
    if (!jeDen(od) || !jeDen(doD) || doD < od) return chyba('Neplatné období.');
    const mzdy = q.get('mzdy') === '1' && smiMzdy;
    const uz = s.uzaverky.filter(u => u.shift_date >= od && u.shift_date <= doD);
    const uc = (s.uctenky ?? []).filter(u => u.purchaseDate >= od && u.purchaseDate <= doD);
    const soucet = (f: (u: typeof uz[number]) => number) => r2(uz.reduce((n, u) => n + (Number(f(u)) || 0), 0));
    const bezFotky = uc.filter(u => !u.photoUrl).length;
    const bezCastky = uc.filter(u => u.amount == null).length;
    const neschvalene = uz.filter(u => !u.approved).length;
    const varovani = [
      ...(bezFotky ? [{ kod: 'uctenky_bez_fotky', pocet: bezFotky }] : []),
      ...(bezCastky ? [{ kod: 'uctenky_bez_castky', pocet: bezCastky }] : []),
      ...(neschvalene ? [{ kod: 'uzaverky_neschvalene', pocet: neschvalene }] : []),
    ];
    const mesic = od.slice(0, 7);
    return ok({
      od, do: doD, mena: 'CZK', smiMzdy, sMzdami: mzdy,
      nazevSouboru: `ucetni-podklady_kavarna-u-lipy_${od.slice(8) === '01' && mesic === doD.slice(0, 7) ? mesic : `${od}_${doD}`}.zip`,
      podnik: { nazev: NAZEV_PODNIKU, ico: null, dic: null },
      pocty: { uctenky: uc.length, prijemky: 0, uzaverky: uz.length, dnyPokladny: 0, vyplaty: mzdy ? 0 : null },
      souhrn: {
        uctenky: { pocet: uc.length, soucet: r2(uc.reduce((n, u) => n + (u.amount ?? 0), 0)), bezFotky, bezCastky },
        prijemky: { pocet: 0, soucet: 0, bezCeny: 0, bezDokladu: 0 },
        uzaverky: {
          pocet: uz.length, neschvalene,
          hotove: soucet(u => u.cash_revenue), kartou: soucet(u => u.card_revenue), celkem: soucet(u => u.cash_revenue + u.card_revenue),
          spropitneHotove: soucet(u => u.tips), spropitneKartou: soucet(u => u.tips_card), vydaje: soucet(u => u.expenses),
          odvody: soucet(u => u.cash_removed + u.final_removal), vyplatyZKasy: soucet(u => u.self_payout), vklady: 0,
          rozdily: soucet(u => u.closing_cash - (u.opening_cash + u.cash_revenue + u.tips - u.expenses - u.cash_removed - u.self_payout)),
        },
        pokladna: null,
        vyplaty: mzdy ? { pocet: 0, soucet: 0 } : null,
        fotky: { celkem: uc.filter(u => u.photoUrl).length, chybi: 0 },
        varovani,
      },
    });
  }
  // Stažení, odeslání a odkaz jsou v ukázce jen jako: nic neodchází a nic se nestahuje.
  if (cesta === '/api/ucetni/poslat' && metoda === 'POST') return chyba('V ukázce se nic neodesílá — ve skutečném podniku by účetní dostala e-mail s podklady.', 400);
  if (cesta === '/api/ucetni/odkaz' && metoda === 'POST') return chyba('V ukázce se odkaz pro účetní nevytváří — ve skutečném podniku vede na balíček ke stažení.', 400);
  if (cesta === '/api/ucetni/export') return chyba('V ukázce se balíček pro účetní nestahuje.', 400);

  // ---- Průvodce prvotním nastavením: ukázkový podnik ho má dávno za sebou ----
  if (cesta === '/api/onboarding') return metoda === 'GET' ? ok({ stav: 'nedostupny' }) : chyba('Průvodce pro tenhle podnik není k dispozici.', 404);

  // ---- Organizace: ukázka je jeden podnik bez organizace ----
  if (cesta === '/api/organization') return metoda === 'GET' ? ok({ organization: null }) : chyba('Podnik není v organizaci.', 404);
  if (cesta === '/api/organization/overview') return ok({ available: false, reason: 'bez_organizace', message: 'Tenhle podnik není v žádné organizaci.' });

  // ---- Týmové výzvy (Odměny) ----
  if (cesta === '/api/rewards/challenges') return metoda === 'GET' ? ok({ vyzvy: [] }) : ok({ ok: true, vyzvy: [] });

  // ---- Výroba z receptur: položka skladu, kterou si podnik dělá sám ----
  const radkyReceptury = (r: RecepturaDemo | undefined, davek: number) => (r?.ingredients ?? []).flatMap(l => {
    const sur = s.zasoby.find(x => x.id === l.ingredientId);
    if (!sur) return [];
    const need = r2(l.amount * davek);
    return [{ ingredientId: sur.id, name: sur.name, unit: sur.unit, amount: l.amount, available: sur.quantity, need, missing: Math.max(0, r2(need - sur.quantity)) }];
  });
  const stavPolozky = (z: { quantity: number; minQuantity: number; criticalQuantity: number }) => z.quantity <= z.criticalQuantity ? 'critical' : z.quantity <= z.minQuantity ? 'low' : 'ok';
  const davekK = (z: { quantity: number; maxQuantity: number }, r: RecepturaDemo) => Math.max(1, Math.ceil((z.maxQuantity - z.quantity) / (Number(r.batchYield) || 1)));

  // Co je k výrobě: vlastní výroba s recepturou, která je pod limitem (jako openProduction na serveru).
  if (cesta === '/api/production' && metoda === 'GET') {
    const toMake = s.zasoby.flatMap(z => {
      const r = vyroba.get(z.id);
      const stav = stavPolozky(z);
      if (!r?.madeInHouse || !(Number(r.batchYield) > 0) || stav === 'ok') return [];
      const batches = davekK(z, r);
      const lines = radkyReceptury(r, batches);
      const missing = lines.filter(l => l.missing > 0).map(l => l.ingredientId);
      return [{
        taskId: 90000 + z.id, title: `Vyrobit ${z.name}`, priority: stav === 'critical' ? 'high' : 'normal', status: 'todo',
        item: { id: z.id, name: z.name, unit: z.unit, status: stav, quantity: z.quantity, available: z.quantity, recipeUnit: z.unit },
        batches, yieldTotal: r2(batches * Number(r.batchYield)), batchYield: r.batchYield, steps: r.batchSteps || null,
        guideId: null, guideTitle: null, lines, missing, ready: missing.length === 0,
      }];
    });
    return ok({ toMake });
  }
  // „Vyrobeno“: naskladní dávky a odepíše suroviny (nejvýš do nuly, jako server).
  const vyrobeno = /^\/api\/inventory\/(\d+)\/produce$/.exec(cesta);
  if (vyrobeno && metoda === 'POST') {
    const z = s.zasoby.find(x => x.id === Number(vyrobeno[1]));
    if (!z) return chyba('Položka nenalezena', 404);
    const r = vyroba.get(z.id);
    if (!r?.madeInHouse) return chyba('Tahle položka není označená jako vlastní výroba');
    if (!(Number(r.batchYield) > 0)) return chyba('Položka nemá nastavenou výtěžnost dávky.');
    const davek = Math.max(1, Math.min(50, Math.round(Number(p.telo?.batches) || 1)));
    const ted = new Date().toISOString();
    const meId = KDO_JSEM[s.role]; // N95: vyrobil ten, kdo je přihlášený, ne kdo položku měnil naposled
    const pohyb = (x: typeof z, nove: number, note: string) => {
      s.pohybySkladu.unshift({ id: ++s.dalsiId, itemId: x.id, oldQuantity: x.quantity, newQuantity: nove, note, createdAt: ted, userId: meId });
      x.quantity = nove; x.updatedAt = ted; x.updatedBy = meId;
    };
    const consumed = radkyReceptury(r, davek).map(l => {
      const sur = s.zasoby.find(x => x.id === l.ingredientId)!;
      const vzato = Math.min(sur.quantity, l.need);
      pohyb(sur, r2(sur.quantity - vzato), `Výroba: ${z.name}`);
      return { ingredientId: sur.id, name: sur.name, amount: vzato, unit: sur.unit };
    });
    const added = r2(davek * Number(r.batchYield));
    pohyb(z, r2(z.quantity + added), `Vyrobeno ${davek}× dávka`);
    k.hlas('vyrobeno', { id: z.id, davek });
    return ok({ ok: true, added, unit: z.unit, batches: davek, consumed });
  }
  const vyr = /^\/api\/inventory\/(\d+)\/production$/.exec(cesta);
  if (vyr) {
    const z = s.zasoby.find(x => x.id === Number(vyr[1]));
    if (!z) return chyba('Položka nenalezena', 404);
    if (metoda === 'PUT') {
      const b = p.telo ?? {};
      const suroviny = (Array.isArray(b.ingredients) ? b.ingredients : [])
        .map((l: any) => ({ ingredientId: Number(l?.ingredientId), amount: Number(String(l?.amount ?? '').replace(',', '.')) || 0 }))
        .filter((l: { ingredientId: number }) => s.zasoby.some(x => x.id === l.ingredientId));
      vyroba.set(z.id, { madeInHouse: b.madeInHouse === true, batchYield: b.batchYield != null && b.batchYield !== '' ? Number(String(b.batchYield).replace(',', '.')) || null : null,
        batchSteps: String(b.batchSteps ?? ''), productionLabel: String(b.productionLabel ?? ''), ingredients: suroviny });
    }
    const r = vyroba.get(z.id);
    const batches = r && Number(r.batchYield) > 0 ? davekK(z, r) : 0;
    return ok({
      itemId: z.id, name: z.name, unit: z.unit, madeInHouse: r?.madeInHouse ?? false, batchYield: r?.batchYield ?? null, batchSteps: r?.batchSteps ?? '',
      productionLabel: r?.productionLabel ?? '', taskTitle: `Vyrobit ${z.name}`, status: stavPolozky(z), batches,
      ingredients: radkyReceptury(r, Math.max(1, batches)), guideId: null, guideTitle: null, guideSteps: 0,
    });
  }

  // ---- Nahrání fotky (úkol s fotkou, D4): soubor nikam neodchází, vrací se jen adresa ----
  if (cesta === '/api/upload' && metoda === 'POST') return ok({ url: `/api/upload/ukazka-${++s.dalsiId}`, ukazka: true });

  return undefined;
};
