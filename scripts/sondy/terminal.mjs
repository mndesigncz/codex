// Terminál na tabletu (záložka „Terminál" v kiosku) proti ukázce /demo?scena=terminal — bez databáze.
//
//   T1 Stoly: záložka Terminál je první, mapa ukazuje stoly s otevřenými účty, objednávku hosta a „Rychlý účet".
//   T2 Rychlost: po výběru stolu jdou na účet tři položky nejvýš čtyřmi klepnutími (kategorie se počítá).
//   T3 Platba hotově: rychlá bankovka, vrácení hostovi, účtenka s QR odkazem.
//   T4 Měření: žádný text pod 14 px a žádný dotykový cíl pod 44 px v záložce a jejích oknech.
//   T5 Offline: výpadek spojení → pruh „Bez internetu", počet čekajících; platba hotově jde do fronty a
//      obrazovka řekne „čeká na odeslání"; po připojení se fronta odešle a číslo účtenky dorazí.
//   T6 QR Platba: velký QR s částkou a VS, „Zaplaceno QR".
//   T7 Na výšku (820 × 1180) totéž bez vodorovného posuvníku.
//
// Snímky (deviceScaleFactor 1) 1180 × 820 a 820 × 1180 do SONDY_SNIMKY (výchozí složka scratchpadu session).
//   SONDY_ZAKLAD=http://localhost:3000 node scripts/sondy/terminal.mjs
import { mkdirSync } from 'node:fs';
import { browser, tvrdi, konec, BASE } from './k68-spolecne.mjs';

const SNIMKY = process.env.SONDY_SNIMKY ?? '/tmp/claude-0/s/884221907056/scratchpad/shots/';
mkdirSync(SNIMKY, { recursive: true });
const b = await browser();

