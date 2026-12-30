// 30. 12. 2026 — dodělávka odložených nálezů testera (nalezy-3.md, nalezy-4.md), ověřená v ukázce /demo.
//
//  N75 pruh průběhu kontrolního seznamu na 320, popisky lišty Terminálu německy, název stolu s odznakem, akce „Speichern und veröffentlichen“
//  N91 „+“ v inventuře od evidence · N92 kupon, násobič, poukaz, akce · N93 dovolená před měsíci
//  N94 běžec postupu: místo pod ním a shrnutí, které zmizí · N95 kdo vyrobil · N96 cíl přesunu, tisk předúčtu, „37 h“, Převzít
import { browser, tvrdi, konec, BASE, OUT, dokud } from './k68-spolecne.mjs';

const b = await browser();
async function demo(cesta, { w = 390, h = 844, locale = 'cs-CZ', jazyk = null } = {}) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, locale, isMobile: w < 700, hasTouch: w < 700 });
  await ctx.addInitScript(() => { window.__tisku = 0; window.print = () => { window.__tisku += 1; }; });
  if (jazyk) await ctx.addCookies([{ name: 'managero-lang', value: jazyk, url: BASE }]);
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  const chyby = [];
  p.on('pageerror', e => chyby.push(String(e).slice(0, 200)));
  await p.goto(BASE + cesta, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => (window.__demoUdalosti ?? []).some(u => u.typ === 'demo-pripraveno'), null, { timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(500);
  return { ctx, p, chyby };
}
const api = (p, cesta, metoda = 'GET', telo) => p.evaluate(async ([c, m, t]) => { const r = await fetch(c, { method: m, ...(t ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(t) } : {}) }); return { status: r.status, d: await r.json().catch(() => null) }; }, [cesta, metoda, telo]);
const bezPreteceni = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const cast = async (nazev, fn) => { try { await fn(); } catch (e) { tvrdi(`${nazev}: průchod doběhl`, false, String(e).slice(0, 300)); } };

// N75) Terminál na telefonu v delších jazycích: popisky lišty se nedotýkají, jméno stolu s odznakem je celé.
for (const [locale, w] of [['de-DE', 390], ['de-DE', 320], ['pl-PL', 320], ['cs-CZ', 320]]) await cast(`N75 lišta ${locale} ${w}`, async () => {
  const { ctx, p } = await demo('/demo?scena=terminal&mobil=1', { w, locale, jazyk: locale.slice(0, 2) });
  const lista = p.locator('.chrom-inkoust').filter({ has: p.locator('button[aria-current="page"]') }).last();
  await lista.waitFor({ timeout: 30000 });
  await p.waitForTimeout(500);
  const m = await lista.evaluate(l => {
    const t = [...l.querySelectorAll('button')].map(x => x.querySelector('span:not(.sr-only)')).filter(s => s && s.getBoundingClientRect().width > 5 && getComputedStyle(s).position !== 'absolute').map(s => { const r = document.createRange(); r.selectNodeContents(s); const q = r.getBoundingClientRect(); return { x: s.textContent, l: q.left, r: q.right }; });
    return { mezery: t.slice(1).map((q, i) => Math.round((q.l - t[i].r) * 10) / 10), texty: t.map(q => q.x), posuv: l.scrollWidth - l.clientWidth };
  });
  tvrdi(`N75 (${locale} ${w}): popisky lišty Terminálu mají mezi sebou aspoň 6 px a lišta se neposouvá`, m.mezery.length >= 3 && m.mezery.every(x => x >= 6) && m.posuv <= 1, JSON.stringify(m));
  await p.screenshot({ path: OUT + `s5-terminal-${locale.slice(0, 2)}-${w}.png` });
  await ctx.close();
});
await cast('N75 stoly', async () => {
  for (const w of [390, 320, 1024]) {
    const { ctx, p } = await demo(`/demo?scena=terminal${w < 700 ? '&mobil=1' : ''}`, { w, h: w < 700 ? 844 : 768 });
    await p.getByRole('button', { name: 'Nový účet' }).waitFor({ timeout: 30000 });
    // Přejmenovaný stůl s čekající objednávkou: delší jméno vedle odznaku.
    await p.getByRole('button', { name: /^Pódium 2 · / }).click();
    await p.getByRole('button', { name: 'Karkade', exact: true }).click();
    await p.getByRole('button', { name: /^(Zpět|Stoly|Plán)/ }).first().click();
    // Pruh „neodesláno“ nahoře má podobné jméno; dlaždice má v popisku počet míst nebo útratu a pevnou výšku.
    const dl = p.locator('button.h-\\[116px\\]').filter({ hasText: 'Pódium 2' });
    await dl.waitFor();
    await p.waitForTimeout(400);
    const m = await dl.evaluate(el => { const s = el.querySelector('span > span'); return { t: s.textContent, orez: s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 2, h: el.offsetHeight, spodek: Math.max(...[...el.querySelectorAll('span')].map(x => x.getBoundingClientRect().bottom)) <= el.getBoundingClientRect().bottom }; });
    tvrdi(`N75 (${w}): jméno stolu s odznakem je celé a dlaždice drží výšku`, m.t === 'Pódium 2' && !m.orez && m.h === 116 && m.spodek, JSON.stringify(m));
    await p.screenshot({ path: OUT + `s5-stoly-${w}.png` });
    await ctx.close();
  }
});

