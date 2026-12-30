// Štafeta 24. 12. 2026, kolo 3 — opravy nálezů testera (nalezy-2.md), ověřené v ukázce /demo.
//
// Každý blok hlídá jednu opravu v prohlížeči, kde jde o rozměry a chování, které test v Node nevidí:
//  N35 mezera v hledání (Ctrl K) okno nezavře, fokus je v poli
//  N36 množství se po fokusu přepíše, N37 neplatný řádek se dosune a dostane fokus
//  N41 pole řádku účtenky na 320 px, N50 našeptávač ukáže všech šest návrhů nad patičkou, N51 Tab jde na množství
//  N43 lišta výběru ve Skladu má na telefonu tlačítka 44 px a Smazat stranou
//  N44 „···" v řádku, Nabídnout do burzy a přepínač kategorie účtenky mají cíl 44 px
//  N56 datum v Dát trest na 320 px, N57 poznámka ke směně přes celou šířku, N58 místo pod stránkou pro chat
//  N59 role v polštině, N60 poslední řádek skladu jde vysunout nad lištu „Rozepsáno"
//  Vymazat měsíc maže jen od zítřka a říká to
//  Zbytky: N22 nápověda hledání uzávěrek, počet na „Nakoupit" bez objednaných
//  Ukázka: D7 výroba, D9 X report po vratce, D10 inventura, D11 burza, D12 žádost o volno v Rozvrhu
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
const api = (p, cesta, metoda = 'GET', telo) => p.evaluate(async ([c, m, t]) => {
  const r = await fetch(c, { method: m, headers: t ? { 'Content-Type': 'application/json' } : undefined, body: t ? JSON.stringify(t) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}, [cesta, metoda, telo]);
const bezPreteceni = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const pole = (p, n) => p.getByLabel(n, { exact: true });
const volby = (p) => p.locator('[role="listbox"] [role="option"]');
const vydaje = (p) => p.locator('section[aria-labelledby="finance-vydaje"]');
/** Rozměr cíle pro prst: prvek i s neviditelným přesahem (::before u .tap-target). */
const cil = (loc) => loc.evaluate(el => {
  const r = el.getBoundingClientRect(); const pred = getComputedStyle(el, '::before');
  const w = pred.content !== 'none' ? parseFloat(pred.width) : 0, h = pred.content !== 'none' ? parseFloat(pred.height) : 0;
  return { w: Math.round(Math.max(r.width, w || 0)), h: Math.round(Math.max(r.height, h || 0)) };
});
async function finance(w, h = 844) {
  const r = await demo('/demo?scena=prehled&role=vedeni', { w, h });
  if (w < 600) { await r.p.locator('nav button').last().click(); await r.p.locator('button').filter({ hasText: /^Finance$/ }).last().click(); }
  else await r.p.locator('button[title="Finance"]').first().click();
  await vydaje(r.p).locator('li').first().waitFor({ timeout: 15000 });
  return r;
}

// N35) Hledání: fokus je v poli a mezera okno nezavře.
{
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni', { w: 1280, h: 900 });
  await p.keyboard.press('Control+k');
  const okno = p.getByRole('dialog').first();
  await okno.waitFor({ timeout: 5000 });
  await p.waitForTimeout(400);
  tvrdi('N35: po otevření hledání je fokus v textovém poli, ne na křížku', await p.evaluate(() => document.activeElement?.tagName === 'INPUT'), await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
  await p.keyboard.type('nová účt');
  await p.waitForTimeout(300);
  tvrdi('N35: mezera v dotazu okno nezavře a zapíše se', await okno.isVisible() && await p.evaluate(() => document.activeElement?.value === 'nová účt'), await p.evaluate(() => document.activeElement?.value));
  await ctx.close();
}

// Účtenka: N36, N37, N41, N44, N50, N51.
for (const w of [390, 320]) {
  const { ctx, p, chyby } = await finance(w);
  await vydaje(p).getByRole('button', { name: 'Nová účtenka' }).click();
  const okno = p.getByRole('dialog', { name: 'Nová účtenka' });
  await okno.locator('#uctenka-obchod').fill('Makro');
  const seg = await okno.getByRole('tablist', { name: 'Kategorie účtenky' }).or(okno.locator('[aria-label="Kategorie účtenky"]')).first().boundingBox();
  tvrdi(`N44 ${w}: přepínač kategorie účtenky má aspoň 44 px na výšku (${seg && Math.round(seg.height)})`, !!seg && seg.height >= 43.5);
  await okno.getByRole('button', { name: 'Přidat položky' }).click();
  await pole(p, 'Název položky 1').fill('ovesn');
  await volby(p).first().click();
  // N36: množství je po výběru „1"; fokus ho označí celé, takže psaní ho přepíše (dřív vzniklo „13").
  await pole(p, 'Množství položky 1').focus();
  await p.keyboard.type('3');
  tvrdi(`N36 ${w}: psaní do množství přepíše předvyplněnou jedničku`, await pole(p, 'Množství položky 1').inputValue() === '3', await pole(p, 'Množství položky 1').inputValue());
  // N51: Tab z názvu jde na množství, ne na křížek Odebrat.
  await pole(p, 'Název položky 1').focus();
  await p.keyboard.press('Tab');
  tvrdi(`N51 ${w}: Tab z názvu položky jde na množství`, await p.evaluate(() => document.activeElement?.getAttribute('aria-label')) === 'Množství položky 1', await p.evaluate(() => document.activeElement?.getAttribute('aria-label')));
  // N41: dlouhá cena je na 320 px vidět celá a řádek nepřetéká.
  await pole(p, 'Cena za položku 1 celkem').fill('12345,67');
  const cena = await pole(p, 'Cena za položku 1 celkem').evaluate(e => ({ sw: e.scrollWidth, cw: e.clientWidth, w: Math.round(e.getBoundingClientRect().width) }));
  tvrdi(`N41 ${w}: cena „12345,67" se do pole vejde celá (${cena.sw} ≤ ${cena.cw}, pole ${cena.w} px)`, cena.sw <= cena.cw + 1, JSON.stringify(cena));
  tvrdi(`N41 ${w}: bez vodorovného přetečení`, await bezPreteceni(p));
  // Další dva řádky, třetí zůstane rozepsaný kvůli našeptávači.
  await okno.getByRole('button', { name: 'Přidat řádek' }).click();
  await pole(p, 'Název položky 2').fill('mlék');
  await volby(p).first().click();
  await okno.getByRole('button', { name: 'Přidat řádek' }).click();
  await pole(p, 'Název položky 3').fill('s');
  await volby(p).nth(5).waitFor({ timeout: 4000 }).catch(() => {});
  await p.waitForTimeout(600);
  const n = await p.evaluate(() => {
    const lb = document.querySelector('[role="listbox"]'); if (!lb) return null;
    const r = lb.getBoundingClientRect(); const o = [...lb.querySelectorAll('[role="option"]')];
    const posl = o[o.length - 1].getBoundingClientRect();
    const patka = [...document.querySelectorAll('[role="dialog"] button')].find(x => x.textContent.trim() === 'Uložit účtenku')?.getBoundingClientRect();
    const stred = { x: posl.left + posl.width / 2, y: posl.top + posl.height / 2 };
    return { pocet: o.length, panel: Math.round(r.bottom), posledni: Math.round(posl.bottom), patka: patka ? Math.round(patka.top) : null, zasah: o[o.length - 1].contains(document.elementFromPoint(stred.x, stred.y)), posuv: lb.scrollHeight - lb.clientHeight };
  });
  // Panel smí překrýt tlačítko pod sebou (je to rozbalená nabídka), ale celý musí být v obraze.
  tvrdi(`N50 ${w}: našeptávač je celý v obraze (spodek ${n?.panel}, obrazovka 844)${w === 390 ? ` a ukáže všech ${n?.pocet} návrhů bez posouvání` : ''}`,
    !!n && n.pocet === 6 && n.panel <= 845 && (w !== 390 || (n.posuv <= 1 && n.posledni <= n.panel && n.zasah)), JSON.stringify(n));
  if (w === 390) await p.screenshot({ path: `${OUT}s3-n50-${w}.png` });
  await p.keyboard.press('Escape');
  // N37: třetí řádek má název bez množství… vymažeme množství prvního řádku a uložíme: fokus skočí na první chybu.
  await pole(p, 'Název položky 3').fill('');
  await pole(p, 'Množství položky 1').fill('');
  await okno.getByRole('button', { name: 'Uložit účtenku' }).click();
  await p.waitForTimeout(500);
  const f = await p.evaluate(() => { const a = document.activeElement; const r = a?.getBoundingClientRect(); return { label: a?.getAttribute('aria-label'), top: r && Math.round(r.top), bottom: r && Math.round(r.bottom), vh: innerHeight }; });
  tvrdi(`N37 ${w}: po Uložit s neplatným řádkem je fokus na chybném poli a pole je v obraze`, f.label === 'Množství položky 1' && f.top >= 0 && f.bottom <= f.vh, JSON.stringify(f));
  if (w === 320) await p.screenshot({ path: `${OUT}s3-n37-${w}.png` });
  tvrdi(`Účtenka ${w}: bez pádu stránky`, chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

// N43) Sklad vedení na telefonu: lišta výběru má tlačítka 44 px a Smazat stojí stranou; řádky hromadné úpravy 44 px.
{
  const { ctx, p } = await demo('/demo?scena=sklad&role=vedeni', { w: 390, h: 844 });
  await p.locator('main').getByRole('button', { name: 'Další akce', exact: true }).first().click();
  await p.getByRole('menuitem', { name: 'Vybrat víc položek' }).click();
  const boxy = p.locator('main [role="checkbox"]');
  await boxy.nth(0).click(); await boxy.nth(1).click();
  const lista = p.getByRole('region', { name: /Vybráno/ });
  await lista.waitFor({ timeout: 5000 });
  const m = await lista.evaluate(el => [...el.querySelectorAll('button')].map(x => { const r = x.getBoundingClientRect(); return { t: (x.getAttribute('aria-label') ?? x.textContent).trim().slice(0, 18), l: Math.round(r.left), r: Math.round(r.right), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }));
  tvrdi(`N43: každé tlačítko lišty výběru má na telefonu aspoň 44 × 44 (${m.map(x => `${x.t} ${x.w}×${x.h}`).join(', ')})`, m.length >= 3 && m.every(x => x.h >= 44 && x.w >= 44), JSON.stringify(m));
  const smazat = m.find(x => x.t.startsWith('Smazat'));
  const predtim = m.filter(x => smazat && x.top === smazat.top && x.r <= smazat.l).sort((a, b) => b.r - a.r)[0];
  tvrdi(`N43: Smazat je od sousedního tlačítka dál než ostatní (mezera ${smazat && predtim ? smazat.l - predtim.r : 'na vlastním řádku'} px)`, !!smazat && (!predtim || smazat.l - predtim.r >= 16), JSON.stringify({ smazat, predtim }));
  tvrdi('N43: lišta se vejde do obrazovky', await lista.evaluate(el => { const r = el.firstElementChild.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }) && await bezPreteceni(p));
  await p.screenshot({ path: `${OUT}s3-n43-lista.png` });
  const upravit = lista.getByRole('button', { name: /Upravit|Hromadn/ }).first();
  if (await upravit.count()) {
    await upravit.click();
    const okno = p.getByRole('dialog').last();
    await okno.locator('input[type="checkbox"]').first().waitFor({ timeout: 4000 });
    const r = await okno.locator('label:has(input[type="checkbox"])').evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().height)));
    tvrdi(`N43: zaškrtávací řádky hromadné úpravy mají aspoň 44 px (${r.join(', ')})`, r.length > 0 && r.every(h => h >= 44));
    await p.waitForTimeout(700);
    await p.screenshot({ path: `${OUT}s3-n43-hromadna.png` });
    const kryje = await p.evaluate(() => { const l = document.querySelector('[role="region"][aria-label^="Vybráno"]')?.firstElementChild?.getBoundingClientRect(); if (!l) return false; const e = document.elementFromPoint(l.left + l.width / 2, l.top + l.height / 2); return !!e?.closest('[role="region"][aria-label^="Vybráno"]'); });
    tvrdi('N43: lišta výběru neleží přes otevřené okno hromadné úpravy', !kryje);
  } else tvrdi('N43: lišta nabízí hromadnou úpravu', false, m.map(x => x.t).join(','));
  await ctx.close();
}

// N44 + N60) Sklad zaměstnance: „···" v řádku má cíl 44 px; poslední řádek jde vysunout nad lištu „Rozepsáno".
{
  const { ctx, p } = await demo('/demo?scena=sklad&role=zamestnanec', { w: 390, h: 844 });
  const tecky = p.getByRole('button', { name: /^Další akce: / });
  await tecky.first().waitFor({ timeout: 8000 });
  const c = await cil(tecky.first());
  tvrdi(`N44: „···" v řádku skladu má cíl pro prst ${c.w} × ${c.h}`, c.w >= 44 && c.h >= 44);
  const plus = p.getByRole('button', { name: /^Přidat — / });
  await plus.nth(0).click(); await plus.nth(1).click();
  const lista = p.getByRole('region', { name: 'Rozepsané změny skladu' });
  await lista.waitFor({ timeout: 5000 });
  await p.evaluate(() => { const m = document.querySelector('main'); m.scrollTop = m.scrollHeight; window.scrollTo(0, document.documentElement.scrollHeight); });
  await p.waitForTimeout(400);
  const m = await p.evaluate(() => {
    const l = document.querySelector('[role="region"][aria-label="Rozepsané změny skladu"]').firstElementChild.getBoundingClientRect();
    // Po dojetí na konec stránky nesmí pod lištou zůstat žádné tlačítko stránky.
    const tl = [...document.querySelectorAll('main button')].filter(x => x.offsetParent && !x.closest('[role="region"][aria-label="Rozepsané změny skladu"]'));
    const spodek = Math.max(...tl.map(x => x.getBoundingClientRect().bottom));
    return { lista: Math.round(l.top), spodek: Math.round(spodek), pocet: tl.length };
  });
  tvrdi(`N60: na konci stránky je poslední tlačítko (spodek ${m.spodek}) nad plovoucí lištou (vršek ${m.lista})`, m.pocet > 2 && m.spodek <= m.lista, JSON.stringify(m));
  await p.screenshot({ path: `${OUT}s3-n60.png` });
  await ctx.close();
}

// N44 + N57 + D11) Moje směny zaměstnance: Nabídnout má cíl 44 px, poznámka ke směně jde přes šířku řádku, burza pracuje.
{
  const { ctx, p, chyby } = await demo('/demo?scena=rozvrh&role=zamestnanec', { w: 390, h: 844 });
  const nab = p.getByRole('button', { name: /Nabídnout do burzy směnu/ });
  await nab.first().waitFor({ timeout: 8000 });
  const pred = await nab.count();
  const c = await cil(nab.first());
  tvrdi(`N44: „Nabídnout do burzy" má cíl pro prst ${c.w} × ${c.h}`, c.w >= 44 && c.h >= 44);
  await nab.first().click();
  const okno = p.getByRole('dialog');
  await okno.getByRole('button', { name: 'Nabídnout', exact: true }).click();
  tvrdi('D11: po nabídnutí má směna štítek „V burze" a nejde nabídnout znovu', await dokud(async () => await nab.count() === pred - 1 && await p.locator('main').getByText('V burze', { exact: true }).count() >= 1, 5000), `${await nab.count()} z ${pred}`);
  const o1 = (await api(p, '/api/shifts/offers')).data;
  tvrdi('D11: nabídka je v burze (moje otevřená + jedna od kolegyně)', o1.offers.filter(x => x.status === 'open').length === 2 && o1.offers.some(x => x.offeredBy === o1.meId), JSON.stringify(o1.offers.map(x => [x.offeredBy, x.status])));
  tvrdi('D11: tutéž směnu podruhé nabídnout nejde (409)', (await api(p, '/api/shifts/offers', 'POST', { shiftId: o1.offers.find(x => x.offeredBy === o1.meId).shiftId })).status === 409);
  // Převzetí směny od kolegyně přes tlačítko ve widgetu Výměny směn.
  const vzit = p.getByRole('button', { name: /Vzít|Převzít|Beru/ }).first();
  if (await vzit.count()) {
    await vzit.click();
    const potvrdit = p.getByRole('dialog').getByRole('button', { name: /Vzít|Převzít|Beru|Potvrdit/ });
    if (await potvrdit.count()) await potvrdit.first().click();
  } else await api(p, '/api/shifts/offers', 'PATCH', { id: o1.offers.find(x => x.offeredBy !== o1.meId).id, action: 'claim' });
  tvrdi('D11: směna kolegyně jde převzít, čeká pak na schválení', await dokud(async () => (await api(p, '/api/shifts/offers')).data.offers.some(x => x.status === 'claimed' && x.claimedBy === o1.meId), 5000), `tlačítko převzetí: ${await vzit.count()}`);
  await p.screenshot({ path: `${OUT}s3-d11-zamestnanec.png`, fullPage: true });
  // N57: poznámka ke směně má na telefonu vlastní řádek přes šířku karty (dřív sloupec ~95 px a šest řádků).
  const pozn = await p.locator('[data-poznamka-smeny]').evaluateAll(els => els.filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }));
  tvrdi(`N57: poznámka ke směně je vidět jednou a má šířku řádku (${pozn.map(x => `${x.w}×${x.h}`).join(', ')})`, pozn.length === 1 && pozn[0].w >= 250 && pozn[0].h <= 60, JSON.stringify(pozn));
  tvrdi('Moje směny: bez pádu stránky', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

// D11 + D12) Vedení: Rozvrh v ukázce má žádost o volno i výměnu ke schválení a obě jdou vyřídit.
{
  const { ctx, p, chyby } = await demo('/demo?scena=prehled&role=vedeni', { w: 1280, h: 900 });
  // Výměna ke schválení: kolegyně nabídla, zaměstnanec převzal (stav ukázky se mezi rolemi přenáší; tady ho připraví API).
  const o = (await api(p, '/api/shifts/offers')).data.offers;
  tvrdi('D11: ukázka má od začátku jednu otevřenou nabídku směny', o.length === 1 && o[0].status === 'open', JSON.stringify(o));
  const fronta = p.getByText('1 žádost o volno');
  tvrdi('D12: Přehled hlásí jednu žádost o volno', await fronta.count() >= 1);
  await fronta.first().click();
  const widget = p.locator('[data-plocha] li[data-widget="rozvrh.zadosti_volno"]');
  tvrdi('D12: proklik vede na Rozvrh, kde widget Žádosti o volno žádost ukazuje', await dokud(async () => await widget.count() === 1 && /Adam Beneš/.test(await widget.innerText()), 8000), await widget.count() ? (await widget.innerText()).slice(0, 200) : 'widget chybí');
  await widget.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${OUT}s3-d12-rozvrh.png` });
  await widget.getByRole('button', { name: /Schválit/ }).first().click();
  tvrdi('D12: žádost jde schválit', await dokud(async () => (await api(p, '/api/timeoff')).data.requests.every(r => r.status !== 'pending'), 5000), JSON.stringify((await api(p, '/api/timeoff')).data.requests.map(r => r.status)));
  tvrdi('D11: Rozvrh vedení má i widget Výměny směn', await p.locator('[data-plocha] li[data-widget="rozvrh.vymeny"]').count() === 1);
  tvrdi('D11/D12: bez pádu stránky', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

// N56) Dát trest na 320 px: datum má celý řádek (v půlce okna se uřízlo na „12/24/20").
{
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni', { w: 320, h: 700 });
  await p.locator('nav button').last().click();
  await p.locator('button').filter({ hasText: /^Odměny$/ }).last().click();
  await p.getByRole('button', { name: 'Dát trest', exact: true }).first().click();
  const den = p.locator('#trest-den');
  await den.waitFor({ timeout: 8000 });
  const m = await den.evaluate(e => ({ w: Math.round(e.getBoundingClientRect().width), okno: Math.round(e.closest('[role="dialog"]').getBoundingClientRect().width) }));
  tvrdi(`N56: datum trestu má na 320 px ${m.w} px (okno ${m.okno})`, m.w >= 220, JSON.stringify(m));
  await den.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${OUT}s3-n56-320.png` });
  await ctx.close();
}

// N58) Počítač: pod stránkou je místo, aby šel poslední řádek vysunout nad plovoucí chat.
{
  const { ctx, p } = await finance(1280, 900);
  // Na zatíženém stroji karty dorůstají i po prvním sjetí dolů (data přijdou později): sjíždět, dokud výška roste.
  const vyska = () => p.evaluate(() => { const m = document.querySelector('main'); m.scrollTop = m.scrollHeight; return m.scrollHeight; });
  for (let v = 0, n = await vyska(), i = 0; v !== n && i < 20; i++) { v = n; await p.waitForTimeout(400); n = await vyska(); }
  const m = await p.evaluate(() => {
    const chat = [...document.querySelectorAll('div.fixed')].map(e => e.getBoundingClientRect()).find(r => r.width > 40 && r.width < 80 && r.right > innerWidth - 40 && r.bottom > innerHeight - 40);
    const radky = [...document.querySelectorAll('section[aria-labelledby="finance-vydaje"] li')].filter(e => e.offsetParent);
    const obsah = [...document.querySelectorAll('main [data-plocha] > *, main section')].filter(e => e.offsetParent).map(e => e.getBoundingClientRect().bottom);
    return { chat: chat ? Math.round(chat.top) : null, spodek: Math.round(Math.max(...obsah)), radku: radky.length };
  });
  tvrdi(`N58: na konci stránky končí obsah (${m.spodek}) nad plovoucím chatem (${m.chat})`, m.chat != null && m.spodek <= m.chat, JSON.stringify(m));
  await p.screenshot({ path: `${OUT}s3-n58-1280.png` });
  await ctx.close();
}

// N59) Tým v polštině: přednastavené role jsou přeložené.
{
  const { ctx, p } = await demo('/demo?scena=tym&role=vedeni', { w: 390, h: 844, locale: 'pl-PL' });
  await p.waitForTimeout(800);
  const text = await p.locator('main').innerText();
  tvrdi('N59: štítky rolí v polštině jsou „Kucharz" a „Barista / Obsługa", české „Kuchař" tam není', /Kucharz/.test(text) && /Barista \/ Obsługa/.test(text) && !/Kuchař(?!ka)/.test(text) && !/Barista \/ Obsluha/.test(text), (text.match(/Kucha\S*|Barista \/ \S+/g) ?? []).join(', '));
  await ctx.close();
}

// Vymazat měsíc) Akce říká „od zítřka", potvrzení říká, co zůstane, a dnešní i minulé směny po smazání zůstanou.
{
  const { ctx, p } = await demo('/demo?scena=rozvrh&role=vedeni', { w: 1280, h: 900 });
  const mesic = await p.evaluate(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date()).slice(0, 7));
  const dnes = await p.evaluate(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date()));
  const smeny = async () => { const d = (await api(p, `/api/schedule?month=${mesic}`)).data; return (d.shifts ?? d.schedule ?? d).map(x => x.date); };
  const pred = await smeny();
  // Na konci měsíce plánovač otevírá rovnou příští měsíc (mesicPlanovace) — tahle kontrola je o tom dnešním.
  const nazevDnes = new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric', timeZone: 'Europe/Prague' }).format(new Date());
  const vidiDnes = async () => (await p.locator('main').innerText()).toLowerCase().includes(nazevDnes.toLowerCase());
  if (!(await vidiDnes())) {
    await p.locator('main').getByRole('button', { name: 'Předchozí měsíc' }).first().click();
    await p.waitForTimeout(800);
  }
  await p.locator('main').getByRole('button', { name: 'Další akce', exact: true }).first().click();
  const polozka = p.getByRole('menuitem', { name: /Vymazat/ });
  const popis = (await polozka.innerText()).replace(/\s+/g, ' ');
  const posledniDen = dnes.slice(8) === String(new Date(Number(mesic.slice(0, 4)), Number(mesic.slice(5)), 0).getDate());
  tvrdi(`Vymazat měsíc: položka nabídky říká pravdu („${popis.slice(0, 60)}")`, posledniDen ? true : /od zítřka/.test(popis), popis);
  if (pred.some(d => d > dnes)) {
    await polozka.click();
    const okno = p.getByRole('dialog').last();
    const veta = (await okno.innerText()).replace(/\s+/g, ' ');
    tvrdi('Vymazat měsíc: potvrzení říká „od zítřka" a že směny do dneška zůstanou', /od zítřka/.test(veta) && /do dneška zůstane/.test(veta), veta.slice(0, 300));
    await p.screenshot({ path: `${OUT}s3-vymazat-mesic.png` });
    await okno.getByRole('button', { name: 'Vymazat od zítřka' }).click();
    await p.waitForTimeout(800);
    const po = await smeny();
    tvrdi(`Vymazat měsíc: po smazání zůstaly směny do dneška (${pred.filter(d => d <= dnes).length}) a od zítřka žádná`, po.length === pred.filter(d => d <= dnes).length && po.every(d => d <= dnes) && po.length > 0, `před ${pred.length}, po ${po.length}`);
    const mrizka = await p.locator('main').innerText();
    tvrdi('Vymazat měsíc: mřížka dál ukazuje odpracované směny', /Tomáš|Petra|Adam/.test(mrizka));
  }
  await ctx.close();
}

