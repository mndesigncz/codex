// Štafeta 24. 12. 2026, kolo 4 — opravy nálezů testera (nalezy-3.md), ověřené v ukázce /demo.
//
// Každý blok hlídá jednu opravu v prohlížeči — hlavně to, co ODEJDE na server, a rozměry, které test v Node nevidí:
//  N61 odměna „123,50" odejde jako 124 (ne 12350); N62 „1.250,50" = 1251, nejasné „1.250" pole ohlásí a nic nepošle
//  N69 minus v poli, kam nepatří, pole řekne (nezahodí ho potichu)
//  N67 řádek uzávěrky na telefonu: hosté a celá směna na druhém řádku, nic nepřetéká (390 i 320)
//  N66 navigace tabletu německy: celá slova (žádná pilulka zkrácená), nejvýš tři řady
//  N68 řádek skladu na telefonu: aria-expanded, množství je pole a zapsaná hodnota odejde
//  N25 filtr, který se vejde s užším odsazením, se neposouvá a první položka není zeslabená
//  Terminál: storno odeslané položky odejde hned, „Vrátit zpět" pošle void: false
//  N77 (nalezy-4.md) receptura: neplatné množství uložení zastaví, prázdná receptura se neposílá; N82 čárka v množství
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
  // Ukázka odpovídá na fetch v prohlížeči (lib/demo) — co aplikace POSLALA, se zapíše obalem nad ním.
  await p.evaluate(() => {
    const puvodni = window.fetch; window.__poslano = [];
    window.fetch = (u, o) => {
      const m = (o?.method ?? 'GET').toUpperCase();
      if (m !== 'GET') { let telo = null; try { telo = typeof o?.body === 'string' ? JSON.parse(o.body) : null; } catch { /* ne JSON */ }
        window.__poslano.push({ m, u: String(typeof u === 'string' ? u : u?.url ?? u), telo }); }
      return puvodni(u, o);
    };
  });
  return { ctx, p, chyby };
}
const poslano = (p, vzor) => p.evaluate(v => (window.__poslano ?? []).filter(x => new RegExp(v).test(x.u)), vzor);
const bezPreteceni = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
async function vice(p, nazev) {
  await p.locator('nav button').last().click();
  await p.locator('button').filter({ hasText: new RegExp(`^${nazev}$`) }).last().click();
}

// N61, N62, N69) Odměna v penězích.
{
  const { ctx, p, chyby } = await demo('/demo?scena=prehled&role=vedeni');
  await vice(p, 'Odměny');
  const otevrit = p.locator('[data-odmena-kc-otevrit]:visible').first();
  if (!(await dokud(() => otevrit.isVisible(), 4000))) {
    await p.locator('[data-plocha] button[aria-haspopup="menu"][aria-label="Další akce"]:visible').first().click();
    await p.getByRole('menuitem', { name: 'Odměna v penězích' }).click();
  } else await otevrit.click();
  const okno = p.getByRole('dialog', { name: 'Odměna v penězích' });
  await okno.waitFor({ timeout: 8000 });
  const castka = okno.locator('#odmena-castka');
  await okno.getByRole('group', { name: 'Komu odměna patří' }).locator('button, label').first().click();
  await castka.fill('1.250');
  await p.waitForTimeout(250);
  const hlaska = okno.locator('[data-chyba-pole]');
  tvrdi('N62: „1.250" je nejasné (tisíc dvě stě padesát, nebo jedna celá dvacet pět?) — pole to řekne viditelně',
    await dokud(async () => (await hlaska.count()) > 0 && /tisíc|desetinn/i.test(await hlaska.first().innerText()), 2000), await hlaska.first().innerText().catch(() => 'bez hlášky'));
  await p.screenshot({ path: OUT + 's4-odmena-nejasne-tel.png' });
  await castka.fill('-5');
  await p.waitForTimeout(250);
  tvrdi('N69: minus v poli částky se nezahodí potichu — pole řekne, že záporné číslo sem nepatří',
    await dokud(async () => /Záporné číslo sem nepatří/.test(await hlaska.first().innerText().catch(() => '')), 2000) && await castka.inputValue() === '-5', await castka.inputValue());
  await castka.fill('1.250,50');
  await okno.locator('#odmena-text').click();
  tvrdi('N62: „1.250,50" se po opuštění pole viditelně srovná na 1251 (tečka = tisíce, čárka = desetiny)', await dokud(async () => (await castka.inputValue()) === '1251', 1500), await castka.inputValue());
  await castka.fill('123,50');
  await okno.locator('#odmena-text').fill('Za inventuru');
  tvrdi('N61: „123,50" se v poli celých korun po opuštění ukáže jako 124', await dokud(async () => (await castka.inputValue()) === '124', 1500), await castka.inputValue());
  await p.screenshot({ path: OUT + 's4-odmena-tel.png' });
  await okno.getByRole('button', { name: /^Připsat/ }).click();
  await p.waitForTimeout(1200);
  const posty = await poslano(p, '/api/');
  const castky = JSON.stringify(posty.map(x => x.telo));
  tvrdi('N61: na server odejde částka 124 — ne 12350 a ne 123.5', posty.length > 0 && /"(amount|castka|kc|value)":124[,}]/.test(castky) && !/12350|123\.5/.test(castky), castky.slice(0, 300));
  tvrdi('N61: bez chyb v konzoli', chyby.length === 0, chyby.slice(0, 2).join(' | '));
  await ctx.close();
}


