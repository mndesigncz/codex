// Štafeta 24. 12. 2026, kolo 2 — opravy nálezů testera (nalezy-1.md), ověřené v ukázce /demo.
//
// Každý blok hlídá jednu opravu v prohlížeči, kde jde o rozměry a chování, které test v Node nevidí:
//  N13 dok vedení na 320 px (de, pl, en) nepřeteče lištu
//  N14 dlouhý německý nadpis stránky neleze pod „···"
//  N17 přepínač měsíce v Rozvrhu vždy ukáže rok (390 cs, 320 de)
//  Vzhled 4 + N7 + N16 uzávěrka zaměstnance: kroky v toku stránky, po odeslání výsledek v obraze a zůstane
//  N2 částka s desetinnou čárkou v anglickém prohlížeči nenaroste stokrát
//  N6 chat na telefonu má viditelné Zpět
//  N25 pás Segmented není po načtení posunutý
//  N33 pruh ukázky klienta není uříznutý
//  N3/D8 mzdy za období jsou v Docházce i ve Financích stejné číslo
//  N4 nákupní seznam neobjedná totéž podruhé, N5 „Zahodit rozepsané?" má tlačítka 44 px
//  N15 zaměstnanec na 768 px, N22 Právě na směně na 320 px, N24 toast nekryje tlačítka okna
//  D2 „Pro účetní" v ukázce nespadne, D3 publikovaný rozvrh je „Publikováno", D4–D6, D7 nic neznámého
import { browser, tvrdi, konec, BASE, OUT, dokud } from './k68-spolecne.mjs';

const b = await browser();