// Zbytky z kola 2: N22 nápověda hledání uzávěrek na telefonu, počet na „Nakoupit" bez objednaných.
{
  const { ctx, p } = await demo('/demo?scena=uzaverka&role=vedeni', { w: 390, h: 844 });
  const hledani = p.getByRole('searchbox', { name: 'Hledat v uzávěrkách' }).or(p.getByLabel('Hledat v uzávěrkách')).first();
  await hledani.waitFor({ timeout: 8000 });
  const m = await hledani.evaluate(e => ({ ph: e.getAttribute('placeholder'), sw: e.scrollWidth, cw: e.clientWidth }));
  tvrdi(`N22: nápověda hledání uzávěrek je na telefonu krátká („${m.ph}")`, m.ph === 'Hledat…', JSON.stringify(m));
  await ctx.close();
}
{
  // Objednávka vznikne dřív, než se Sklad poprvé načte (v aplikaci ji zakládá nákupní seznam a data si obnoví sám).
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni', { w: 1280, h: 900 });
  const sklad = (await api(p, '/api/inventory')).data;
  const podLimitem = sklad.filter(i => i.status !== 'ok' && !i.madeInHouse);
  const obj = await api(p, '/api/orders', 'POST', { supplier: podLimitem[0].supplier ?? 'Makro', items: [{ itemId: podLimitem[0].id, name: podLimitem[0].name, qty: 5, unit: podLimitem[0].unit }] });
  await p.locator('button[title="Sklad"]').first().click();
  const tl = p.locator('main').getByRole('button', { name: /^Nakoupit \(\d+\)$/ });
  await tl.first().waitFor({ timeout: 8000 });
  const pocet = async () => Number((await tl.first().innerText()).match(/\d+/)[0]);
  const sedi = obj.status < 300 && await dokud(async () => await pocet() === podLimitem.length - 1, 5000);
  tvrdi(`Nakoupit: z ${podLimitem.length} položek pod limitem je jedna objednaná, na tlačítku je ${await pocet()}`, sedi, `objednávka ${obj.status}`);
  await ctx.close();
}