// N67) Seznam uzávěrek na telefonu: druhý řádek s hosty a celou směnou.
for (const w of [390, 320]) {
  const { ctx, p } = await demo('/demo?scena=uzaverka&role=vedeni', { w });
  const r2 = p.locator('[data-uzaverka-radek2]').first();
  await r2.waitFor({ timeout: 15000 });
  const t = await r2.innerText();
  tvrdi(`N67 (${w}): řádek uzávěrky má druhý řádek s hosty a celými jmény směny (žádné „J. K.")`, /\d+ hostů/.test(t) && /Směna: \p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+/u.test(t) && !/Směna: \p{Lu}\. /u.test(t), t);
  const m = await r2.evaluate(el => { const s = el.querySelector('.line-clamp-2'); const r = el.getBoundingClientRect();
    return { orez: s ? s.scrollHeight > s.clientHeight + 1 : null, vpravo: Math.round(r.right), sirka: innerWidth }; });
  tvrdi(`N67 (${w}): směna se vejde do dvou řádků bez oříznutí a řádek nepřeteče`, m.orez === false && m.vpravo <= m.sirka && await bezPreteceni(p), JSON.stringify(m));
  await p.screenshot({ path: OUT + `s4-uzaverky-${w}.png` });
  await ctx.close();
}

// N66) Navigace tabletu německy: celá slova.
for (const [w, h] of [[1024, 768], [768, 1024]]) {
  const { ctx, p } = await demo('/demo?scena=kiosk', { w, h, locale: 'de-DE' });
  const nav = p.locator('nav[data-rady]');
  await dokud(async () => (await nav.locator('button[data-zalozka]').count()) >= 6, 8000);
  await p.waitForTimeout(400);
  const m = await nav.evaluate(n => { const tl = [...n.querySelectorAll('button[data-zalozka]')];
    return { rady: Number(n.getAttribute('data-rady')), pocet: tl.length, zkracene: tl.filter(x => { const s = x.querySelector('[data-nazev]'); return s.scrollWidth > s.clientWidth + 1; }).map(x => x.querySelector('[data-nazev]').textContent),
      nizke: tl.filter(x => x.getBoundingClientRect().height < 44).length, ven: tl.filter(x => x.getBoundingClientRect().right > innerWidth + 1).length,
      kratke: tl.map(x => x.querySelector('[data-nazev]').textContent).filter(x => /…|\.$/.test(x)) }; });
  tvrdi(`N66 (de ${w}): všech ${m.pocet} položek navigace je celým slovem (žádná zkrácená, žádná zkratka)`, m.pocet >= 6 && m.zkracene.length === 0 && m.kratke.length === 0, JSON.stringify(m));
  tvrdi(`N66 (de ${w}): nejvýš tři řady, cíle ≥ 44 px, nic nevyčnívá a stránka nepřetéká`, m.rady >= 1 && m.rady <= 3 && m.nizke === 0 && m.ven === 0 && await bezPreteceni(p), JSON.stringify(m));
  await p.screenshot({ path: OUT + `s4-tablet-de-${w}.png` });
  await ctx.close();
}
{
  const { ctx, p } = await demo('/demo?scena=kiosk', { w: 1024, h: 768 });
  const nav = p.locator('nav[data-rady]');
  await dokud(async () => (await nav.locator('button[data-zalozka]').count()) >= 6, 8000);
  await p.waitForTimeout(400);
  tvrdi('N66 (cs 1024): česky zůstává jedna řada (N19)', await nav.getAttribute('data-rady') === '1', await nav.getAttribute('data-rady'));
  await ctx.close();
}

