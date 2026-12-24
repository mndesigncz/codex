// Kolo 69, balík B3 — Sklad (vedení) a Sklad (zaměstnanec) jako plocha s widgety (spec §7.4).
//
// Pro obě stránky: jeden h1 jako první, nástroj v klidu vidět, v úpravách
// sbalený bez „−" a přesunutelný nad widget i pod něj (PUT), galerie nabízí
// widgety skladu v „Doporučené", role bez klíče widget nevidí a jeho endpoint
// se nevolá, 500 na jednom endpointu shodí jen jeden widget, telefon 390 bez
// přetečení s použitelnou hlavní akcí a rozepsané v nástroji přežije úpravy.
// Navíc to, co balík opravoval: Suroviny bez ceny jen se sklad.ceny (N4),
// docházející bez archivovaných a návrhů (N7), schválení návrhu v řádku
// primary a widgety mluví s nástrojem (Objednat → nákupní seznam, řádek
// suroviny bez ceny → úprava položky).
//
// Fixtury: scripts/sondy/fixtury/k69-b3-*.json.
import { readFileSync } from 'node:fs';
import {
  kontext, konec, tvrdi, otevri, lista, upravit, hotovo, vUpravach, dokud, poradi, poradiPutu, dotazyNa, roleMine, DIR, OUT, BASE,
} from './k68-spolecne.mjs';

const nacti = (jmeno) => JSON.parse(readFileSync(DIR + jmeno + '.json', 'utf8'));
const FIX_VEDENI = nacti('k69-b3-rozlozeni-sklad');
const FIX_ZAM = nacti('k69-b3-rozlozeni-sklad-zam');

/** Podvrh API skladu; `stav.chyby[cesta]` = kód chyby (vyřizuje k68-spolecne). */
const podvrh = () => (req, json, stav) => {
  const url = new URL(req.url());
  const path = url.pathname;
  if (stav.chyby[path]) return json({ error: 'Server spadl' }, stav.chyby[path]);
  // Příjem objednávky: tělo si schováme, ať sonda ověří, že cena odešla (review B3).
  if (req.method() === 'PATCH' && path === '/api/suppliers') { stav.dodavatelPatch = req.postDataJSON(); return json({ supplier: { id: stav.dodavatelPatch.id } }); }
  if (req.method() === 'PATCH' && path === '/api/orders') { stav.prijem = req.postDataJSON(); return json({ ok: true, restocked: 2, castecny: Array.isArray(stav.prijem?.received) }); }
  if (req.method() !== 'GET') return undefined;
  const mapa = {
    '/api/inventory': 'k69-b3-inventory',
    '/api/inventory/categories': 'k69-b3-categories',
    '/api/pos/usage': 'k69-b3-pos-usage',
    '/api/inventory/reports': 'k69-b3-reports',
    '/api/orders': 'k69-b3-orders',
    '/api/stocktake': 'k69-b3-stocktake',
    '/api/inventory/log': 'k69-b3-log',
    '/api/production': 'k69-b3-production',
  };
  if (path === '/api/inventory/log' && url.searchParams.get('itemId')) return json([]);
  if (mapa[path]) return json(nacti(mapa[path]));
  if (path === '/api/suppliers') return json(nacti('suppliers'));
  return undefined;
};

const VEDENI = '/employer/inventory';
const ZAMESTNANEC = '/employee/shifts?view=inventory';
const naPlose = (p, w) => p.locator(`[data-plocha] li[data-widget="${w}"]:not([hidden])`).count();
const widgetLi = (p, w) => p.locator(`[data-plocha] li[data-widget="${w}"]`);
const bezPreteceni = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const limetek = (p) => p.locator('[data-plocha] button.on-accent:visible').count();
const h1 = (p) => p.evaluate(() => {
  const vid = [...document.querySelectorAll('h1')].filter(h => h.offsetParent !== null);
  const prvni = document.querySelector('[data-plocha]')?.querySelector('h1, h2, h3');
  return { pocet: vid.length, prvniJeH1: prvni?.tagName === 'H1', text: vid[0]?.textContent?.trim() };
});
const doporucene = (galerie) => galerie.evaluate(el => {
  const h = [...el.querySelectorAll('h4')].find(x => x.textContent?.includes('Doporučené'));
  return h?.parentElement?.innerText ?? '';
});

// ---------------------------------------------------------------------------
// Vedení: Sklad
// ---------------------------------------------------------------------------