async function demo(cesta, { w = 390, h = 844, locale = 'cs-CZ' } = {}) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, locale, isMobile: w < 700, hasTouch: w < 700 });
  const p = await ctx.newPage();
  const chyby = [];
  p.on('pageerror', e => chyby.push(String(e).slice(0, 200)));
  await p.goto(BASE + cesta, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => (window.__demoUdalosti ?? []).some(u => u.typ === 'demo-pripraveno'), null, { timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(500);
  return { ctx, p, chyby };
}
const udalosti = (p) => p.evaluate(() => window.__demoUdalosti ?? []);
const nezname = (p) => p.evaluate(() => window.__demoNezname ?? []);
const bezPreteceni = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

// N13) Dok vedení na 320 px: poslední položka končí uvnitř lišty a každá má aspoň 44 px.
for (const locale of ['de-DE', 'pl-PL', 'en-US']) {
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni', { w: 320, h: 700, locale });
  const m = await p.evaluate(() => {
    const n = document.querySelector('div.fixed.bottom-0 nav');
    if (!n) return null;
    const r = n.getBoundingClientRect();
    const t = [...n.querySelectorAll('button')].map(x => x.getBoundingClientRect());
    return { lista: [r.left, r.right], vlevo: Math.min(...t.map(x => x.left)), vpravo: Math.max(...t.map(x => x.right)), min: Math.min(...t.map(x => x.width)), sw: n.scrollWidth, cw: n.clientWidth };
  });
  tvrdi(`N13 ${locale} 320: položky doku jsou uvnitř lišty (${m && Math.round(m.vpravo)} ≤ ${m && Math.round(m.lista[1])}) a mají aspoň 44 px`,
    !!m && m.vpravo <= m.lista[1] + 0.5 && m.vlevo >= m.lista[0] - 0.5 && m.sw <= m.cw && m.min >= 44, JSON.stringify(m));
  tvrdi(`N13 ${locale} 320: bez vodorovného přetečení`, await bezPreteceni(p));
  await ctx.close();
}

// N14) Německý nadpis „Kassenabschlüsse" na 320 a 360 px končí před tlačítkem „···".
for (const w of [320, 360]) {
  const { ctx, p } = await demo('/demo?scena=uzaverka&role=vedeni', { w, h: 700, locale: 'de-DE' });
  const m = await p.evaluate(() => {
    const h = document.querySelector('[data-nadpis-stranky]');
    if (!h) return null;
    const rg = document.createRange(); rg.selectNodeContents(h);
    const t = rg.getBoundingClientRect();
    const tl = [...document.querySelectorAll('button')].filter(x => x.offsetParent).map(x => x.getBoundingClientRect())
      .filter(r => r.left > t.left + 100 && r.top < t.bottom && r.bottom > t.top);
    return { text: h.textContent, konec: Math.round(t.right), tlacitko: tl.length ? Math.round(Math.min(...tl.map(r => r.left))) : null };
  });
  tvrdi(`N14 de ${w}: nadpis „${m?.text}" končí na ${m?.konec}, tlačítko vedle začíná na ${m?.tlacitko}`, !!m && m.tlacitko != null && m.konec + 8 <= m.tlacitko, JSON.stringify(m));
  await ctx.close();
}

// N17) Přepínač měsíce v Rozvrhu: text je celý vidět a je v něm rok.
for (const [w, locale] of [[390, 'cs-CZ'], [320, 'de-DE'], [320, 'cs-CZ']]) {
  const { ctx, p } = await demo('/demo?scena=rozvrh&role=vedeni', { w, h: 760, locale });
  const m = await p.evaluate(() => {
    const e = [...document.querySelectorAll('[data-mesic-stupen]')].find(x => x.offsetParent);
    if (!e) return null;
    const vid = e.querySelector('[aria-hidden]:not(.invisible)');
    const rg = document.createRange(); rg.selectNodeContents(vid ?? e.firstChild);
    const t = rg.getBoundingClientRect(), r = e.getBoundingClientRect();
    return { text: (vid ?? e.firstChild).textContent, stupen: e.getAttribute('data-mesic-stupen'), vejde: t.left >= r.left - 0.5 && t.right <= r.right + 0.5, cely: e.innerText };
  });
  tvrdi(`N17 ${locale} ${w}: měsíc „${m?.text}" je vidět celý a s rokem`, !!m && m.vejde && /20\d\d/.test(m.text), JSON.stringify(m));
  tvrdi(`N17 ${locale} ${w}: bez vodorovného přetečení`, await bezPreteceni(p));
  if (w === 320 && locale === 'de-DE') await p.screenshot({ path: `${OUT}s2-n17-de-320.png` });
  await ctx.close();
}

// Vzhled 4 + N16 + N7) Uzávěrka zaměstnance na telefonu.
{
  const { ctx, p, chyby } = await demo('/demo?scena=uzaverka&role=zamestnanec');
  const kroky = p.locator('[data-kroky-uzaverky]');
  tvrdi('V4: kroky uzávěrky stojí v toku stránky (ne fixed ani sticky)', await kroky.evaluate(l => {
    for (let e = l; e && e !== document.body; e = e.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(e).position)) return false;
    return true;
  }));
  await p.getByRole('button', { name: /^Hotovo: Vynést koš/ }).click();
  await dokud(() => p.getByText('uzávěrka je odemčená').isVisible(), 5000);
  await p.getByRole('button', { name: 'Předvyplnit z pokladny' }).click().catch(() => {});
  await p.waitForTimeout(400);
  for (let i = 0; i < 4 && !(await kroky.innerText()).includes('Krok 4 z 4'); i++) {
    await kroky.getByRole('button', { name: /Další krok/ }).click();
    await p.waitForTimeout(250);
  }
  // N16: trojciferný počet bankovek je v poli vidět celý.
  await p.getByRole('tab', { name: 'Spočítat bankovky' }).click();
  const pocet = p.getByLabel(/^Počet kusů 100 /).first();
  await pocet.fill('125');
  tvrdi('N16: počet bankovek „125" se do pole vejde celý', await pocet.evaluate(e => e.scrollWidth <= e.clientWidth + 1), await pocet.evaluate(e => `${e.scrollWidth} > ${e.clientWidth}`));
  await p.screenshot({ path: `${OUT}s2-n16-bankovky.png` });
  await pocet.fill('');
  await p.getByRole('tab', { name: 'Zadat celkem' }).click();
  const ocekavany = await p.evaluate(() => {
    const m = /Očekávaný stav kasy\s*\n?\s*(−?[\d\s ]+)\s*Kč/.exec(document.querySelector('main')?.innerText ?? '');
    return m ? m[1].replace(/[\s ]/g, '') : null;
  });
  await p.getByLabel(/Skutečný stav kasy/).fill(String(ocekavany ?? 0));
  tvrdi('V4: na posledním kroku kroky nenabízejí „Další krok" a hned pod nimi je odeslání', (await kroky.innerText()).includes('Krok 4 z 4') && !(await kroky.getByRole('button', { name: /Další krok/ }).count()));
  await p.getByRole('button', { name: 'Odeslat uzávěrku' }).click();
  for (let i = 0; i < 3 && !(await udalosti(p)).some(u => u.akce === 'uzaverka-odeslana'); i++) {
    const dal = p.getByRole('dialog').getByRole('button').filter({ hasText: /Odeslat|Pokračovat|Potvrdit/ }).first();
    if (await dal.isVisible().catch(() => false)) await dal.click();
    await p.waitForTimeout(600);
  }
  tvrdi('N7: uzávěrka odešla', await dokud(async () => (await udalosti(p)).some(u => u.akce === 'uzaverka-odeslana'), 5000));
  const vysledek = p.locator('[data-vysledek-uzaverky]');
  const vObraze = () => vysledek.evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }).catch(() => false);
  tvrdi('N7: potvrzení „Uzávěrka byla odeslána" je po odeslání celé v obraze', await dokud(vObraze, 4000) && /odeslán/.test(await vysledek.innerText()));
  await p.screenshot({ path: `${OUT}s2-n7-po-odeslani.png` });
  await p.waitForTimeout(5000);
  tvrdi('N7: potvrzení tam je i po pěti vteřinách (dřív zmizelo po čtyřech)', await vysledek.isVisible());
  // Po odeslané uzávěrce formulář buď zmizí (dnešek je hotový), nebo začíná znovu od prvního kroku.
  tvrdi('N7: průvodce nezůstal na posledním kroku', !(await kroky.isVisible().catch(() => false)) || (await kroky.innerText()).includes('Krok 1 z'));
  tvrdi('V4/N7: bez chyb stránky', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

// N6) Chat na telefonu: Zpět v otevřené konverzaci má ikonu.
{
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni');
  await p.locator('div.fixed.bottom-0 nav').getByRole('button', { name: /Chat/ }).click();
  await p.waitForTimeout(600);
  const prvni = p.locator('main').getByRole('button').filter({ hasText: /Tomáš|Eliška|Tým|Petra|Jakub|Adam/ }).first();
  await prvni.click();
  const zpet = p.locator('[data-chat-zpet]');
  tvrdi('N6: Zpět v konverzaci je vidět a má ikonu', await dokud(() => zpet.isVisible(), 4000)
    && await zpet.evaluate(e => { const s = e.querySelector('svg'); const r = s?.getBoundingClientRect(); return !!s && r.width >= 14 && s.querySelectorAll('path, polyline, line').length > 0 && !e.textContent.trim(); }));
  await p.screenshot({ path: `${OUT}s2-n6-chat.png` });
  await ctx.close();
}

// N33) Pruh ukázky klienta na 390 px: věta je vidět celá.
{
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'cs-CZ', isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.goto(BASE + '/client/demo', { waitUntil: 'networkidle' });
  const veta = p.getByText('Ukázka Managero client · vymyšlený host a podniky');
  tvrdi('N33: pruh ukázky klienta není uříznutý', await dokud(() => veta.isVisible(), 5000) && await veta.evaluate(e => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1));
  await ctx.close();
}

// D2 + D7 + N25) „Pro účetní" v ukázce nespadne a ukáže čísla; nic neznámého; Segmented není posunutý.
{
  const { ctx, p, chyby } = await demo('/demo?scena=prehled&role=vedeni', { w: 1280, h: 900 });
  await p.locator('aside').getByRole('button', { name: 'Pro účetní' }).click();
  tvrdi('D2: „Pro účetní" se vykreslí (nadpis a náhled podkladů)', await dokud(async () => /Uzávěrky|uzávěr/i.test(await p.locator('main').innerText()) && (await p.locator('main').innerText()).length > 400, 6000), (await p.locator('main').innerText()).slice(0, 200));
  tvrdi('D2: bez pádu stránky', chyby.length === 0, chyby.join(' | '));
  await p.screenshot({ path: `${OUT}s2-d2-ucetni.png` });
  for (const jmeno of ['Odměny', 'Tým', 'Sklad', 'Finance']) {
    const pol = p.locator('aside').getByRole('button', { name: jmeno, exact: true });
    if (await pol.count()) { await pol.first().click(); await p.waitForTimeout(900); }
  }
  tvrdi('D7: ukázka zná všechny adresy, které tyhle stránky volají', (await nezname(p)).length === 0, (await nezname(p)).join(', '));
  await ctx.close();
}
for (const [scena, locale] of [['sklad', 'de-DE'], ['uzaverka', 'cs-CZ']]) {
  const { ctx, p } = await demo(`/demo?scena=${scena}&role=vedeni`, { w: 320, h: 700, locale });
  const posun = await p.evaluate(() => [...document.querySelectorAll('[role=tablist]')].filter(e => e.offsetParent).map(e => Math.round(e.scrollLeft)));
  tvrdi(`N25 ${scena} ${locale} 320: žádný pás záložek není po načtení posunutý (${posun.join(', ')})`, posun.length > 0 && posun.every(x => x === 0 || x > 8), posun.join(','));
  await ctx.close();
}

// D3) Publikovaný rozvrh je v ukázce „Publikováno".
{
  const { ctx, p } = await demo('/demo?scena=rozvrh&role=vedeni', { w: 1280, h: 900 });
  const stav = () => p.locator('[data-publikace]').first().getAttribute('data-publikace').catch(() => null);
  const pred = await stav();
  await p.evaluate(async () => { await fetch('/api/schedule/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: window.__demoStav().dnes.slice(0, 7) }) }); });
  const mesic = await p.evaluate(() => window.__demoStav().dnes.slice(0, 7));
  const pub = await p.evaluate(async (m) => (await (await fetch(`/api/schedule?month=${m}`)).json()).publication, mesic);
  tvrdi(`D3: po publikování vrací rozvrh ukázky stav publikace (před: ${pred})`, !!pub && typeof pub.publishedAt === 'string' && pub.zmeneno === false, JSON.stringify(pub));
  await ctx.close();
}

// V4 na 320 px) Řada kroků se do karty vejde ve všech jazycích (cs „Další krok" dřív vyjel o 20 px ven).
for (const locale of ['cs-CZ', 'de-DE', 'pl-PL']) {
  const { ctx, p } = await demo('/demo?scena=uzaverka&role=zamestnanec', { w: 320, h: 700, locale });
  const kroky = p.locator('[data-kroky-uzaverky]');
  await kroky.waitFor({ timeout: 8000 });
  await kroky.getByRole('button').last().click();
  await p.waitForTimeout(300);
  const m = await kroky.evaluate(l => {
    const r = l.getBoundingClientRect();
    return [...l.querySelectorAll('button, span[aria-live]')].map(e => { const b = e.getBoundingClientRect(); return { t: e.innerText, ok: b.left >= r.left - 0.5 && b.right <= r.right + 0.5 && b.right <= innerWidth, h: Math.round(b.height), tl: e.tagName }; });
  });
  tvrdi(`V4 ${locale} 320: Zpět, počitadlo i Další krok jsou celé v kartě`, m.length === 3 && m.every(x => x.ok), JSON.stringify(m));
  tvrdi(`V4 ${locale} 320: tlačítka kroků mají aspoň 44 px`, m.filter(x => x.tl === 'BUTTON').every(x => x.h >= 44), JSON.stringify(m));
  tvrdi(`V4 ${locale} 320: bez vodorovného přetečení`, await bezPreteceni(p));
  if (locale === 'de-DE') await p.screenshot({ path: `${OUT}s2-v4-de-320.png` });
  await ctx.close();
}

// N2) Částka pohybu kasy s desetinnou čárkou: stejný výsledek v českém, německém i anglickém prohlížeči.
for (const locale of ['cs-CZ', 'de-DE', 'en-US']) {
  const { ctx, p } = await demo('/demo?scena=uzaverka&role=zamestnanec', { locale });
  const kroky = p.locator('[data-kroky-uzaverky]');
  for (let i = 0; i < 2; i++) { await kroky.getByRole('button').last().click(); await p.waitForTimeout(250); }
  tvrdi(`N2 ${locale}: ve formuláři uzávěrky není žádné pole type="number"`, await p.evaluate(() => document.querySelectorAll('form input[type=number]').length === 0));
  const viditelna = p.locator('form input:visible');
  const castka = viditelna.nth(0), duvod = viditelna.nth(1);
  tvrdi(`N2 ${locale}: pole částky je textové s číselnou klávesnicí`, await castka.evaluate(e => e.type === 'text' && ['numeric', 'decimal'].includes(e.inputMode)), await castka.evaluate(e => `${e.type}/${e.inputMode}/${e.getAttribute('aria-label')}`));
  await duvod.fill('Citrony');
  await castka.fill('123,50');
  await castka.press('Enter');
  const radek = p.locator('[data-pohyb]').first();
  const text = (await dokud(() => radek.isVisible(), 3000)) ? (await radek.innerText()).replace(/\s+/g, ' ') : '';
  tvrdi(`N2 ${locale}: „123,50" je pohyb za 124, ne za 12 350 („${text}")`, /12[34]/.test(text) && !/12[\s .,]?350/.test(text), text);
  await ctx.close();
}

// N3 + D8) Mzdy za stejné období: Docházka (dva widgety) a Finance ukazují totéž číslo.
{
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni', { w: 1280, h: 1000 });
  await p.locator('aside').getByRole('button', { name: 'Docházka', exact: true }).click();
  const castka = (sel, stitek) => p.evaluate(([s, st]) => {
    const t = (document.querySelector(s)?.innerText ?? '').replace(/\u00a0|\u202f/g, ' ');
    const m = new RegExp(st + '\\s*\\n\\s*([\\d ]+) Kč').exec(t);
    return m ? m[1].replace(/ /g, '') : null;
  }, [sel, stitek]);
  await dokud(async () => !!(await castka('li[data-widget="dochazka.mzdy_za_obdobi"]', 'Mzdové náklady')) && !!(await castka('li[data-widget="dochazka.souhrn_hodin"]', 'Mzdy')), 8000);
  const a = await castka('li[data-widget="dochazka.mzdy_za_obdobi"]', 'Mzdové náklady');
  const c = await castka('li[data-widget="dochazka.souhrn_hodin"]', 'Mzdy');
  tvrdi(`N3: Mzdy za období (${a}) = Souhrn hodin › Mzdy (${c})`, !!a && a === c && Number(a) > 0);
  await p.locator('aside').getByRole('button', { name: 'Finance', exact: true }).click();
  const fin = await dokud(async () => (await p.locator('main').innerText()).replace(/\u00a0|\u202f/g, ' ').replace(/ (?=\d{3})/g, '').includes(`${a} Kč`), 8000);
  tvrdi(`D8: Finance ukazují stejné mzdy jako Docházka (${a} Kč)`, fin);
  await ctx.close();
}

// N4) Nákupní seznam: co je objednané, podruhé objednat nejde.
{
  const { ctx, p } = await demo('/demo?scena=sklad&role=vedeni');
  const objednavek = () => p.evaluate(() => window.__demoStav().objednavky.filter(o => o.status === 'ordered').length);
  const pred = await objednavek();
  await p.getByRole('button', { name: /Nakoupit/ }).first().click();
  const tl = p.getByRole('dialog').locator('[data-objednat]');
  await tl.click();
  tvrdi('N4: první klepnutí objednávku vytvoří', await dokud(async () => (await objednavek()) > pred, 4000));
  // Po objednání se okno samo zavře; otevřít znovu, jako by člověk klepl na „Nakoupit" podruhé.
  await p.waitForTimeout(1500);
  // Štafeta kolo 3: po objednání všeho je na telefonu limetkou zase „Přidat položku" a seznam je v „···" jako „Nákupní seznam".
  if (!(await p.getByRole('dialog').first().isVisible().catch(() => false))) {
    const vHlavicce = p.locator('main').getByRole('button', { name: /^(Nakoupit|Nákupní seznam)/ }).first();
    if (await vHlavicce.isVisible().catch(() => false)) await vHlavicce.click();
    else { await p.locator('main').getByRole('button', { name: 'Další akce', exact: true }).first().click(); await p.getByRole('menuitem', { name: /^Nákupní seznam/ }).click(); }
    await p.waitForTimeout(600);
  }
  const tl2 = p.getByRole('dialog').locator('[data-objednat]');
  // Objednávky vznikají po dodavatelích jedna za druhou — počká se, až okno doobjednává.
  tvrdi('N4: podruhé je tlačítko „Vše je objednané" a zamčené', await dokud(async () => /Vše je objednané/.test(await tl2.innerText().catch(() => '')), 8000) && await tl2.isDisabled());
  const po = await objednavek();
  tvrdi('N4: okno říká, kolik položek už je objednaných', /objednan/.test(await p.getByRole('dialog').locator('[data-uz-objednano]').first().innerText().catch(() => '')));
  await tl2.click({ force: true, timeout: 1500 }).catch(() => {});
  await p.waitForTimeout(500);
  tvrdi(`N4: druhá objednávka téhož nevznikla (${po} → ${await objednavek()})`, (await objednavek()) === po);
  await ctx.close();
}

// N5) „Zahodit rozepsané?" na telefonu: tlačítka mají aspoň 44 px.
{
  const { ctx, p } = await demo('/demo?scena=tym&role=vedeni');
  await p.getByRole('button', { name: /Pozvat/ }).first().click();
  const d = p.getByRole('dialog').first();
  await d.locator('input').first().fill('nekdo@example.com');
  await d.getByRole('button', { name: 'Zavřít' }).first().click();
  const vysky = await dokud(() => p.locator('[data-discard-akce] button').first().isVisible(), 3000)
    ? await p.locator('[data-discard-akce] button').evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().height))) : [];
  tvrdi(`N5: tlačítka „Zahodit rozepsané?" mají aspoň 44 px (${vysky.join(', ')})`, vysky.length === 2 && vysky.every(v => v >= 44), vysky.join(','));
  await ctx.close();
}

// N15) Zaměstnanec na 768 px: pás je zúžený a pole účtu mají rozumnou šířku.
{
  const { ctx, p } = await demo('/demo?scena=prehled&role=zamestnanec', { w: 768, h: 1024 });
  const pas = await p.evaluate(() => Math.round(document.querySelector('aside')?.getBoundingClientRect().width ?? 0));
  tvrdi(`N15: postranní pás zaměstnance je na 768 px zúžený (${pas} px)`, pas > 0 && pas < 120);
  await p.locator('aside').getByRole('button', { expanded: false }).last().click();
  await p.waitForTimeout(400);
  await p.evaluate(() => [...document.querySelectorAll('[role=menuitem]')].find(e => /Nastavení/.test(e.textContent))?.click());
  const sirky = await dokud(() => p.locator('#nast-email').isVisible(), 5000)
    ? await p.evaluate(() => [...document.querySelectorAll('#nast-jmeno, #nast-email, #nast-telefon, #nast-pozice')].map(e => Math.round(e.getBoundingClientRect().width))) : [];
  tvrdi(`N15: pole Jméno, E-mail, Telefon a Pozice mají aspoň 200 px (${sirky.join(', ')})`, sirky.length === 4 && sirky.every(x => x >= 200), sirky.join(','));
  await ctx.close();
}

// N22) Právě na směně na 320 a 390 px: jméno na jednom řádku, příchod celý, jedno „Ukončit".
for (const w of [320, 390]) {
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni', { w, h: 760 });
  await p.locator('div.fixed.bottom-0 nav').getByRole('button', { name: 'Více' }).click();
  await p.getByRole('button', { name: /Docházka/ }).first().click();
  await dokud(() => p.locator('[data-prichod-telefon]').first().isVisible(), 6000);
  const r = await p.evaluate(() => [...document.querySelectorAll('[data-prichod-telefon]')].map(e => {
    const li = e.closest('.list-row'); const t = li.querySelector('.list-titul').getBoundingClientRect();
    return { titul: Math.round(t.width), radku: Math.round(t.height / 21), prichod: e.scrollWidth <= e.clientWidth + 1, tlacitek: [...li.querySelectorAll('button')].filter(x => x.offsetParent).length };
  }));
  tvrdi(`N22 ${w}: jméno má místo (${r.map(x => x.titul).join(', ')} px) na jednom řádku, příchod je celý a „Ukončit" jen jednou`,
    r.length > 0 && r.every(x => x.titul >= 100 && x.radku <= 1 && x.prichod && x.tlacitek === 1), JSON.stringify(r));
  tvrdi(`N22 ${w}: bez vodorovného přetečení`, await bezPreteceni(p));
  await ctx.close();
}

// N24) Toast nekryje tlačítka otevřeného okna (telefon).
{
  const { ctx, p } = await demo('/demo?scena=ukoly&role=vedeni');
  const pole = p.getByPlaceholder(/Přidat úkol/).first();
  await pole.click(); await pole.fill('Vyčistit mlýnek'); await p.keyboard.press('Enter');
  await dokud(() => p.locator('.toast-misto').isVisible(), 3000);
  const tl = p.getByRole('button', { name: 'Vyčistit mlýnek' });
  await dokud(async () => (await tl.count()) > 0, 3000);
  for (let i = 0; i < await tl.count(); i++) { await tl.nth(i).click().catch(() => {}); await p.waitForTimeout(250); if (await p.getByRole('dialog').count()) break; }
  await p.waitForTimeout(700);
  const m = await p.evaluate(() => {
    const t = document.querySelector('.toast-misto')?.firstElementChild?.getBoundingClientRect();
    const d = document.querySelector('[role=dialog]');
    if (!t || !d) return null;
    const kryje = [...d.querySelectorAll('button, a, input, textarea')].filter(e => e.offsetParent).filter(e => { const r = e.getBoundingClientRect(); return r.bottom > t.top && r.top < t.bottom && r.right > t.left && r.left < t.right; }).map(e => (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 20));
    return { toast: [Math.round(t.top), Math.round(t.bottom)], kryje };
  });
  tvrdi('N24: toast je vidět zároveň s oknem a nekryje žádné jeho tlačítko ani pole', !!m && m.kryje.length === 0, JSON.stringify(m));
  await p.screenshot({ path: `${OUT}s2-n24-toast.png` });
  await ctx.close();
}

// D4 + D5 + D6) Ukázka: úkol s fotkou, desetinné množství, Zeď díků pro zaměstnance.
{
  const { ctx, p } = await demo('/demo?scena=ukoly&role=vedeni');
  const r = await p.evaluate(async () => {
    const j = async (u, o) => { const x = await fetch(u, o); return { s: x.status, d: await x.json() }; };
    const H = { 'Content-Type': 'application/json' };
    const novy = await j('/api/tasks', { method: 'POST', headers: H, body: JSON.stringify({ title: 'Vyfotit vitrínu', requirePhoto: true, dueDate: window.__demoStav().dnes }) });
    const bez = await j('/api/tasks', { method: 'PATCH', headers: H, body: JSON.stringify({ id: novy.d.id, status: 'done' }) });
    const up = await j('/api/upload', { method: 'POST', body: new FormData() });
    const s = await j('/api/tasks', { method: 'PATCH', headers: H, body: JSON.stringify({ id: novy.d.id, status: 'done', completionPhotoUrl: up.d.url }) });
    const fmt = await j('/api/inventory/format');
    return { chce: novy.d.requirePhoto, bez: bez.s, sFotkou: s.d.status, foto: s.d.completionPhoto, fmt: fmt.d };
  });
  tvrdi('D4: úkol s „Vyžadovat fotku" ji v ukázce opravdu chce (bez fotky 400, s fotkou hotovo)', r.chce === true && r.bez === 400 && r.sFotkou === 'done' && !!r.foto, JSON.stringify(r));
  tvrdi('D5: sklad ukázky bere desetinná množství', r.fmt?.mnozstvi === true && r.fmt?.prahy === true, JSON.stringify(r.fmt));
  await ctx.close();
  const z = await demo('/demo?scena=prehled&role=zamestnanec');
  const zed = await z.p.evaluate(async () => { const x = await fetch('/api/rewards/awards?zed=1&limit=30'); return { s: x.status, d: await x.json() }; });
  tvrdi('D6: Zeď díků se zaměstnanci v ukázce načte (díky, příspěvek, kolegové)', zed.s === 200 && zed.d.awards?.length > 0 && zed.d.prispevek?.mesicni > 0 && zed.d.kolegove?.length > 0, JSON.stringify(zed).slice(0, 200));
  await z.ctx.close();
}

await konec();