// N68) Sklad na telefonu: řádek hlásí rozbalení a množství jde napsat.
{
  const { ctx, p, chyby } = await demo('/demo?scena=sklad&role=vedeni');
  const radek = p.locator('li[data-polozka]:visible').filter({ hasText: 'Croissant máslový' }).locator('button[aria-expanded]').first();
  await radek.waitFor({ timeout: 15000 });
  tvrdi('N68: řádek skladu má aria-expanded=false a viditelnou šipku', await radek.getAttribute('aria-expanded') === 'false' && await radek.locator('svg').count() >= 1);
  await radek.click();
  const mnozstvi = p.locator('[id^="sklad-radek-q-"]:visible').first();
  tvrdi('N68: po rozkliknutí je aria-expanded=true a množství je skutečné pole', await dokud(() => mnozstvi.isVisible(), 3000) && await radek.getAttribute('aria-expanded') === 'true'
    && await mnozstvi.evaluate(el => el.tagName === 'INPUT' && !el.readOnly));
  await mnozstvi.fill('37');
  await mnozstvi.press('Enter');
  await p.waitForTimeout(900);
  const zapisy = await poslano(p, '/api/inventory');
  tvrdi('N68: zapsané množství 37 odejde na server jedním požadavkem', zapisy.some(x => JSON.stringify(x.telo).includes('37')), JSON.stringify(zapisy.map(x => [x.m, x.u, x.telo])).slice(0, 300));
  await p.screenshot({ path: OUT + 's4-sklad-radek-tel.png' });
  tvrdi('N68: bez chyb v konzoli', chyby.length === 0, chyby.slice(0, 2).join(' | '));
  await ctx.close();
}

// N25) Filtr v Odměnách, který se vejde s užším odsazením, se neposouvá.
{
  const { ctx, p } = await demo('/demo?scena=prehled&role=vedeni');
  await vice(p, 'Odměny');
  const filtr = p.locator('[role=tablist]').filter({ hasText: 'Odmítnuté' }).first();
  await filtr.waitFor({ timeout: 10000 });
  await p.waitForTimeout(600);
  const m = await filtr.evaluate(l => ({ sw: l.scrollWidth, cw: l.clientWidth, sl: l.scrollLeft, maska: l.style.maskImage || '', prvni: Math.round(l.querySelector('[role=tab]').getBoundingClientRect().left - l.getBoundingClientRect().left) }));
  tvrdi('N25: filtr „Čeká · Uznané · Odmítnuté · Vše" se na 390 px vejde celý — neposouvá se a první položka není zeslabená', m.sw <= m.cw + 1 && m.sl === 0 && m.maska === '' && m.prvni >= 0, JSON.stringify(m));
  await ctx.close();
}

