// Terminál: tisk účtenky a bonu a účtenka e-mailem (docs/TERMINAL.md, F10) proti ukázce /demo?scena=terminal — bez databáze.
//
//   P1 Po zaplacení jde účtenka vytisknout: výtisk je ve stránce, v tiskovém režimu je vidět jen on,
//      stránka má šířku pásky z nastavení (80 mm), nic nepřetéká a je na něm podnik, položky, celkem a platba.
//   P2 Šířka 58 mm z Nastavení › Pokladna se propíše do výtisku (PDF má 58 mm a jednu stránku).
//   P3 Účtenka e-mailem: špatná adresa řekne proč, ukázka přizná, že neposílá, čtvrtý pokus narazí na limit.
//   P4 Odeslání objednávky nabídne „Vytisknout bon“; bon má stůl, chod a položky velkým písmem.
//   P5 Odebrání odeslané položky nechá pár vteřin „Vrátit zpět“ (N54) a položka se vrátí.
//   P6 Historie: detail účtu má Vytisknout i e-mail; nic se nerozjede na 390 px.
//   P7 Veřejná účtenka /u/<token> má Vytisknout se stejným výtiskem.
//
//   SONDY_ZAKLAD=http://localhost:3000 node scripts/sondy/terminal-tisk.mjs   (SONDY_SNIMKY=složka uloží snímky a PDF)
import { mkdirSync } from 'node:fs';
import { browser, tvrdi, konec, pragaCas, BASE } from './k68-spolecne.mjs';

const SNIMKY = process.env.SONDY_SNIMKY;
if (SNIMKY) mkdirSync(SNIMKY, { recursive: true });
const b = await browser();

async function otevri({ sirka, vyska, mobil }) {
  const ctx = await b.newContext({ viewport: { width: sirka, height: vyska }, deviceScaleFactor: 1, isMobile: mobil, hasTouch: mobil, locale: 'cs-CZ' });
  await ctx.clock.install({ time: pragaCas('18:00') });
  // Tiskový dialog by sondu zastavil: počítá se jen, že ho Terminál zavolal.
  await ctx.addInitScript(() => { window.__tisku = 0; window.print = () => { window.__tisku += 1; }; });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  const chyby = [];
  p.on('pageerror', e => chyby.push(String(e).slice(0, 200)));
  p.on('console', m => { if (m.type() === 'error') chyby.push(m.text().slice(0, 200)); });
  await p.goto(`${BASE}/demo?scena=terminal${mobil ? '&mobil=1' : ''}`, { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: 'Nový účet' }).waitFor({ timeout: 30000 });
  return { ctx, p, chyby };
}
const foto = async (p, jmeno) => { if (SNIMKY) { await p.waitForTimeout(350); await p.screenshot({ path: `${SNIMKY}/${jmeno}.png` }); } };
const stul = (p, n) => p.getByRole('button', { name: new RegExp(`^${n} · `) });
const akce = (p) => p.getByRole('region', { name: 'Akce účtu' });
const bezPosuvu = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const tisku = (p) => p.evaluate(() => window.__tisku);