// N96) Přesun účtu nenabízí vlastní stůl; předúčet jde vytisknout a nevydává se za doklad.
for (const w of [1024, 390]) await cast(`N96 předúčet ${w}`, async () => {
  const mobil = w < 700;
  const { ctx, p, chyby } = await demo(`/demo?scena=terminal${mobil ? '&mobil=1' : ''}`, { w, h: mobil ? 844 : 768 });
  await p.getByRole('button', { name: 'Nový účet' }).waitFor({ timeout: 30000 });
  await p.getByRole('button', { name: /^Pódium 2 · / }).click();
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  if (mobil) await p.getByRole('button', { name: 'Zobrazit účet' }).click();
  await p.getByRole('button', { name: 'Přesunout', exact: true }).filter({ visible: true }).first().click();
  const okno = p.getByRole('dialog');
  await okno.getByText('Kam', { exact: true }).waitFor();
  const cile = await okno.locator('button').allInnerTexts();
  tvrdi(`N96 (${w}): okno přesunu nenabízí stůl, na kterém účet je`, !cile.some(x => /^Pódium 2/.test(x)) && cile.some(x => /^Pódium 1/.test(x)), JSON.stringify(cile).slice(0, 300));
  await okno.getByRole('button', { name: 'Zrušit', exact: true }).click();
  await p.waitForTimeout(600);
  await p.getByRole('button', { name: 'Předúčet', exact: true }).filter({ visible: true }).first().click();
  await okno.getByRole('button', { name: 'Vytisknout' }).waitFor();
  await p.waitForTimeout(400);
  await p.screenshot({ path: OUT + `s5-preducet-${w}.png` });
  await okno.getByRole('button', { name: 'Vytisknout' }).click();
  tvrdi(`N96 (${w}): předúčet se pošle na tiskárnu`, await dokud(() => p.evaluate(() => window.__tisku === 1), 4000));
  const t = await p.locator('#mgr-tisk').evaluate(el => el.textContent.replace(/[\u00a0\u202f]/g, ' '));
  tvrdi(`N96 (${w}): na papíře je předúčet, stůl, položka a věta, že nejde o doklad`, /Předúčet/.test(t) && /Pódium 2/.test(t) && /Karkade/.test(t) && /Není daňový doklad/.test(t) && !/Účtenka č\.|Způsob platby/.test(t), t.slice(0, 200));
  tvrdi(`N96 (${w}): bez chyb a bez vodorovného posunu`, chyby.length === 0 && await bezPreteceni(p), chyby.join(' | '));
  await ctx.close();
});

// N91) Inventura: „+“ začíná od evidence.
await cast('N91', async () => {
  const { ctx, p } = await demo('/demo?scena=sklad&role=vedeni');
  await p.getByRole('tab', { name: 'Inventura' }).or(p.getByRole('button', { name: 'Inventura', exact: true })).or(p.getByRole('link', { name: 'Inventura' })).first().click();
  const zahajit = p.getByRole('button', { name: /(Začít|Zahájit|Spustit|Nová).*inventur/i }).first();
  if (await dokud(() => zahajit.isVisible(), 4000)) await zahajit.click();
  const pole = p.locator('[id^="inv-c-"]:visible').first();
  await pole.waitFor();
  const radek = p.locator('li').filter({ has: pole }).first();
  const ev = Number((await radek.innerText()).match(/evidence\s+([\d\s,]+)/)[1].replace(/\s/g, '').replace(',', '.'));
  await radek.getByRole('button', { name: /^Přidat/ }).click();
  tvrdi('N91: „+“ u nespočítané položky dá stav v evidenci plus jedna', await dokud(async () => Number((await pole.inputValue()).replace(',', '.')) === ev + 1, 2000), `${ev} → ${await pole.inputValue()}`);
  await p.screenshot({ path: OUT + 's5-inventura.png' });
  await ctx.close();
});