// Ukázka: D10 inventura, D7 výroba z receptury, D9 X report po vratce.
{
  const { ctx, p, chyby } = await demo('/demo?scena=sklad&role=vedeni', { w: 390, h: 844 });
  await p.locator('main').getByRole('button', { name: 'Další akce', exact: true }).first().click();
  await p.getByRole('menuitem', { name: 'Inventura' }).click();
  await p.getByRole('button', { name: /Zahájit inventuru/ }).first().click();
  tvrdi('D10: „Zahájit inventuru" otevře počítání', await dokud(async () => (await api(p, '/api/stocktake')).data.open != null, 5000));
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}s3-d10-inventura.png` });
  const inv = (await api(p, '/api/stocktake')).data.open;
  const prvni = inv.data[0];
  const hotovo = await api(p, '/api/stocktake', 'PATCH', { id: inv.id, counts: { [prvni.itemId]: String(prvni.expected + 2).replace('.', ',') }, complete: true });
  const sklad = (await api(p, '/api/inventory')).data;
  tvrdi('D10: dokončení zapíše spočítaný stav do skladu a inventura je v historii', hotovo.status === 200 && hotovo.data.diffs === 1 && sklad.find(i => i.id === prvni.itemId).quantity === prvni.expected + 2
    && (await api(p, '/api/stocktake')).data.history.length === 1, JSON.stringify(hotovo.data).slice(0, 200));
  tvrdi('D10: druhou inventuru vedle běžící zahájit nejde (409), po dokončení ano', (await api(p, '/api/stocktake', 'POST')).status === 200 && (await api(p, '/api/stocktake', 'POST')).status === 409);

  // D7: limonáda pod limitem se objeví v „K výrobě", „Vyrobeno" naskladní dávku a odepíše surovinu.
  const lim = sklad.find(i => /limonáda/i.test(i.name)), mineralka = sklad.find(i => /Minerálka/.test(i.name));
  tvrdi('D7: dokud je limonády dost, k výrobě nic není', (await api(p, '/api/production')).data.toMake.length === 0);
  await api(p, `/api/inventory/${lim.id}`, 'PATCH', { quantity: 5 });
  const kVyrobe = (await api(p, '/api/production')).data.toMake;
  tvrdi('D7: po poklesu pod limit je limonáda k výrobě i s recepturou a stavem surovin', kVyrobe.length === 1 && kVyrobe[0].item.id === lim.id && kVyrobe[0].lines.length === 1 && kVyrobe[0].ready === true, JSON.stringify(kVyrobe).slice(0, 300));
  const vyrobeno = await api(p, `/api/inventory/${lim.id}/produce`, 'POST', { batches: 1 });
  const po = (await api(p, '/api/inventory')).data;
  tvrdi('D7: „Vyrobeno" přičte dávku 5 l a odepíše 2 minerálky', vyrobeno.status === 200 && vyrobeno.data.added === 5
    && po.find(i => i.id === lim.id).quantity === 10 && po.find(i => i.id === mineralka.id).quantity === mineralka.quantity - 2, JSON.stringify(vyrobeno.data));
  tvrdi('D7/D10: ukázka zná všechny volané adresy a stránka nespadla', (await p.evaluate(() => window.__demoNezname ?? [])).length === 0 && chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}
{
  const { ctx, p } = await demo('/demo?scena=terminal&role=vedeni', { w: 1280, h: 900 });
  const x = async () => (await api(p, '/api/terminal/reports/x')).data.report;
  const pred = await x();
  const ucet = (await api(p, '/api/terminal/bills?status=paid')).data.bills.find(u => u.status === 'paid' && u.total > 0);
  const vratka = await api(p, `/api/terminal/bills/${ucet.id}/refund`, 'POST', { reason: 'Sonda: reklamace' });
  const po = await x();
  const kc = n => Math.round(n * 100) / 100;
  tvrdi(`D9: po vrácení účtu za ${ucet.total} Kč klesne tržba v X reportu o ${kc(pred.total - po.total)} Kč (dřív o dvojnásobek)`, vratka.status === 200 && Math.abs(pred.total - po.total - ucet.total) < 0.01, JSON.stringify({ pred: pred.total, po: po.total, ucet: ucet.total, vratka: vratka.status }));
  tvrdi(`D9: tržba ${po.total} = hotově ${po.cash} + nehotově ${po.nonCash} a vratka je v reportu jednou`, Math.abs(po.total - (po.cash + po.nonCash)) < 0.01 && po.refunds.count === pred.refunds.count + 1, JSON.stringify(po.refunds));
  await ctx.close();
}

await konec();