/** Co je připravené k tisku: text, šířka z nastavení, přetékání a co zůstane vidět v tiskovém režimu. */
async function vytisk(p, jmeno) {
  await p.locator('#mgr-tisk').waitFor({ state: 'attached' });
  await p.emulateMedia({ media: 'print' });
  const v = await p.evaluate(() => {
    const el = document.getElementById('mgr-tisk');
    const styl = document.getElementById('mgr-tisk-styl')?.textContent ?? '';
    const stranka = /@page\s*\{\s*size:\s*([^;]+);/.exec(styl)?.[1] ?? '';
    const jine = [...document.body.children].filter(e => e !== el && !['SCRIPT', 'STYLE', 'LINK'].includes(e.tagName) && getComputedStyle(e).display !== 'none').map(e => e.tagName + (e.id ? '#' + e.id : ''));
    const barvy = [...el.querySelectorAll('*')].filter(e => { const s = getComputedStyle(e); return s.color !== 'rgb(0, 0, 0)' || !['rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)'].includes(s.backgroundColor); }).length;
    // Třídy výtisku se nesmí potkat se styly aplikace (.list kreslilo mezi řádky šedé linky).
    const linky = [...el.querySelectorAll('p.rad, p.udaj, p.nazev, p.pod')].filter(e => parseFloat(getComputedStyle(e).borderTopWidth) > 0 || parseFloat(getComputedStyle(e).borderBottomWidth) > 0).length;
    const presah = [...el.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5).length;
    return { text: el.innerText.replace(/\u00a0|\u202f/g, ' '), sirka: el.dataset.sirka, stranka, jine, barvy: barvy + linky, presah, sw: el.scrollWidth, cw: el.clientWidth };
  });
  let stran = null;
  if (SNIMKY) {
    const pdf = await p.pdf({ path: `${SNIMKY}/${jmeno}.pdf`, preferCSSPageSize: true });
    stran = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  }
  await p.emulateMedia({ media: 'screen' });
  return { ...v, stran };
}

async function tok({ sirka, vyska, mobil }) {
  const v = mobil ? `telefon ${sirka}` : 'tablet';
  const { ctx, p, chyby } = await otevri({ sirka, vyska, mobil });

  // P2 předem: šířka 58 mm jen na telefonu 320, ať jsou v jednom běhu vidět obě pásky.
  const uzka = sirka === 320;
  if (uzka) {
    const ok = await p.evaluate(() => fetch('/api/terminal/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receiptWidth: '58' }) }).then(r => r.ok));
    const spatne = await p.evaluate(() => fetch('/api/terminal/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receiptWidth: '70' }) }).then(r => r.status));
    tvrdi(`P2 ${v}: šířka 58 mm se uloží, neznámá šířka se odmítne`, ok && spatne === 400, `${ok} ${spatne}`);
    // Tablet si nastavení dotáhne při návratu do popředí (ukázka po novém načtení začíná od nuly).
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(900);
  }
  const mm = uzka ? '58' : '80';

  // P4 + P5: objednávka, odeslání, bon, odebrání odeslané položky a vrácení.
  await stul(p, 'Pódium 2').click();
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  await p.locator('nav[aria-label="Kategorie"] button', { hasText: 'Nealko' }).click();
  await p.getByRole('button', { name: 'Kombucha', exact: true }).click();
  await akce(p).getByRole('button', { name: /^Odeslat/ }).click();
  const nabidka = p.locator('[data-kratka-nabidka]');
  const bonTl = nabidka.getByRole('button', { name: 'Vytisknout bon' });
  tvrdi(`P4 ${v}: po odeslání se nabídne tisk bonu`, await bonTl.waitFor().then(() => true, () => false));
  await foto(p, `nabidka-bonu-${sirka}`);
  tvrdi(`P4 ${v}: nabídka nezpůsobí vodorovný posuv`, await bezPosuvu(p));
  const pred = await tisku(p);
  await bonTl.click();
  await p.waitForFunction(n => window.__tisku > n, pred);
  let d = await vytisk(p, `bon-${mm}-${sirka}`);
  tvrdi(`P4 ${v}: bon má stůl, položky a šířku ${mm} mm`, /Pódium 2/.test(d.text) && /Karkade/.test(d.text) && /Kombucha/.test(d.text) && d.sirka === mm && d.stranka.startsWith(`${mm}mm`), `${d.sirka} | ${d.stranka} | ${d.text.slice(0, 120)}`);
  tvrdi(`P4 ${v}: bon je černobílý a nepřetéká`, d.barvy === 0 && d.presah === 0 && d.sw <= d.cw, JSON.stringify({ barvy: d.barvy, presah: d.presah, sw: d.sw, cw: d.cw }));

  if (mobil) await p.getByRole('button', { name: 'Zobrazit účet' }).click();
  const panel = p.locator('aside[aria-label="Účet"]');
  await panel.getByRole('button', { name: /^Kombucha/ }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Odebrat', exact: true }).click();
  const zpet = nabidka.getByRole('button', { name: 'Vrátit zpět' });
  tvrdi(`P5 ${v}: odeslaná položka zmizí hned a nabídne se Vrátit zpět`, await zpet.waitFor().then(() => true, () => false) && await panel.getByRole('button', { name: /^Kombucha/ }).count() === 0);
  await foto(p, `vratit-zpet-${sirka}`);
  // „Odebrat“ v okně leží nad „Vrátit zpět“: do 450 ms na stejném místě je to druhé klepnutí z dvojitého a Terminál
  // ho schválně pohltí (ztlumKlepnuti). Člověk nabídku nejdřív přečte, stroj klepne za desítky ms.
  await p.waitForTimeout(500);
  await zpet.click();
  tvrdi(`P5 ${v}: Vrátit zpět položku vrátí`, await panel.getByRole('button', { name: /^Kombucha/ }).waitFor().then(() => true, () => false));

  // P1: platba a tisk účtenky.
  await (mobil ? p.getByRole('region', { name: 'Akce účtu' }).getByRole('button', { name: 'Zaplatit' }) : p.getByRole('button', { name: /^Zaplatit/ })).first().click();
  await p.getByRole('button', { name: /Dokončit platbu/ }).click();
  await p.getByRole('heading', { name: 'Zaplaceno' }).waitFor();
  const tl = p.getByRole('button', { name: 'Vytisknout', exact: true });
  tvrdi(`P1 ${v}: po zaplacení je Vytisknout i pole pro e-mail`, await tl.isVisible() && await p.locator('#uct-email').isVisible());
  await foto(p, `zaplaceno-${sirka}`);
  tvrdi(`P1 ${v}: obrazovka po platbě bez vodorovného posuvu`, await bezPosuvu(p));
  const pred2 = await tisku(p);
  await tl.click();
  await p.waitForFunction(n => window.__tisku > n, pred2);
  d = await vytisk(p, `uctenka-${mm}-${sirka}`);
  tvrdi(`P1 ${v}: v tiskovém režimu je na stránce jen účtenka`, d.jine.length === 0, d.jine.join(' '));
  tvrdi(`P1 ${v}: stránka má šířku pásky ${mm} mm a výšku podle obsahu`, d.sirka === mm && new RegExp(`^${mm}mm \\d+mm$`).test(d.stranka), d.stranka);
  tvrdi(`P1 ${v}: na účtence je podnik, položky, celkem, platba a čas`, ['Karkade', 'Kombucha', 'Celkem', 'Hotově', 'Účtenka č.'].every(s => d.text.includes(s)) && /\d{1,2}:\d{2}/.test(d.text), d.text.slice(0, 300));
  tvrdi(`P1 ${v}: účtenka je černobílá a nic nepřetéká`, d.barvy === 0 && d.presah === 0 && d.sw <= d.cw, JSON.stringify({ barvy: d.barvy, presah: d.presah, sw: d.sw, cw: d.cw }));
  if (d.stran != null) tvrdi(`P1 ${v}: PDF pásky má jednu stránku`, d.stran === 1, String(d.stran));

  // P3: e-mail.
  const pole = p.locator('#uct-email');
  const poslat = p.locator('[data-uctenka-email]').getByRole('button', { name: 'Poslat' });
  const stav = p.locator('#uct-email-stav');
  await pole.fill('host@');
  await poslat.click();
  tvrdi(`P3 ${v}: špatná adresa řekne proč`, /platnou e-mailovou adresu/.test(await stav.innerText()));
  for (let i = 0; i < 3; i++) {
    await pole.fill('jana.novakova@example.com');
    await poslat.click();
    await p.waitForFunction(() => /Ukázka/.test(document.getElementById('uct-email-stav')?.innerText ?? '') && !document.getElementById('uct-email')?.value);
  }
  const hlaska = await stav.innerText();
  // Kolo 4 (N81): hláška ukazuje CELOU adresu, jak ji obsluha napsala — z masky „j•••@example.com" překlep poznat nešel
  // a pole se po odeslání vyprázdní. Maska zůstává tam, kde se něco ukládá (audit, odpověď serveru).
  tvrdi(`P3 ${v}: ukázka přizná, že neposílá, a ukáže adresu, na kterou by účtenka šla`, /Ukázka/.test(hlaska) && hlaska.includes('jana.novakova@example.com') && !/•/.test(hlaska), hlaska);
  tvrdi(`P3 ${v}: pole e-mailu má aspoň 240 px (na telefonu celou šířku) a hláška nepřetéká`, (await pole.evaluate(el => el.getBoundingClientRect().width)) >= 240
    && await stav.evaluate(el => el.scrollWidth <= el.clientWidth + 1) && await bezPosuvu(p), String(await pole.evaluate(el => Math.round(el.getBoundingClientRect().width))));
  await foto(p, `email-${sirka}`);
  await pole.fill('jana.novakova@example.com');
  await poslat.click();
  await p.waitForFunction(() => document.getElementById('uct-email-stav')?.getAttribute('role') === 'alert');
  tvrdi(`P3 ${v}: čtvrtý pokus na tutéž účtenku narazí na limit`, /víckrát|limit|později|už/i.test(await stav.innerText()), await stav.innerText());
  tvrdi(`P3 ${v}: e-mail nezpůsobí vodorovný posuv`, await bezPosuvu(p));

  // P6: Historie.
  await p.getByRole('button', { name: /Hotovo|Zpět na plán|Další účet/ }).first().click();
  await p.getByRole('navigation', { name: 'Terminál' }).getByRole('button', { name: /^Historie/ }).click();
  await p.getByRole('button', { name: /Pódium 2/ }).first().click();
  const okno = p.getByRole('dialog');
  await okno.locator('#uct-email').waitFor();
  await p.waitForTimeout(450); // okno vyjíždí
  tvrdi(`P6 ${v}: detail v Historii má Vytisknout i e-mail`, await okno.getByRole('button', { name: 'Vytisknout', exact: true }).isVisible() && await okno.locator('#uct-email').isVisible());
  await foto(p, `historie-${sirka}`);
  const mimo = await okno.evaluate(el => [...el.querySelectorAll('button')].filter(t => { const r = t.getBoundingClientRect(); const pr = getComputedStyle(t, '::before'); const vyska = pr.content !== 'none' && pr.position === 'absolute' ? Math.max(r.height, parseFloat(pr.height) || 0) : r.height; return r.width && (r.right > innerWidth + 0.5 || r.left < -0.5 || vyska < 43.5); }).map(t => `${(t.getAttribute('aria-label') || t.textContent).slice(0, 20)} ${Math.round(t.getBoundingClientRect().width)}×${Math.round(t.getBoundingClientRect().height)}`));
  tvrdi(`P6 ${v}: tlačítka detailu jsou celá na displeji a ≥ 44 px`, mimo.length === 0 && await bezPosuvu(p), mimo.join(' | '));
  const pred3 = await tisku(p);
  await okno.getByRole('button', { name: 'Vytisknout', exact: true }).click();
  await p.waitForFunction(n => window.__tisku > n, pred3);
  d = await vytisk(p, `historie-uctenka-${sirka}`);
  tvrdi(`P6 ${v}: z Historie se tiskne tatáž účtenka`, d.text.includes('Karkade') && d.text.includes('Celkem') && d.jine.length === 0, d.jine.join(' '));

  tvrdi(`${v}: bez chyb v konzoli`, chyby.length === 0, chyby.slice(0, 3).join(' | '));
  await ctx.close();
}

/** P7: veřejná účtenka pro hosta. */
async function verejna() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'cs-CZ' });
  await ctx.clock.install({ time: pragaCas('18:00') });
  await ctx.addInitScript(() => { window.__tisku = 0; window.print = () => { window.__tisku += 1; }; });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  await p.goto(`${BASE}/demo?scena=terminal&mobil=1`, { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: 'Nový účet' }).waitFor({ timeout: 30000 });
  await stul(p, 'Stůl 1').click();
  await akce(p).getByRole('button', { name: 'Zaplatit' }).click();
  await p.getByRole('button', { name: /Dokončit platbu/ }).click();
  await p.getByRole('heading', { name: 'Zaplaceno' }).waitFor();
  await p.getByRole('button', { name: /Náhled/ }).click();
  const okno = p.getByRole('dialog');
  await okno.getByRole('button', { name: 'Vytisknout', exact: true }).waitFor();
  tvrdi('P7 náhled účtenky pro hosta má Vytisknout', await okno.getByRole('button', { name: 'Vytisknout', exact: true }).isVisible());
  await foto(p, 'nahled-390');
  await ctx.close();
}

// Každý tok zvlášť: pád jednoho neschová výsledky ostatních.
const bezpecne = (jmeno, f) => f().catch(e => tvrdi(`${jmeno}: tok doběhl`, false, String(e).split('\n').slice(0, 3).join(' ')));
await Promise.all([
  bezpecne('tablet', () => tok({ sirka: 1180, vyska: 820, mobil: false })),
  bezpecne('telefon 390', () => tok({ sirka: 390, vyska: 844, mobil: true })),
  bezpecne('telefon 320', () => tok({ sirka: 320, vyska: 568, mobil: true })),
  bezpecne('veřejná účtenka', verejna),
]);
await konec();