// N92) Klientská správa v ukázce.
await cast('N92', async () => {
  const { ctx, p, chyby } = await demo('/demo?role=vedeni&scena=prehled&mode=client&tab=loyalty', { w: 1280, h: 900 });
  const neznamy = await api(p, '/api/client/admin/redeem', 'POST', { code: 'XXX-999', preview: true });
  const znamy = await api(p, '/api/client/admin/redeem', 'POST', { code: 'KV4-821', preview: true });
  const uplatnen = await api(p, '/api/client/admin/redeem', 'POST', { code: 'KV4-821' });
  const podruhe = await api(p, '/api/client/admin/redeem', 'POST', { code: 'KV4-821' });
  tvrdi('N92: neznámý kupon ukázka odmítne, známý ukáže hosta, podruhé neprojde', neznamy.status === 404 && znamy.d?.usable === true && !!znamy.d?.customer && uplatnen.status === 200 && podruhe.status === 409, JSON.stringify([neznamy, znamy.d, podruhe]));
  await api(p, '/api/client/admin/profile', 'PUT', { mult_silver: '1,5' });
  tvrdi('N92: násobič úrovně v ukázce drží', (await api(p, '/api/client/admin/profile')).d?.profile?.mult_silver === 1.5);
  await api(p, '/api/client/admin/bonus-rules', 'PATCH', { id: 2, active: true });
  tvrdi('N92: zapnutá akce zůstane zapnutá', (await api(p, '/api/client/admin/bonus-rules')).d?.rules?.find(r => r.id === 2)?.active === true);
  await p.goto(BASE + '/demo?role=vedeni&scena=prehled&mode=client&tab=cards', { waitUntil: 'networkidle' });
  await p.getByText('Dárkové poukazy', { exact: true }).first().click();
  await p.getByRole('button', { name: /Nový poukaz/ }).first().click();
  const okno = p.getByRole('dialog', { name: 'Nový poukaz' });
  await okno.locator('#pn-hodnota').fill('12,50');
  await okno.locator('#pn-pocet').click();
  await okno.getByRole('button', { name: 'Založit poukaz' }).click();
  tvrdi('N92: poukaz na 12,50 se nezaokrouhlí, okno řekne proč', await okno.locator('#pn-hodnota').inputValue() === '12,50' && await dokud(async () => /v celých/.test(await okno.locator('#pn-hodnota').locator('xpath=ancestor::*[.//label][1]').innerText()), 2000));
  await okno.locator('#pn-hodnota').fill('500');
  await okno.locator('#pn-platnost').fill('2020-01-01');
  await okno.getByRole('button', { name: 'Založit poukaz' }).click();
  tvrdi('N92: platnost v minulosti hlásí aplikace česky', await dokud(async () => /v minulosti/.test(await okno.locator('#pn-platnost').locator('xpath=ancestor::*[.//label][1]').innerText()), 2000));
  await p.screenshot({ path: OUT + 's5-poukaz.png' });
  tvrdi('N92: bez chyb v konzoli', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
});

// N93) Dovolená před měsíci.
await cast('N93', async () => {
  const { ctx, p } = await demo('/demo?scena=rozvrh&role=zamestnanec');
  const den = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const stara = await api(p, '/api/timeoff', 'POST', { fromDate: den(-300), toDate: den(-298), type: 'vacation' });
  const nemoc = await api(p, '/api/timeoff', 'POST', { fromDate: den(-300), toDate: den(-298), type: 'sick' });
  const nova = await api(p, '/api/timeoff', 'POST', { fromDate: den(10), toDate: den(12), type: 'vacation' });
  tvrdi('N93: dovolená před deseti měsíci neprojde s důvodem, nemoc a budoucí dovolená ano', stara.status === 400 && /před víc než měsícem/.test(stara.d?.error ?? '') && nemoc.status === 200 && nova.status === 200, JSON.stringify([stara, nemoc, nova]));
  await ctx.close();
});

// N94) Běžec postupu.
await cast('N94', async () => {
  const { ctx, p, chyby } = await demo('/demo?scena=prehled&role=vedeni');
  await p.locator('nav button').last().click();
  await p.locator('button').filter({ hasText: /^Postupy$/ }).last().click();
  await p.getByRole('button', { name: /^(Spustit|Začít)/ }).filter({ visible: true }).first().click();
  const bezec = p.locator('[data-bezec]');
  await bezec.waitFor();
  await p.waitForTimeout(600);
  await p.evaluate(() => { const m = document.querySelector('main'); m.scrollTop = m.scrollHeight; window.scrollTo(0, document.documentElement.scrollHeight); });
  await p.waitForTimeout(400);
  const m = await p.evaluate(() => {
    const horni = document.querySelector('[data-bezec]').getBoundingClientRect().top;
    const posledni = Math.max(...[...document.querySelectorAll('main li, main button')].filter(e => e.getClientRects().length && getComputedStyle(e).position !== 'fixed' && !e.closest('[data-bezec]') && !e.closest('nav')).map(e => e.getBoundingClientRect().bottom));
    return { horni: Math.round(horni), posledni: Math.round(posledni) };
  });
  tvrdi('N94: poslední řádek stránky jde odrolovat nad otevřený běžec', m.posledni <= m.horni, JSON.stringify(m));
  await p.screenshot({ path: OUT + 's5-bezec.png' });
  await bezec.getByRole('button', { name: 'Dokončit', exact: true }).click();
  const presto = bezec.getByRole('button', { name: 'Přesto dokončit' });
  if (await dokud(() => presto.isVisible(), 1500)) await presto.click();
  const hotovo = p.locator('[data-bezec-hotovo]');
  await hotovo.waitFor();
  tvrdi('N94: shrnutí „Postup je hotový“ zmizí samo', await dokud(async () => await hotovo.count() === 0, 11000));
  tvrdi('N94: po zavření běžce stránka nemá dole prázdné místo navíc', await p.evaluate(() => !('bezecOtevren' in document.documentElement.dataset)));
  tvrdi('N94: bez chyb v konzoli', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
});

// N95 + N96) Kdo vyrobil, jednotka u čísla, burza pro vedení.
await cast('N95', async () => {
  const { ctx, p } = await demo('/demo?scena=sklad&role=vedeni');
  const vyr = (await api(p, '/api/inventory/to-make')).d?.toMake ?? [];
  const sklad = (await api(p, '/api/inventory')).d;
  const seznam = sklad?.items ?? sklad?.inventory ?? sklad ?? [];
  let id = null;
  for (const z of seznam) { const r = await api(p, `/api/inventory/${z.id}/produce`, 'POST', { batches: 1 }); if (r.status === 200) { id = z.id; break; } }
  const po = (await api(p, '/api/inventory')).d;
  const z = (po?.items ?? po?.inventory ?? po ?? []).find(x => x.id === id);
  tvrdi('N95: po výrobě je u položky podepsaná Marta (kdo vyráběl), ne poslední autor', id != null && /Marta/.test(JSON.stringify(z)), JSON.stringify(z)?.slice(0, 300) + ` ${vyr.length}`);
  await ctx.close();
});
await cast('N96 rozvrh', async () => {
  for (const [locale, w] of [['cs-CZ', 1280], ['de-DE', 320]]) {
    const { ctx, p } = await demo('/demo?scena=rozvrh&role=vedeni', { w, h: 900, locale });
    const gen = p.getByRole('button', { name: /Vygenerovat rozvrh|Dienstplan erstellen|generieren/i }).filter({ visible: true }).first();
    await gen.waitFor();
    if (locale === 'cs-CZ') {
      const t = await p.locator('[data-naklad-planu]').first().evaluate(el => el.textContent).catch(() => '');
      tvrdi('N96: „Naplánováno 37 h“ má mezi číslem a jednotkou mezeru', /\d\u00a0h/.test(t) && !/\dh/.test(t), t.slice(0, 120));
    }
    await gen.click();
    const ulozit = p.locator('.ph-hlavni button').filter({ hasText: /publikovat|veröffentlichen/ }).first();
    if (await dokud(() => ulozit.isVisible(), 12000)) {
      await p.waitForTimeout(500);
      const r = await ulozit.evaluate(el => { const q = el.getBoundingClientRect(); return { vpravo: innerWidth - q.right, orez: el.scrollWidth > el.clientWidth + 1, h: q.height }; });
      tvrdi(`N75 (${locale} ${w}): „Uložit a publikovat“ nesahá k hraně a text se vejde`, r.vpravo >= 12 && !r.orez && r.h >= 44, JSON.stringify(r));
    } else tvrdi(`N75 (${locale} ${w}): návrh rozvrhu ukáže „Uložit a publikovat“`, false);
    await p.screenshot({ path: OUT + `s5-rozvrh-${w}.png` });
    await ctx.close();
  }
});

await b.close();
konec();