/** Změří text pod 14 px a dotykové cíle pod 44 px v pracovní ploše Terminálu a jeho oknech. */
const MERENI = () => {
  const koren = [...document.querySelectorAll('[data-terminal], .terminal-okno')];
  const videt = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0; };
  const popis = (el) => `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} „${(el.textContent || '').trim().slice(0, 28)}“`;
  const male = [], uzke = [];
  for (const k of koren) {
    for (const el of [k, ...k.querySelectorAll('*')]) {
      if (!videt(el)) continue;
      const maText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if (maText) { const f = parseFloat(getComputedStyle(el).fontSize); if (f < 13.99) male.push(`${popis(el)} ${f}px`); }
      if (el.matches('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=checkbox], [role=radio], [role=tab]')) {
        if (el.closest('.sr-only')) continue;
        let r = el.getBoundingClientRect();
        // `tap-target` rozšiřuje dotykovou plochu přes ::before (DESIGN: kiosk) a položka segmentu leží v 44px dráze.
        const pr = getComputedStyle(el, '::before');
        if (pr.content !== 'none' && pr.position === 'absolute') r = { width: Math.max(r.width, parseFloat(pr.width) || 0), height: Math.max(r.height, parseFloat(pr.height) || 0) };
        const draha = el.closest('[role=tablist]');
        if (draha && el.matches('[role=tab]')) { const d = draha.getBoundingClientRect(); r = { width: r.width, height: Math.max(r.height, d.height) }; }
        if (r.width < 43.5 || r.height < 43.5) uzke.push(`${popis(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
    }
  }
  return { male, uzke };
};

async function otevri(vp) {
  const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, locale: 'cs-CZ' });
  const p = await ctx.newPage();
  const chyby = [];
  p.on('pageerror', e => chyby.push(`pageerror: ${String(e).slice(0, 200)}`));
  p.on('console', m => { if (m.type() === 'error') chyby.push(m.text().slice(0, 200)); });
  await p.goto(BASE + '/demo?scena=terminal', { waitUntil: 'networkidle' });
  await p.waitForFunction(() => (window.__demoUdalosti ?? []).some(u => u.typ === 'demo-pripraveno'), null, { timeout: 30000 });
  await p.getByRole('button', { name: 'Rychlý účet' }).waitFor({ timeout: 15000 });
  return { ctx, p, chyby };
}

const cena = (n) => new RegExp(`${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\\s?')}\\s*Kč`);
let klepnuti = 0;
const klik = async (loc) => { klepnuti++; await loc.click(); };
const mereni = async (p, kde) => {
  const m = await p.evaluate(MERENI);
  tvrdi(`T4 ${kde}: žádný text pod 14 px`, m.male.length === 0, m.male.slice(0, 5).join(' | '));
  tvrdi(`T4 ${kde}: žádný dotykový cíl pod 44 px`, m.uzke.length === 0, m.uzke.slice(0, 6).join(' | '));
};
const bezPosuvniku = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const kategorie = (p, nazev) => p.locator('nav[aria-label="Kategorie"] button', { hasText: nazev });

// ---------------------------------------------------------------------------------------------------------------
// Na šířku 1180 × 820
// ---------------------------------------------------------------------------------------------------------------
{
  const { ctx, p, chyby } = await otevri({ width: 1180, height: 820 });
  const zalozky = await p.locator('nav button').allInnerTexts();
  tvrdi('T1 záložka Terminál je první v pásu', /^Terminál/.test(zalozky[0] ?? ''), zalozky.join(' | '));
  const telo = await p.locator('body').innerText();
  tvrdi('T1 mapa: stůl s otevřeným účtem ukazuje částku a minuty', /Stůl 2[\s\S]*335\s?Kč[\s\S]*52 min/.test(telo));
  tvrdi('T1 mapa: objednávka hosta má odznak', /Od hostů: 1/.test(telo));
  tvrdi('T1 účty bez stolu mají vlastní pás', /Účty bez stolu[\s\S]*Pavel \(s sebou\)/.test(telo));
  await mereni(p, 'stoly');
  await p.screenshot({ path: SNIMKY + 'terminal-stoly-1180x820.png' });

  await p.getByRole('tab', { name: 'Seznam' }).click();
  tvrdi('T1 seznam: karty stolů', await p.getByRole('button', { name: /^Stůl 1/ }).isVisible());
  await p.getByRole('tab', { name: 'Mapa' }).click();

  await p.getByRole('button', { name: /^Stůl 3/ }).click();
  await p.getByRole('button', { name: 'Zaplatit' }).waitFor();
  tvrdi('T2 prázdný účet: Zaplatit je vypnuté a místo prázdna je nápověda', await p.getByRole('button', { name: 'Zaplatit' }).isDisabled() && await p.getByText('Klepni na dlaždici').isVisible());
  tvrdi('T2 účet je celá obrazovka (záložky tabletu zmizely)', !(await p.locator('nav button', { hasText: 'Úkoly' }).isVisible().catch(() => false)));
  await p.screenshot({ path: SNIMKY + 'terminal-ucet-prazdny-1180x820.png' });

  // Tři položky nejvýš čtyřmi klepnutími po výběru stolu: čaj (1), kategorie Káva (2), espresso (3), cappuccino (4)
  klepnuti = 0;
  await klik(p.getByRole('button', { name: 'Bylinný čaj', exact: true }));
  await klik(kategorie(p, 'Káva'));
  await klik(p.getByRole('button', { name: 'Espresso', exact: true }));
  await klik(p.getByRole('button', { name: 'Cappuccino', exact: true }));
  const panel = p.locator('aside[aria-label="Účet"]');
  await panel.getByText('Cappuccino').waitFor();
  tvrdi(`T2 tři položky na účtu ${klepnuti} klepnutími (nejvýš 4)`, klepnuti <= 4 && (await panel.locator('li').count()) === 3, `klepnutí ${klepnuti}, řádků ${await panel.locator('li').count()}`);
  tvrdi('T2 součet: 70 + 55 + 75 = 200', await panel.getByText(cena(200)).first().isVisible());
  await p.getByRole('button', { name: 'Espresso', exact: true }).click();
  tvrdi('T2 druhé klepnutí na Espresso přičte kus (3 řádky, 255 Kč)', (await panel.locator('li').count()) === 3 && await panel.getByText(cena(255)).first().isVisible());
  await panel.getByRole('button', { name: /^Ubrat kus: Espresso/ }).click();
  tvrdi('T2 „−" čerstvé položky ji opraví hned (200 Kč)', await panel.getByText(cena(200)).first().isVisible());
  await kategorie(p, 'Čaje').click();
  await p.getByRole('button', { name: 'Zelený čaj', exact: true }).click();
  tvrdi('T2 položka s velikostí otevře okno s volbou', await p.getByRole('button', { name: /Velká konvička/ }).isVisible());
  await mereni(p, 'výběr velikosti');
  await p.screenshot({ path: SNIMKY + 'terminal-vyber-1180x820.png' });
  await p.getByRole('button', { name: 'Zrušit' }).click();
  await mereni(p, 'účet');
  await p.screenshot({ path: SNIMKY + 'terminal-ucet-1180x820.png' });

  // Platba hotově: 200 Kč, host dá 500 → vrátit 300
  await p.getByRole('button', { name: 'Zaplatit' }).click();
  await p.getByRole('button', { name: 'Zaplaceno hotově' }).waitFor();
  const okno = p.locator('.terminal-okno');
  tvrdi('T3 okno platby: k úhradě hotově 200 Kč', await okno.getByText('K úhradě hotově').isVisible() && await okno.getByText(cena(200)).first().isVisible());
  await okno.getByRole('group', { name: 'Přijatá hotovost' }).getByRole('button', { name: cena(500) }).click();
  tvrdi('T3 vrácení hostovi 300 Kč', await okno.getByText('Vrátit hostovi').isVisible() && await okno.getByText(cena(300)).first().isVisible());
  await mereni(p, 'platba');
  await p.screenshot({ path: SNIMKY + 'terminal-platba-1180x820.png' });
  await p.getByRole('button', { name: 'Zaplaceno hotově' }).click();
  await p.getByRole('heading', { name: 'Zaplaceno', exact: true }).waitFor();
  const text = await p.locator('body').innerText();
  tvrdi('T3 účtenka: číslo, vrátit hostovi 300 Kč, přijato 500 Kč', /Účtenka č\. \d+/.test(text) && /Vrátit hostovi[\s\S]*300\s?Kč/.test(text) && /Přijato\s+500\s?Kč/.test(text));
  tvrdi('T3 účtenka: QR s odkazem pro hosta', await p.locator('svg[role="img"][aria-label="Odkaz na účtenku"]').isVisible());
  tvrdi('T3 po zaplacení není „čeká na odeslání"', !/čeká na odeslání/i.test(text));
  await mereni(p, 'účtenka');
  await p.screenshot({ path: SNIMKY + 'terminal-uctenka-1180x820.png' });
  await p.getByRole('button', { name: 'Ke stolům' }).click();
  await p.getByRole('button', { name: 'Rychlý účet' }).waitFor();
  tvrdi('T3 stůl 3 je zase volný', /Stůl 3[\s\S]{0,40}Volný/.test(await p.locator('body').innerText()));

  // T6 QR platba na Stůl 2 (335 Kč)
  await p.getByRole('button', { name: /^Stůl 2/ }).click();
  await p.getByRole('button', { name: 'Zaplatit' }).click();
  await p.getByRole('radio', { name: 'QR Platba' }).click();
  await p.locator('.terminal-okno svg[role="img"][aria-label="QR Platba"]').waitFor({ timeout: 8000 });
  const qrText = await p.locator('.terminal-okno').innerText();
  tvrdi('T6 QR Platba: částka a variabilní symbol', /335\s?Kč/.test(qrText) && /Variabilní symbol: 1\b/.test(qrText), qrText.slice(0, 300));
  await mereni(p, 'QR platba');
  await p.screenshot({ path: SNIMKY + 'terminal-qr-1180x820.png' });
  await p.getByRole('button', { name: 'Zaplaceno QR' }).click();
  await p.getByRole('heading', { name: 'Zaplaceno', exact: true }).waitFor();
  tvrdi('T6 po QR platbě účtenka bez vrácení hotovosti', !/Vrátit hostovi/.test(await p.locator('body').innerText()));
  await p.getByRole('button', { name: 'Ke stolům' }).click();

  // T5 offline
  await p.getByRole('button', { name: 'Rychlý účet' }).click();
  await p.getByRole('button', { name: 'Zaplatit' }).waitFor();
  await p.evaluate(() => {
    const puvodni = window.fetch.bind(window);
    window.__offline = true;
    window.fetch = (u, ...a) => (window.__offline && /\/api\/terminal\//.test(String(u?.url ?? u)) ? Promise.reject(new TypeError('Failed to fetch')) : puvodni(u, ...a));
  });
  await p.getByRole('button', { name: 'Bylinný čaj', exact: true }).click();
  await p.getByRole('button', { name: 'Bylinný čaj', exact: true }).click();
  await p.getByText('Bez internetu').first().waitFor({ timeout: 8000 });
  const ofl = await p.locator('body').innerText();
  tvrdi('T5 offline: pruh „Bez internetu" a počet čekajících', /Bez internetu/.test(ofl) && /Čeká na odeslání: \d+/.test(ofl));
  tvrdi('T5 offline: položka je na účtu hned (2× Bylinný čaj = 140 Kč)', await p.locator('aside[aria-label="Účet"]').getByText(cena(140)).first().isVisible());
  await p.screenshot({ path: SNIMKY + 'terminal-offline-1180x820.png' });
  await p.getByRole('button', { name: 'Zaplatit' }).click();
  await p.getByRole('button', { name: 'Zaplaceno hotově' }).click();
  await p.getByRole('heading', { name: /čeká na odeslání/i }).waitFor({ timeout: 8000 });
  const cekaTxt = await p.locator('body').innerText();
  tvrdi('T5 offline platba: „čeká na odeslání", číslo účtenky ještě není', /Platba čeká na odeslání/.test(cekaTxt) && !/Účtenka č\. \d+/.test(cekaTxt));
  tvrdi('T5 offline platba: nikde není „Zaplaceno" jako hotová věc', !(await p.getByRole('heading', { name: 'Zaplaceno', exact: true }).isVisible().catch(() => false)));
  await p.evaluate(() => { window.__offline = false; window.dispatchEvent(new Event('online')); });
  await p.getByRole('heading', { name: 'Zaplaceno', exact: true }).waitFor({ timeout: 10000 });
  const hotovo = await p.locator('body').innerText();
  tvrdi('T5 po připojení se fronta odešle, číslo účtenky dorazí a pruh zmizí', /Účtenka č\. \d+/.test(hotovo) && !/Bez internetu/.test(hotovo) && !/Čeká na odeslání/.test(hotovo));

  // Pokladna
  await p.getByRole('button', { name: 'Ke stolům' }).click();
  await p.getByRole('tab', { name: 'Pokladna' }).click();
  await p.getByText('Hotovost v pokladně').waitFor();
  const pok = await p.locator('body').innerText();
  tvrdi('T8 pokladna: tržby hotově / QR / počet účtů a odkaz na uzávěrku', /Hotově/.test(pok) && /QR Platba/.test(pok) && /Účtů/.test(pok) && /Otevřít uzávěrku/.test(pok));
  await p.getByRole('button', { name: 'Vklad', exact: true }).click();
  await p.locator('#pohyb-castka').fill('500');
  await p.getByRole('button', { name: 'Zapsat vklad' }).click();
  await p.getByText('Vklad zapsán.').waitFor();
  await mereni(p, 'pokladna');
  await p.screenshot({ path: SNIMKY + 'terminal-pokladna-1180x820.png' });

  tvrdi('T-konzole: bez chyb', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------------------------
// Na výšku 820 × 1180
// ---------------------------------------------------------------------------------------------------------------
{
  const { ctx, p, chyby } = await otevri({ width: 820, height: 1180 });
  tvrdi('T7 na výšku: bez vodorovného posuvníku (stoly)', await bezPosuvniku(p));
  await p.screenshot({ path: SNIMKY + 'terminal-stoly-820x1180.png' });
  await p.getByRole('button', { name: /^Stůl 2/ }).click();
  await p.getByRole('button', { name: 'Zaplatit' }).waitFor();
  const panel = p.locator('aside[aria-label="Účet"]');
  tvrdi('T7 na výšku: účet stolu 2 má řádky a součet', await panel.locator('li').count() === 2 && await panel.getByText(cena(335)).first().isVisible());
  tvrdi('T7 na výšku: bez vodorovného posuvníku (účet)', await bezPosuvniku(p));
  await mereni(p, 'účet na výšku');
  await p.screenshot({ path: SNIMKY + 'terminal-ucet-820x1180.png' });
  await p.getByRole('button', { name: 'Zaplatit' }).click();
  await p.getByRole('button', { name: 'Zaplaceno hotově' }).waitFor();
  tvrdi('T7 na výšku: platba bez posuvníku', await bezPosuvniku(p));
  await p.screenshot({ path: SNIMKY + 'terminal-platba-820x1180.png' });
  tvrdi('T-konzole (na výšku): bez chyb', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

await konec();