// 1–3, 7) Hlavička, nástroj, widgety, úpravy (zástupce bez „−", přesun → PUT), galerie, rozepsané hledání.
{
  const { ctx, p, stav, chyby } = await kontext({ fix: FIX_VEDENI, dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  // Na počítači leží nástroj pod widgety mimo obrazovku; dřív se lišta
  // sbalila hned bez posunu, protože „nevidím" se bralo jako „přilepeno".
  await p.waitForTimeout(600);
  // Kolo 2 štafety: kategorie jsou i v plné liště pás pilulek (dřív mřížka dlaždic ve dvou řadách se zkrácenými názvy).
  tvrdi('V1: bez posunu se kompaktní lišta neukáže a plná lišta má pás kategorií',
    await p.locator('[data-plocha] li[data-widget="nastroj"] .sticky > div').count() === 0
    && await p.locator('[data-plocha] li[data-widget="nastroj"] [data-posuvny-pas] button').count() > 0);
  const h = await h1(p);
  tvrdi('V1: právě jeden viditelný h1 a je první nadpis plochy', h.pocet === 1 && h.prvniJeH1, JSON.stringify(h));
  tvrdi('V1: h1 = „Sklad"', h.text === 'Sklad', h.text);
  const nastroj = widgetLi(p, 'nastroj');
  tvrdi('V1: plocha má nástroj a v klidu je vidět (hledání a seznam položek)', await nastroj.count() === 1
    && await nastroj.getByRole('searchbox', { name: 'Hledat ve skladu' }).or(nastroj.getByLabel('Hledat ve skladu')).first().isVisible());
  tvrdi('V1: seznam ukazuje položky z fixtury (Ovesné mléko)', (await nastroj.innerText()).includes('Ovesné mléko'));
  tvrdi('V1 (N7): v seznamu není neschválený návrh ani odložená položka', !(await nastroj.innerText()).includes('Kokosové mléko') && !(await nastroj.innerText()).includes('Vanilkový sirup'));
  tvrdi('V1: jediná limetka je „Přidat položku"', await limetek(p) === 1 && await p.getByRole('button', { name: 'Přidat položku' }).isVisible(), `${await limetek(p)}×`);
  tvrdi('V1: hodnota zásob v podtitulu (N8: bez odložených, s načatým balením)', (await p.locator('[data-plocha] header, [data-plocha] > div').first().innerText()).includes('hodnota zásob'));

  // Widgety místo bloků nad seznamem.
  const navrhy = widgetLi(p, 'sklad.navrhy');
  tvrdi('V: Nové věci od týmu ukazují návrh Evy se „Schválit" (primary, ne limetka)',
    (await navrhy.innerText()).includes('Kokosové mléko') && await navrhy.getByRole('button', { name: 'Schválit' }).count() === 1
    && await navrhy.locator('button.on-accent').count() === 0);
  const dochazi = await widgetLi(p, 'sklad.dochazi').innerText();
  tvrdi('V (N7): Docházející zásoby bez archivovaného Vanilkového sirupu a bez návrhu', dochazi.includes('Ovesné mléko') && !dochazi.includes('Vanilkový') && !dochazi.includes('Kokosové'), dochazi.slice(0, 200));
  tvrdi('V: Suroviny bez ceny (S) hlásí 3 suroviny', (await widgetLi(p, 'sklad.chybi_udaje').innerText()).includes('3'));
  tvrdi('V: Hlášení ze skladu (S) hlásí 1 nové', (await widgetLi(p, 'sklad.hlaseni').innerText()).includes('1'));
  tvrdi('V: Objednávky ukazují Makro (čeká na příjem), přijatou Bidfood ne', (await widgetLi(p, 'sklad.objednavky').innerText()).includes('Makro')
    && !(await widgetLi(p, 'sklad.objednavky').innerText()).includes('Bidfood'));
  tvrdi('V: K výrobě ukazuje limonádu', (await widgetLi(p, 'vyroba.k_vyrobe').innerText()).includes('Limonáda'));
  tvrdi('V: nad seznamem už nejsou tónované bloky (card-wait/bg-wait)', await p.locator('[data-plocha] .card-wait, [data-plocha] [class*="bg-wait/[0.0"]').count() === 0);
  await p.screenshot({ path: OUT + 'k69-b3-sklad-desk.png', fullPage: true });

  // Schválení návrhu: PATCH approve na položku 8.
  await navrhy.getByRole('button', { name: 'Schválit' }).click();
  tvrdi('V: Schválit pošle PATCH /api/inventory/8', await dokud(() => stav.dotazy.some(d => d.m === 'PATCH' && d.path === '/api/inventory/8'), 2000));

  // 7) Rozepsané hledání v nástroji přežije úpravy.
  const hledat = nastroj.getByLabel('Hledat ve skladu').first();
  await hledat.fill('mléko');
  await upravit(p).click();
  tvrdi('V2: vstup do úprav', await dokud(() => vUpravach(p), 1500));
  await p.waitForTimeout(400);
  await p.screenshot({ path: OUT + 'k69-b3-sklad-desk-upravy.png', fullPage: true });
  tvrdi('V2: nástroj je v úpravách sbalený do zástupce', await nastroj.getByText('Hlavní část stránky — v úpravách je sbalená.').isVisible());
  tvrdi('V2: zástupce nástroje nemá „−" (nejde odebrat)', await nastroj.locator('[data-odznak]').count() === 0);
  tvrdi('V2: widgety „−" mají', await widgetLi(p, 'sklad.dochazi').locator('[data-odznak]').count() === 1);
  await nastroj.focus();
  await p.keyboard.press('Home');
  tvrdi('V2: nástroj jde přesunout nad všechny widgety', await dokud(async () => (await poradi(p))[0] === 'nastroj', 1500), JSON.stringify(await poradi(p)));
  await dokud(() => stav.puty.length > 0, 1500);
  tvrdi('V2: …a odejde PUT s nástrojem nahoře', poradiPutu(stav.puty.at(-1))[0] === 'nastroj', JSON.stringify(poradiPutu(stav.puty.at(-1))));
  await p.keyboard.press('ArrowDown');
  tvrdi('V2: …a zpátky pod widget', await dokud(async () => (await poradi(p))[1] === 'nastroj', 1500), JSON.stringify(await poradi(p)));

  // 3) Galerie: widgety skladu v „Doporučené pro tuto stránku".
  await lista(p).getByRole('button', { name: 'Přidat widget' }).click();
  const galerie = p.getByRole('dialog', { name: 'Přidat widget' });
  await dokud(() => galerie.isVisible(), 3000);
  await p.waitForTimeout(400);
  const dop = await doporucene(galerie);
  for (const nazev of ['Nákupní seznam', 'Hodnota zásob', 'Poslední pohyby skladu', 'Inventura', 'Stav kategorie']) {
    tvrdi(`V3: galerie nabízí „${nazev}" v Doporučených`, dop.includes(nazev), dop.slice(0, 300));
  }
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  await hotovo(p).click().catch(() => {});
  await dokud(async () => !(await vUpravach(p)), 1500);
  tvrdi('V7: rozepsané hledání v nástroji přežilo úpravy', await nastroj.getByLabel('Hledat ve skladu').first().inputValue() === 'mléko');
  tvrdi('V: bez chyb v konzoli', chyby.length === 0, chyby.slice(0, 3).join(' | '));
  await ctx.close();
}

// Widget → nástroj: „Objednat" v Nákupním seznamu otevře nákupní seznam, řádek Surovin bez ceny úpravu položky.
{
  const fix = { ...FIX_VEDENI, polozky: [
    { id: 'sklad-nakup', widget: 'sklad.nakupni_seznam', velikost: 'L' },
    { id: 'sklad-chybi', widget: 'sklad.chybi_udaje', velikost: 'M' },
    { id: 'sklad-hodnota', widget: 'sklad.hodnota_zasob', velikost: 'M' },
    { id: 'sklad-pohyby', widget: 'sklad.posledni_pohyby', velikost: 'M' },
    { id: 'nastroj', widget: 'nastroj', velikost: 'L' },
  ] };
  const { ctx, p, stav } = await kontext({ fix, dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  const nakup = widgetLi(p, 'sklad.nakupni_seznam');
  const tNakup = await nakup.innerText();
  // Velký widget skupiny podle dodavatele (abecedně); uvnitř skupiny kritické první.
  const makro = tNakup.slice(tNakup.toUpperCase().indexOf('MAKRO'));
  tvrdi('W: Nákupní seznam — po dodavatelích, kritické první, vlastní výroba (limonáda) ne, cukr kvůli výrobě ano',
    makro.indexOf('Kelímky') >= 0 && makro.indexOf('Kelímky') < makro.indexOf('Cukr') && tNakup.includes('na výrobu: Limonáda')
    && !tNakup.includes('Limonáda domácí') && tNakup.toUpperCase().indexOf('BIDFOOD') < tNakup.toUpperCase().indexOf('MAKRO'), tNakup.slice(0, 300));
  tvrdi('W: Nákupní seznam — návrh množství do maxima (Ovesné mléko 1 → 10 l = 9 l)', /Ovesné mléko[\s\S]{0,40}9 l/.test(tNakup));
  // N8: bez odložených a návrhů bez ceny, Gin s podílem načatého balení: 200 + 55 + 240 + 0 + (3 + 0,35/0,7) × 420 = 1 965.
  const tHodnota = await widgetLi(p, 'sklad.hodnota_zasob').innerText();
  tvrdi('W (N8): Hodnota zásob 1 965 Kč — stejný vzorec jako Finance', /1\s965/.test(tHodnota), tHodnota.slice(0, 120));
  tvrdi('W: Poslední pohyby — odpis z kasy u Ginu z načatého balení', (await widgetLi(p, 'sklad.posledni_pohyby').innerText()).includes('z načatého'));
  await nakup.getByRole('button', { name: 'Objednat' }).click();
  tvrdi('W1: „Objednat" otevře okno Nákupní seznam', await dokud(() => p.getByRole('dialog', { name: 'Nákupní seznam' }).isVisible(), 2000));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  await widgetLi(p, 'sklad.chybi_udaje').locator('button.list-row').first().click();
  tvrdi('W2: řádek Surovin bez ceny otevře úpravu položky', await dokud(() => p.getByRole('dialog', { name: 'Upravit položku' }).isVisible(), 2000));
  tvrdi('W2: …a na /api/pos/usage šel jeden dotaz (sdílí se s nástrojem)', dotazyNa(stav, ['/api/pos/usage']).length >= 1);
  await ctx.close();
}

// Widget Docházející zásoby → Sklad s filtrem „Jen co dochází" (klepnutí na řádek vede tam, kde je vidět to, co widget ukázal).
{
  const { ctx, p } = await kontext({ fix: FIX_VEDENI, dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  const nastroj = widgetLi(p, 'nastroj');
  const pilulka = nastroj.getByRole('button', { name: /^Jen co dochází/ });
  tvrdi('D1: nástroj nabízí „Jen co dochází" s počtem a ze začátku vypnuté', await pilulka.count() === 1 && /· \d/.test(await pilulka.innerText()) && await pilulka.getAttribute('aria-pressed') === 'false');
  const vseTxt = await nastroj.innerText();
  await widgetLi(p, 'sklad.dochazi').locator('button.list-row').first().click();
  tvrdi('D2: klepnutí na řádek Docházejících zásob zapne filtr', await dokud(async () => (await pilulka.getAttribute('aria-pressed')) === 'true', 3000));
  const filtrTxt = await nastroj.innerText();
  tvrdi('D2: …v kategorii té položky (Obaly) a Kelímky (pod limitem) v seznamu jsou', filtrTxt.includes('Kelímky') && filtrTxt.includes('v „Obaly"') && filtrTxt.length <= vseTxt.length, `${filtrTxt.length} vs ${vseTxt.length} | ${filtrTxt.slice(0, 300)}`);
  await pilulka.click();
  tvrdi('D3: pilulkou jde filtr zase vypnout', await dokud(async () => (await pilulka.getAttribute('aria-pressed')) === 'false', 2000));
  await ctx.close();
}

// Review B3: Objednávky ve výchozí velikosti M — Přijmout v řádku, okno s cenou,
// cena jde jako totalCost; velký widget má historii přijatých a zrušených.
{
  const { ctx, p, stav } = await kontext({ fix: FIX_VEDENI, dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  const obj = widgetLi(p, 'sklad.objednavky');
  const prijmout = obj.getByRole('button', { name: 'Přijmout' });
  tvrdi('R1: Objednávky (M) mají „Přijmout" přímo v řádku', await dokud(() => prijmout.first().isVisible(), 3000));
  await prijmout.first().click();
  const okno = p.getByRole('dialog', { name: /Přišlo od Makro/ });
  tvrdi('R1: …otevře okno příjmu s položkami a polem Celková cena', await dokud(() => okno.isVisible(), 2000)
    && (await okno.innerText()).includes('Kelímky') && await okno.getByLabel(/Celková cena/).isVisible());
  tvrdi('R1: okno nabízí i Zrušit objednávku', await okno.getByRole('button', { name: /Zrušit objednávku/ }).isVisible());
  await okno.getByLabel(/Celková cena/).fill('3 200');
  await okno.getByRole('button', { name: 'Přijmout a naskladnit' }).click();
  tvrdi('R1: …PATCH /api/orders nese action received a totalCost 3200', await dokud(() => stav.prijem != null, 2000)
    && stav.prijem.action === 'received' && stav.prijem.totalCost === 3200, JSON.stringify(stav.prijem));
  await ctx.close();
}
{
  const fix = { ...FIX_VEDENI, polozky: [{ id: 'sklad-objednavky', widget: 'sklad.objednavky', velikost: 'L' }, { id: 'nastroj', widget: 'nastroj', velikost: 'L' }] };
  const { ctx, p } = await kontext({ fix, dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  const obj = widgetLi(p, 'sklad.objednavky');
  const hist = obj.getByRole('button', { name: /^Historie/ });
  tvrdi('R2: velký widget Objednávek má rozbalovací Historii', await dokud(() => hist.isVisible(), 3000));
  await hist.click();
  tvrdi('R2: …s přijatou objednávkou Bidfood a košem „Smazat z historie"', (await obj.innerText()).includes('Bidfood')
    && await obj.getByRole('button', { name: /^Smazat z historie: Bidfood/ }).isVisible());
  // Kolo 7: Bidfood přišel jen zčásti (4 ze 6 sirupů) — historie to řekne chipem.
  tvrdi('R2: přijatá objednávka s chybějící položkou má chip „nedodáno 2 ks" u Sirup Mango', /Sirup Mango\s*nedodáno 2 ks/.test((await obj.innerText()).replace(/\s+/g, ' ')), (await obj.innerText()).replace(/\s+/g, ' ').slice(0, 300));
  await ctx.close();
}

// Kolo 7 (R7-6): příjem po položkách — u dodávky palcem. Přišlo vše zůstává dvě klepnutí;
// Upravit množství odkryje pole Přišlo (jednotka v poli, inputMode decimal) a cenu za balení
// předvyplněnou ze skladu, rozdíl proti objednanému hned u řádku, součet předvyplní celkovou cenu.
for (const w of [1280, 390]) {
  const { ctx, p, stav } = await kontext({ fix: FIX_VEDENI, dalsi: podvrh(), viewport: { width: w, height: w < 600 ? 844 : 900 }, mobil: w < 600 });
  await otevri(p, VEDENI, 'vedeni.sklad');
  const obj = widgetLi(p, 'sklad.objednavky');
  await dokud(() => obj.getByRole('button', { name: 'Přijmout' }).first().isVisible(), 4000);
  await obj.getByRole('button', { name: 'Přijmout' }).first().click();
  const okno = p.getByRole('dialog', { name: /Přišlo od Makro/ });
  await dokud(() => okno.isVisible(), 3000);
  const rezim = okno.getByRole('tablist', { name: 'Co přišlo' });
  tvrdi(`P1 ${w}: nahoře přepínač Přišlo vše | Upravit množství, výchozí Přišlo vše`, await rezim.getByRole('tab', { name: 'Přišlo vše' }).getAttribute('aria-selected') === 'true');
  tvrdi(`P1 ${w}: v Přišlo vše žádná pole množství (dvě klepnutí jako dřív)`, await okno.getByLabel('Přišlo', { exact: true }).count() === 0);
  await rezim.getByRole('tab', { name: 'Upravit množství' }).click();
  const prislo = okno.getByLabel('Přišlo', { exact: true });
  tvrdi(`P2 ${w}: Upravit množství — u každé položky pole Přišlo předvyplněné objednaným`, await dokud(async () => (await prislo.count()) === 2, 2000)
    && await prislo.nth(0).inputValue() === '12' && await prislo.nth(1).inputValue() === '500', `${await prislo.count()}`);
  tvrdi(`P2 ${w}: pole Přišlo má inputMode decimal`, await prislo.nth(0).getAttribute('inputmode') === 'decimal');
  const cenaMleka = okno.getByLabel('Cena za l', { exact: true }), cenaKelimku = okno.getByLabel('Cena za ks', { exact: true });
  tvrdi(`P2 ${w}: cena za balení předvyplněná ze skladu (55 a 2)`, await dokud(async () => (await cenaMleka.inputValue()) === '55', 3000) && await cenaKelimku.inputValue() === '2', `${await cenaMleka.inputValue()} / ${await cenaKelimku.inputValue()}`);
  tvrdi(`P2 ${w}: …a s inputMode decimal`, await cenaMleka.getAttribute('inputmode') === 'decimal');
  await prislo.nth(0).fill('10');
  await cenaMleka.fill('52,50');
  await prislo.nth(1).fill('450');
  await cenaKelimku.fill('1,80');
  const txt = (await okno.innerText()).replace(/\s+/g, ' ');
  tvrdi(`P3 ${w}: rozdíl proti objednanému je hned vidět (chybí 2 l, chybí 50 ks)`, /chybí 2 l/.test(txt) && /chybí 50 ks/.test(txt), txt.slice(0, 300));
  const celkem = okno.getByLabel(/Celková cena/);
  tvrdi(`P3 ${w}: součet řádků předvyplní Celkovou cenu (10 × 52,50 + 450 × 1,80 = 1335)`, await celkem.inputValue() === '1335', await celkem.inputValue());
  if (w < 600) {
    const r = await okno.boundingBox();
    tvrdi(`P4 ${w}: okno příjmu vyjíždí zdola (dosedá na spodní hranu)`, r && Math.abs(r.y + r.height - 844) <= 2, JSON.stringify(r));
    const m = await okno.evaluate(el => {
      const pres = [...el.querySelectorAll('*')].filter(x => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX !== 'visible' && !x.closest('[role="tablist"]')).length;
      const pole = [...el.querySelectorAll('input')].map(i => ({ h: i.getBoundingClientRect().height, f: parseFloat(getComputedStyle(i).fontSize) }));
      return { pres, sirka: el.scrollWidth - el.clientWidth, pole };
    });
    tvrdi(`P4 ${w}: okno nepřetéká do strany`, m.sirka <= 0 && m.pres === 0, JSON.stringify(m).slice(0, 200));
    tvrdi(`P4 ${w}: pole mají aspoň 44 px a písmo ≥ 16 px (žádný zoom při fokusu)`, m.pole.every(x => x.h >= 44 && x.f >= 16), JSON.stringify(m.pole));
    await prislo.nth(0).scrollIntoViewIfNeeded();
    await p.screenshot({ path: OUT + 'k83-prijem-390.png' });
  } else await p.screenshot({ path: OUT + 'k83-prijem-1280.png' });
  await okno.getByRole('button', { name: 'Přijmout a naskladnit' }).click();
  await dokud(() => stav.prijem != null, 3000);
  const r = stav.prijem?.received ?? [];
  tvrdi(`P5 ${w}: PATCH nese received[] po položkách s cenou za balení`, r.length === 2
    && r[0].itemId === 2 && r[0].qty === 10 && r[0].unitCost === 52.5 && r[1].itemId === 5 && r[1].qty === 450 && r[1].unitCost === 1.8, JSON.stringify(stav.prijem));
  tvrdi(`P5 ${w}: …a předvyplněný součet jako totalCost`, stav.prijem?.totalCost === 1335, JSON.stringify(stav.prijem));
  tvrdi(`P5 ${w}: toast řekne, že se přijalo částečně`, await dokud(async () => (await p.getByText(/Přijato částečně/).count()) > 0, 3000));
  await ctx.close();
}
// Kolo 7 (R7-6): Dodavatelé — kontakt (telefon jako tel:), poznámka, počet položek skladu,
// poslední objednávka, úprava všech čtyř polí a Objednat → nákupní seznam s předvybraným dodavatelem.
for (const w of [1280, 390]) {
  const { ctx, p, stav } = await kontext({ fix: FIX_VEDENI, dalsi: podvrh(), viewport: { width: w, height: w < 600 ? 844 : 900 }, mobil: w < 600 });
  await otevri(p, VEDENI, 'vedeni.sklad');
  await p.getByRole('button', { name: 'Další akce', exact: true }).first().click();
  await p.getByRole('menuitem', { name: 'Dodavatelé' }).click();
  const okno = p.getByRole('dialog', { name: 'Dodavatelé' });
  await dokud(() => okno.isVisible(), 3000);
  const seznam = okno.getByRole('list', { name: 'Seznam dodavatelů' });
  const makro = seznam.locator(':scope > li').filter({ hasText: 'Makro' }).first();
  await dokud(async () => /poslední objednávka/.test(await makro.innerText()), 4000);
  const txt = (await makro.innerText()).replace(/\s+/g, ' ');
  // Fixtura skladu: od Makra je 6 aktivních položek (archivovaná a neschválený návrh se nepočítají).
  tvrdi(`D1 ${w}: řádek dodavatele — e-mail · telefon, poznámka, „6 položek" a „poslední objednávka před…"`,
    /objednavky@makro\.cz · \+420 602 123 456/.test(txt) && /závoz ve čtvrtek/.test(txt) && /6 položek/.test(txt) && /poslední objednávka (před \d+ (dnem|dny)|dnes)/.test(txt), txt);
  const tel = makro.locator('a[href^="tel:"]');
  const telH = await tel.evaluate(a => Math.max(a.getBoundingClientRect().height, parseFloat(getComputedStyle(a, '::before').height) || 0)).catch(() => 0);
  tvrdi(`D1 ${w}: telefon je odkaz tel: s dotykovou plochou ≥ 44 px`, await tel.getAttribute('href') === 'tel:+420602123456' && telH >= 44, `${await tel.getAttribute('href')} ${telH}`);
  const bid = seznam.locator(':scope > li').filter({ hasText: 'Bidfood' }).first();
  tvrdi(`D1 ${w}: Bidfood bez e-mailu to řekne a má 1 položku`, /bez e-mailu/.test(await bid.innerText()) && /1 položka/.test(await bid.innerText()), (await bid.innerText()).replace(/\s+/g, ' '));
  const objednat = makro.getByRole('button', { name: 'Objednat od Makro' });
  const objH = await objednat.evaluate(b => Math.max(b.getBoundingClientRect().height, parseFloat(getComputedStyle(b, '::before').height) || 0));
  tvrdi(`D2 ${w}: u dodavatele s položkami je „Objednat" (≥ 44 px), u dodavatele bez položek není`, objH >= 44
    && await seznam.locator(':scope > li').filter({ hasText: 'Velkoobchod Čaj' }).getByRole('button', { name: /^Objednat/ }).count() === 0, String(objH));
  // Formulář přidání je sbalený za „Nový dodavatel" (seznam zůstane nad ohybem): telefon (type tel,
  // inputMode tel) a poznámka; na telefonu pole pod sebou.
  tvrdi(`D3 ${w}: formulář přidání je v klidu sbalený, seznam začíná nad ohybem`, await okno.locator('#sklad-dod-nazev').count() === 0
    && ((await makro.boundingBox())?.y ?? 9999) < (w < 600 ? 844 : 900) - 60, JSON.stringify(await makro.boundingBox()));
  if (w < 600) { await p.waitForTimeout(600); await p.screenshot({ path: OUT + 'k83-dodavatele-390.png' }); }
  await okno.getByRole('button', { name: 'Nový dodavatel' }).click();
  const fTel = okno.locator('#sklad-dod-telefon'), fNazev = okno.locator('#sklad-dod-nazev'), fEmail = okno.locator('#sklad-dod-email'), fPozn = okno.locator('#sklad-dod-poznamka');
  tvrdi(`D3 ${w}: formulář má Telefon (type tel, inputMode tel) a Poznámku (max 300)`, await fTel.getAttribute('type') === 'tel' && await fTel.getAttribute('inputmode') === 'tel'
    && await fPozn.getAttribute('maxlength') === '300');
  const [bN, bE] = [await fNazev.boundingBox(), await fEmail.boundingBox()];
  if (w < 600) {
    tvrdi(`D3 ${w}: na telefonu pole pod sebou`, bN && bE && Math.abs(bN.x - bE.x) < 2 && bE.y > bN.y + bN.height - 1, JSON.stringify([bN, bE]));
    await p.waitForTimeout(600); // list dojede animací zdola
    const r = await okno.boundingBox();
    tvrdi(`D3 ${w}: okno vyjíždí zdola`, r && Math.abs(r.y + r.height - 844) <= 2, JSON.stringify(r));
    const pres = await okno.evaluate(el => el.scrollWidth - el.clientWidth);
    tvrdi(`D3 ${w}: okno nepřetéká do strany`, pres <= 0, String(pres));
    await p.screenshot({ path: OUT + 'k83-dodavatele-390-novy.png' });
  } else {
    tvrdi(`D3 ${w}: na počítači dvě pole vedle sebe`, bN && bE && Math.abs(bN.y - bE.y) < 2, JSON.stringify([bN, bE]));
    await p.screenshot({ path: OUT + 'k83-dodavatele-1280.png' });
  }
  // Upravit… → všechna čtyři pole v okně, PATCH je pošle.
  await makro.getByRole('button', { name: 'Další akce: Makro' }).click();
  await p.getByRole('menuitem', { name: 'Upravit…' }).click();
  const ePhone = okno.locator('#sklad-dod-11-telefon');
  tvrdi(`D4 ${w}: Upravit… otevře v okně formulář všech čtyř polí předvyplněný`, await dokud(() => ePhone.isVisible(), 2000)
    && await ePhone.inputValue() === '+420 602 123 456' && await okno.locator('#sklad-dod-11-poznamka').inputValue() === 'Objednávky do středy 12:00, závoz ve čtvrtek');
  await ePhone.fill('+420 602 999 888');
  await okno.getByRole('button', { name: 'Uložit', exact: true }).click();
  await dokud(() => stav.dodavatelPatch != null, 3000);
  const pt = stav.dodavatelPatch ?? {};
  tvrdi(`D4 ${w}: PATCH nese id, název, e-mail, telefon i poznámku`, pt.id === 11 && pt.name === 'Makro' && pt.email === 'objednavky@makro.cz' && pt.phone === '+420 602 999 888' && /závoz/.test(pt.note ?? ''), JSON.stringify(pt));
  // Objednat → okno se zavře a otevře nákupní seznam jen s Makrem.
  await dokud(async () => (await makro.getByRole('button', { name: 'Objednat od Makro' }).count()) === 1, 3000);
  await makro.getByRole('button', { name: 'Objednat od Makro' }).click();
  const nakup = p.getByRole('dialog', { name: 'Nákupní seznam' });
  tvrdi(`D5 ${w}: Objednat zavře Dodavatele a otevře nákupní seznam s předvybraným dodavatelem`, await dokud(() => nakup.isVisible(), 3000)
    && !(await okno.isVisible().catch(() => false)) && /Dodavatel: Makro/.test(await nakup.innerText()));
  await ctx.close();
}

{
  // Přišlo vše = dvě klepnutí jako dřív, PATCH bez received.
  const { ctx, p, stav } = await kontext({ fix: FIX_VEDENI, dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  const obj = widgetLi(p, 'sklad.objednavky');
  await dokud(() => obj.getByRole('button', { name: 'Přijmout' }).first().isVisible(), 4000);
  await obj.getByRole('button', { name: 'Přijmout' }).first().click();
  await p.getByRole('dialog', { name: /Přišlo od Makro/ }).getByRole('button', { name: 'Přijmout a naskladnit' }).click();
  await dokud(() => stav.prijem != null, 3000);
  tvrdi('P6: Přišlo vše — PATCH bez received (server naskladní objednané)', stav.prijem?.action === 'received' && stav.prijem?.received === undefined, JSON.stringify(stav.prijem));
  await ctx.close();
}

// 4) Oprávnění: Provozní (bez sklad.ceny) — zastaralý server pošle i Suroviny bez ceny.
{
  const { ctx, p, stav } = await kontext({ fix: FIX_VEDENI, mineData: roleMine('provozni'), dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  await p.waitForTimeout(600);
  tvrdi('O1 (N4): Provozní nevidí Suroviny bez ceny', await naPlose(p, 'sklad.chybi_udaje') === 0);
  tvrdi('O1: návrhy, hlášení a docházející vidí', await naPlose(p, 'sklad.navrhy') === 1 && await naPlose(p, 'sklad.hlaseni') === 1 && await naPlose(p, 'sklad.dochazi') === 1);
  tvrdi('O1: podtitul bez hodnoty zásob (ceny nevidí)', !(await p.locator('[data-plocha]').innerText()).includes('hodnota zásob'));
  await upravit(p).click();
  await dokud(() => vUpravach(p), 1500);
  await lista(p).getByRole('button', { name: 'Přidat widget' }).click();
  const galerie = p.getByRole('dialog', { name: 'Přidat widget' });
  await dokud(() => galerie.isVisible(), 3000);
  await p.waitForTimeout(500);
  const g = await galerie.innerText();
  tvrdi('O1: galerie Provozní nenabízí Hodnotu zásob ani Suroviny bez ceny', !g.includes('Hodnota zásob') && !g.includes('Suroviny bez ceny'));
  tvrdi('O1: …a na /api/finance neodešel dotaz (ani z náhledu)', dotazyNa(stav, ['/api/finance']).length === 0);
  await ctx.close();
}

// 5) 500 na hlášeních → ErrorState jen v hlášeních, ostatní widgety žijí.
{
  const { ctx, p, stav } = await kontext({ fix: FIX_VEDENI, dalsi: podvrh() });
  stav.chyby['/api/inventory/reports'] = 500;
  await otevri(p, VEDENI, 'vedeni.sklad');
  await p.waitForTimeout(800);
  const hl = widgetLi(p, 'sklad.hlaseni');
  tvrdi('E1: Hlášení ukáže „Widget se nenačetl" se „Zkusit znovu"', await hl.getByText('Widget se nenačetl').isVisible() && await hl.getByRole('button', { name: 'Zkusit znovu' }).isVisible());
  tvrdi('E1: jen ono — ostatní widgety a seznam žijí', await p.locator('[data-plocha]').getByText('Widget se nenačetl').count() === 1
    && (await widgetLi(p, 'nastroj').innerText()).includes('Ovesné mléko'));
  await ctx.close();
}

// 6) Telefon 390: bez přetečení, limetkou „Nakoupit (2)", „Přidat položku" v „···" otevře formulář.
{
  const { ctx, p } = await kontext({ fix: FIX_VEDENI, viewport: { width: 390, height: 844 }, mobil: true, dalsi: podvrh() });
  await otevri(p, VEDENI, 'vedeni.sklad');
  tvrdi('T1: telefon 390 — žádné vodorovné přetečení', await bezPreteceni(p));
  // Review B3: řádek Docházejících zásob je na telefonu jeden řádek textu +
  // meta a šipka sedí vedle názvu (dřív chip a šipka každý na vlastním řádku).
  const radky = await widgetLi(p, 'sklad.dochazi').locator('button.list-row').evaluateAll(els => els.map(b => {
    const r = b.getBoundingClientRect(); const s = b.querySelector('svg')?.getBoundingClientRect();
    return { h: Math.round(r.height), sipkaVRadku: !!s && s.top < r.top + r.height / 2 + 4 && s.right <= r.right + 1 };
  }));
  tvrdi('T1: Docházející zásoby — řádek do 72 px a šipka v řádku', radky.length > 0 && radky.every(r => r.h <= 72 && r.sipkaVRadku), JSON.stringify(radky));
  // Štafeta kolo 3: ze čtyř položek k nákupu jsou dvě na otevřené objednávce #31, na tlačítku jsou jen zbylé dvě.
  // Kolo 6 (V05): na telefonu majitel ze Skladu objednává, co dochází — limetkou je „Nakoupit (N)"
  // (4 položky pod limitem nebo chybějící na výrobu), „Přidat položku" je v „···". Na monitoru naopak (V1).
  const limetka = p.locator('[data-plocha] button.on-accent:visible');
  tvrdi('T1 (V05): jediná limetka na telefonu je „Nakoupit (2)"', await limetek(p) === 1 && (await limetka.first().innerText()).trim() === 'Nakoupit (2)',
    `${await limetek(p)}× ${await limetka.first().innerText().catch(() => '')}`);
  tvrdi('T1 (V05): „Přidat položku" na telefonu není tlačítkem v hlavičce', await p.locator('[data-plocha]').getByRole('button', { name: 'Přidat položku' }).count() === 0);
  const hlav = await limetka.first().boundingBox();
  tvrdi('T1 (V05): „Nakoupit" je nad ohybem a aspoň 44 px vysoké', !!hlav && hlav.y + hlav.height <= 844 && hlav.height >= 44, JSON.stringify(hlav));
  await limetka.first().click();
  tvrdi('T1 (V05): „Nakoupit (2)" otevře okno Nákupní seznam', await dokud(() => p.getByRole('dialog', { name: 'Nákupní seznam' }).isVisible(), 3000));
  await p.keyboard.press('Escape');
  await dokud(async () => !(await p.getByRole('dialog', { name: 'Nákupní seznam' }).isVisible()), 2000);
  // Hlášení od týmu: klepnutí na malý widget Hlášení ze skladu otevře okno hlášení (dřív vedl na tutéž stránku a nic).
  await widgetLi(p, 'sklad.hlaseni').getByRole('button', { name: /^Otevřít/ }).click();
  tvrdi('T1 (V05): klepnutí na widget Hlášení ze skladu otevře okno Hlášení ze skladu', await dokud(() => p.getByRole('dialog', { name: 'Hlášení ze skladu' }).isVisible(), 3000));
  await p.keyboard.press('Escape');
  await dokud(async () => !(await p.getByRole('dialog', { name: 'Hlášení ze skladu' }).isVisible()), 2000);
  // Docházející zásoby mají v patičce „Nakoupit (2)" (ve widgetu nikdy limetka).
  const nakupWidget = widgetLi(p, 'sklad.dochazi').getByRole('button', { name: 'Nakoupit (2)' });
  tvrdi('T1 (V05): Docházející zásoby mají v patičce „Nakoupit (2)" (secondary, ne limetka)', await nakupWidget.count() === 1 && await widgetLi(p, 'sklad.dochazi').locator('button.on-accent').count() === 0);
  await p.screenshot({ path: OUT + 'k69-b3-sklad-tel.png', fullPage: true });
  // Lišta nástroje (hledání, Seznam/Karty, kategorie): plná leží v toku
  // stránky, kompaktní plave nad obsahem, až plná odjede nahoru. Dřív se
  // jedna přilepená lišta při přilepení zmenšila o ~300 px, obsah pod prstem
  // poskočil a posun se na hraně sekal. Měří se, že přechod přes hranu nic
  // neposune: položka seznamu se pohne přesně o délku posunu.
  const plovouciLista = () => p.locator('[data-plocha] li[data-widget="nastroj"] .sticky > div');
  await widgetLi(p, 'nastroj').scrollIntoViewIfNeeded();
  const polozka = () => p.evaluate(() => {
    const m = document.querySelector('main'); const el = document.querySelector('[data-plocha] li[data-widget="nastroj"] .list-row, [data-plocha] li[data-widget="nastroj"] article');
    return { top: el ? el.getBoundingClientRect().top : null, scroll: m?.scrollTop ?? 0 };
  });
  const skoky = [];
  let pred = await polozka();
  for (let i = 0; i < 12; i++) {
    await p.evaluate(() => document.querySelector('main')?.scrollBy(0, 60));
    await p.waitForTimeout(120);
    const po = await polozka();
    if (pred.top != null && po.top != null) skoky.push(Math.round((pred.top - po.top) - (po.scroll - pred.scroll)));
    pred = po;
  }
  tvrdi('T1: posun přes hranu lišty nic neposkočí (položka jede přesně s posunem)', skoky.length > 0 && skoky.every(d => Math.abs(d) <= 1), JSON.stringify(skoky));
  await p.evaluate(() => document.querySelector('main')?.scrollBy(0, 300));
  await p.waitForTimeout(400);
  const lista = await plovouciLista().count() ? await plovouciLista().evaluate(s => {
    const r = s.getBoundingClientRect();
    const cs = getComputedStyle(s);
    return { h: Math.round(r.height), neprusvitna: cs.backdropFilter !== 'none' || !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor), karetKategorii: s.querySelectorAll('.grid button, .grid a').length };
  }) : null;
  tvrdi('T1: plovoucí lišta Skladu je po posunu kompaktní (do 120 px, dva řádky), neprůsvitná a bez mřížky kategorií', !!lista && lista.h <= 120 && lista.neprusvitna && lista.karetKategorii === 0, JSON.stringify(lista));
  await p.evaluate(() => document.querySelector('main')?.scrollTo(0, 0));
  // Menu „···" vedle hlavní akce: panel zarovnaný k pravé hraně tlačítka dřív
  // na telefonu utekl z levého okraje a půlka položek byla mimo obrazovku.
  await p.locator('[data-plocha]').getByRole('button', { name: 'Další akce' }).first().click();
  const panel = p.getByRole('menu').first();
  await dokud(() => panel.isVisible(), 3000);
  await p.waitForTimeout(250);
  const r = await panel.evaluate(el => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), vw: document.documentElement.clientWidth, vh: window.innerHeight }; });
  tvrdi('T1: menu „···" na telefonu celé na obrazovce s okrajem (16 px)', r.l >= 15 && r.r <= r.vw - 15 && r.t >= 0 && r.b <= r.vh, JSON.stringify(r));
  const polozkyMenu = (await panel.getByRole('menuitem').allInnerTexts()).map(x => x.trim().split('\n')[0]);
  tvrdi('T1 (V05): v „···" jsou nahoře nová hlášení od týmu, je tam „Přidat položku" a Nakoupit se neopakuje',
    /^Hlášení od týmu \(1 nové\)/.test(polozkyMenu[0] ?? '') && polozkyMenu.includes('Přidat položku') && !polozkyMenu.some(x => x.startsWith('Nakoupit')), JSON.stringify(polozkyMenu));
  await panel.getByRole('menuitem', { name: 'Přidat položku' }).click();
  tvrdi('T1: …a otevře formulář Nová položka', await dokud(() => p.getByRole('dialog', { name: 'Nová položka' }).isVisible(), 3000));
  tvrdi('T1: formulář na telefonu nepřetéká', await bezPreteceni(p));
  await ctx.close();
}

// ---------------------------------------------------------------------------
// Zaměstnanec: Sklad
// ---------------------------------------------------------------------------
const BARISTA = roleMine('barista');

// 1–4, 7) Hlavička, nástroj, widgety, oprávnění baristy, úpravy, galerie, rozepsané množství.
{
  const { ctx, p, stav, chyby } = await kontext({ role: 'employee', fix: FIX_ZAM, mineData: BARISTA, dalsi: podvrh() });
  await otevri(p, ZAMESTNANEC, 'zamestnanec.sklad');
  const h = await h1(p);
  tvrdi('Z1: právě jeden h1 „Sklad", první nadpis plochy', h.pocet === 1 && h.prvniJeH1 && h.text === 'Sklad', JSON.stringify(h));
  const nastroj = widgetLi(p, 'nastroj');
  tvrdi('Z1: nástroj = Všechny položky, v klidu vidět', await nastroj.getByRole('heading', { name: 'Všechny položky' }).isVisible());
  tvrdi('Z1: nejvýš jedna limetka', await limetek(p) <= 1, `${await limetek(p)}×`);
  tvrdi('Z1: Inventura hlásí běžící počítání 1 z 3', (await widgetLi(p, 'sklad.inventura').innerText()).includes('1 z 3'));
  tvrdi('Z1: Zapsat novou věc a Nahlásit chybějící jsou tlačítka', await widgetLi(p, 'sklad.zapsat_novou').getByRole('button', { name: 'Zapsat novou věc', exact: true }).isVisible()
    && await widgetLi(p, 'sklad.nahlasit').getByRole('button', { name: 'Nahlásit chybějící', exact: true }).isVisible());
  tvrdi('Z1: v seznamu je návrh s chipem „čeká na potvrzení"', (await nastroj.innerText()).includes('čeká na potvrzení'));
  tvrdi('Z4: barista — žádný dotaz na hlášení, objednávky, receptury ani historii', dotazyNa(stav, ['/api/inventory/reports', '/api/orders', '/api/pos/usage', '/api/inventory/log']).length === 0,
    dotazyNa(stav, ['/api/inventory/reports', '/api/orders', '/api/pos/usage', '/api/inventory/log']).map(d => d.path).join(', '));
  await p.screenshot({ path: OUT + 'k69-b3-sklad-zam-desk.png', fullPage: true });

  // 7) Rozepsané množství přežije úpravy.
  const pole = nastroj.getByLabel(/^Množství — Mléko plnotučné/);
  await pole.fill('17');
  tvrdi('Z7: s rozepsanou změnou je „Uložit" povolené', await nastroj.getByRole('button', { name: 'Uložit' }).first().isEnabled().catch(() => false)
    || await nastroj.locator('button:has-text("Uložit"):not([disabled])').count() >= 1);
  await upravit(p).click();
  tvrdi('Z2: vstup do úprav', await dokud(() => vUpravach(p), 1500));
  tvrdi('Z2: nástroj je sbalený do zástupce bez „−"', await nastroj.getByText('Hlavní část stránky — v úpravách je sbalená.').isVisible() && await nastroj.locator('[data-odznak]').count() === 0);
  await nastroj.focus();
  await p.keyboard.press('Home');
  tvrdi('Z2: nástroj jde přesunout nad widgety', await dokud(async () => (await poradi(p))[0] === 'nastroj', 1500), JSON.stringify(await poradi(p)));
  await dokud(() => stav.puty.length > 0, 1500);
  tvrdi('Z2: …PUT s nástrojem nahoře', poradiPutu(stav.puty.at(-1))[0] === 'nastroj');
  await p.keyboard.press('ArrowDown');
  tvrdi('Z2: …a zpátky pod widget', await dokud(async () => (await poradi(p))[1] === 'nastroj', 1500));

  await lista(p).getByRole('button', { name: 'Přidat widget' }).click();
  const galerie = p.getByRole('dialog', { name: 'Přidat widget' });
  await dokud(() => galerie.isVisible(), 3000);
  await p.waitForTimeout(400);
  const gz = await galerie.innerText();
  tvrdi('Z3: galerie má Stav kategorie a K výrobě', gz.includes('Stav kategorie') && gz.includes('K výrobě'), gz.slice(0, 300));
  tvrdi('Z3: …a baristovi nenabízí vedoucí widgety skladu', !gz.includes('Nové věci od týmu') && !gz.includes('Hlášení ze skladu') && !gz.includes('Nákupní seznam') && !gz.includes('Hodnota zásob'));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  await hotovo(p).click().catch(() => {});
  await dokud(async () => !(await vUpravach(p)), 1500);
  tvrdi('Z7: rozepsané množství přežilo úpravy', await nastroj.getByLabel(/^Množství — Mléko plnotučné/).inputValue() === '17');

  // Nahlásit chybějící: okno s výběrem, odeslání POST.
  await widgetLi(p, 'sklad.nahlasit').getByRole('button', { name: 'Nahlásit chybějící', exact: true }).click();
  const okno = p.getByRole('dialog', { name: 'Nahlásit chybějící' });
  tvrdi('Z5: Nahlásit chybějící otevře okno s výběrem položek', await dokud(() => okno.isVisible(), 2000));
  await okno.getByRole('checkbox', { name: 'Nahlásit Ovesné mléko' }).click();
  await okno.getByRole('button', { name: /^Odeslat/ }).click();
  tvrdi('Z5: …odeslání pošle POST /api/inventory/reports', await dokud(() => stav.dotazy.some(d => d.m === 'POST' && d.path === '/api/inventory/reports'), 2000));
  tvrdi('Z: bez chyb v konzoli', chyby.length === 0, chyby.slice(0, 3).join(' | '));
  await ctx.close();
}

// 5) 500 na inventuře → chyba jen v Inventuře; 6) telefon 390 s použitelným zápisem.
{
  const { ctx, p, stav } = await kontext({ role: 'employee', fix: FIX_ZAM, mineData: BARISTA, viewport: { width: 390, height: 844 }, mobil: true, dalsi: podvrh() });
  stav.chyby['/api/stocktake'] = 500;
  await otevri(p, ZAMESTNANEC, 'zamestnanec.sklad');
  await p.waitForTimeout(800);
  tvrdi('ZE1: Inventura ukáže „Widget se nenačetl"', await widgetLi(p, 'sklad.inventura').getByText('Widget se nenačetl').isVisible());
  tvrdi('ZE1: jen ona — seznam a Docházející zásoby žijí', await p.locator('[data-plocha]').getByText('Widget se nenačetl').count() === 1
    && (await widgetLi(p, 'sklad.dochazi').innerText()).includes('Ovesné mléko'));
  tvrdi('ZT1: telefon 390 — žádné vodorovné přetečení', await bezPreteceni(p));
  // Review B3 (T9): scrollWidth nestačí — useknutá tlačítka uvnitř karty ho
  // nezvětší. Pravý okraj každého tlačítka nástroje ≤ pravý okraj jeho karty.
  const presahy = await widgetLi(p, 'nastroj').evaluate(li => {
    const out = [];
    for (const card of li.querySelectorAll('.card')) {
      const c = card.getBoundingClientRect();
      for (const b of card.querySelectorAll('button, input')) {
        const r = b.getBoundingClientRect();
        if (r.width === 0) continue;
        if (r.right > c.right + 0.5 || r.left < c.left - 0.5) out.push(`${b.getAttribute('aria-label') || b.textContent?.trim().slice(0, 20)} ${Math.round(r.left)}–${Math.round(r.right)} / karta ${Math.round(c.right)}`);
      }
    }
    return out;
  });
  tvrdi('ZT1: žádné tlačítko ani pole nástroje nepřečnívá kartu (390 px)', presahy.length === 0, presahy.slice(0, 4).join(' | '));
  const plus = widgetLi(p, 'nastroj').getByRole('button', { name: 'Přidat — Ovesné mléko' });
  await plus.scrollIntoViewIfNeeded();
  tvrdi('ZT1: krokovač v nástroji je vidět a klikatelný', await plus.isVisible() && await plus.isEnabled());
  await plus.click();
  const ulozit = widgetLi(p, 'nastroj').locator('button:has-text("Uložit"):not([disabled])').first();
  tvrdi('ZT1: …po změně jde uložit', await ulozit.isVisible());
  await p.screenshot({ path: OUT + 'k69-b3-sklad-zam-tel.png', fullPage: true });
  await ulozit.click();
  tvrdi('ZT1: …Uložit pošle PATCH /api/inventory/2', await dokud(() => stav.dotazy.some(d => d.m === 'PATCH' && d.path === '/api/inventory/2'), 2000));
  await ctx.close();
}

await konec();
void BASE;