// Terminál: storno odeslané položky jde na server hned, „Vrátit zpět" ho na serveru vrátí, rychlé klepnutí jinam se neztratí.
{
  const { ctx, p, chyby } = await demo('/demo?scena=terminal', { w: 1024, h: 768 });
  await p.getByRole('button', { name: 'Nový účet' }).waitFor({ timeout: 30000 });
  await p.getByRole('button', { name: /^Pódium 2 · / }).click();
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  await p.getByRole('region', { name: 'Akce účtu' }).getByRole('button', { name: /^Odeslat/ }).click();
  const panel = p.locator('aside[aria-label="Účet"]');
  await p.locator('[data-kratka-nabidka]').first().waitFor({ timeout: 8000 }).catch(() => {});
  await p.evaluate(() => { window.__poslano = []; });
  await panel.getByRole('button', { name: /^Karkade/ }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Odebrat', exact: true }).click();
  // Hned po zavření okna klepnutí jinam (další položka): dřív ho 450 ms zámek plochy zahodil.
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  const voidy = async () => (await poslano(p, '/api/terminal')).flatMap(x => JSON.stringify(x.telo).match(/"void":(true|false)/g) ?? []);
  tvrdi('Terminál: storno odeslané položky odejde na server hned (do 1,5 s, ne po šesti)', await dokud(async () => (await voidy()).includes('"void":true'), 1500), JSON.stringify(await voidy()));
  tvrdi('Terminál: klepnutí na jinou položku hned po zavření okna se neztratí', await dokud(async () => (await panel.getByRole('button', { name: /^Karkade/ }).count()) === 1, 2000));
  const zpet = p.getByRole('button', { name: 'Vrátit zpět' });
  tvrdi('Terminál: po odebrání se nabízí „Vrátit zpět"', await dokud(() => zpet.isVisible(), 2000));
  await zpet.click();
  tvrdi('Terminál: „Vrátit zpět" pošle na server void: false', await dokud(async () => (await voidy()).includes('"void":false'), 2000), JSON.stringify(await voidy()));
  tvrdi('Terminál: vrácená položka je zpátky na účtu (dvě Karkade: vrácená a nově přidaná)', await dokud(async () => (await panel.getByRole('button', { name: /^Karkade/ }).count()) === 2
    || /2×/.test(await panel.getByRole('button', { name: /^Karkade/ }).first().innerText().catch(() => '')), 2500), await panel.innerText().then(x => x.replace(/\s+/g, ' ').slice(0, 200)));
  await p.screenshot({ path: OUT + 's4-terminal-vratit.png' });
  tvrdi('Terminál: bez chyb v konzoli', chyby.length === 0, chyby.slice(0, 2).join(' | '));
  await ctx.close();
}

// N77, N82) Receptura: neplatné množství uložení zastaví s označeným polem; poslední surovina recepturu nesmaže.
for (const w of [1280, 390]) {
  const { ctx, p, chyby } = await demo('/demo?scena=sklad&role=vedeni', { w, h: w < 700 ? 844 : 900 });
  await p.getByRole('tab', { name: 'Receptury' }).or(p.getByRole('link', { name: 'Receptury' })).or(p.getByRole('button', { name: 'Receptury', exact: true })).first().click();
  await p.getByText('Cappuccino').first().click();
  const pole = p.locator('[data-mnozstvi-suroviny]');
  await pole.first().waitFor({ timeout: 10000 });
  tvrdi(`N82 (${w}): množství suroviny je v editoru s desetinnou čárkou`, (await pole.evaluateAll(els => els.map(e => e.value))).every(x => !x.includes('.')), JSON.stringify(await pole.evaluateAll(els => els.map(e => e.value))));
  const ulozit = p.getByRole('button', { name: 'Uložit recepturu' });
  for (const zapis of ['abc', '-5', '0', '']) {
    await pole.first().fill(zapis);
    await p.evaluate(() => { window.__poslano = []; });
    await ulozit.click();
    await p.waitForTimeout(400);
    const s = await p.evaluate(() => ({ invalid: document.querySelector('[data-mnozstvi-suroviny]')?.getAttribute('aria-invalid'), fokus: document.activeElement?.hasAttribute('data-mnozstvi-suroviny') === true,
      hlaska: document.querySelector('[data-vada-suroviny] [data-chyba-suroviny]')?.textContent ?? '', editor: document.querySelectorAll('[data-mnozstvi-suroviny]').length, toast: /Receptura (uložena|smazána)/.test(document.body.innerText) }));
    tvrdi(`N77 (${w}): množství „${zapis}" uložení zastaví — nic neodejde, pole je označené, má fokus a řekne proč`,
      (await poslano(p, '/api/pos/products')).length === 0 && s.invalid === 'true' && s.fokus && s.hlaska.length > 5 && s.editor === 2 && !s.toast, JSON.stringify(s));
  }
  await p.locator('h2').first().click().catch(() => {});
  tvrdi(`N77 (${w}): vadné pole má i po opuštění červený rámeček`, await (async () => {
    // Rámeček přechází 0,22 s — čte se až ustálená barva, ne mezistav přechodu.
    await pole.first().evaluate(el => el.blur());
    return dokud(() => pole.first().evaluate(el => { const c = getComputedStyle(el).borderColor.match(/\d+/g).map(Number); return c[0] > 120 && c[1] < 80 && c[2] < 80; }), 1500);
  })());
  await p.screenshot({ path: OUT + `s4-receptura-vada-${w}.png` });
  while (await p.getByRole('button', { name: /^Odebrat surovinu/ }).count() > 0) await p.getByRole('button', { name: /^Odebrat surovinu/ }).first().click();
  await p.evaluate(() => { window.__poslano = []; });
  await ulozit.click();
  await p.waitForTimeout(400);
  tvrdi(`N77 (${w}): uložení receptury bez surovin nic nepošle a řekne, že smazat jde jen tlačítkem`, (await poslano(p, '/api/pos/products')).length === 0
    && /Smazat recepturu/.test(await p.locator('.note-danger').first().innerText().catch(() => '')) && !/Receptura smazána/.test(await p.locator('body').innerText()));
  await p.getByRole('button', { name: 'Další surovina' }).click();
  await p.locator('select').filter({ hasText: 'Vyber ze skladu' }).first().selectOption({ index: 1 });
  await pole.first().fill('18,5');
  await ulozit.click();
  tvrdi(`N77 (${w}): platná receptura se uloží (jedna surovina s kladným množstvím)`, await dokud(async () => { const x = await poslano(p, '/api/pos/products'); return x.length === 1 && x[0].telo?.ingredients?.length === 1 && x[0].telo.ingredients[0].amount > 0; }, 3000),
    JSON.stringify((await poslano(p, '/api/pos/products')).map(x => x.telo?.ingredients)));
  tvrdi(`N77 (${w}): bez chyb v konzoli a bez vodorovného posunu`, chyby.length === 0 && await bezPreteceni(p), chyby.slice(0, 2).join(' | '));
  await ctx.close();
}

await b.close();
konec();
