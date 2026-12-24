// Terminál na tabletu (záložka „Terminál" v kiosku, kolo 3 — směr C ve stylu Managera) proti ukázce /demo?scena=terminal — bez databáze.
//
//   T0 Dopoledne jsou na směně dva: tablet se nejdřív zeptá, kdo u něj stojí, a po výběru otevře Terminál.
//   T1 Plán: dlaždice stolů se stavem (částka, čas, neodesláno), inkoustová lišta Plán · Účty · Historie · Report · Stanice · Nový účet.
//   T2 Účet: volný stůl → tři položky (jedna s velikostí přes okno výběru), součet.
//   T3 Odeslat na bar: položky 1. chodu se označí jako odeslané.
//   T4 Rozdělit položku mezi 2 hosty: dva díly po polovině, součet účtu se nemění.
//   T5 Platba hotově s dýškem přepsáním částky, bankovka, vrácení, účtenka s QR odkazem.
//   T6 Měření: žádný text pod 14 px a žádný dotykový cíl pod 44 px (plán, účet, okna, platba, účtenka).
//   T7 Offline: výpadek → pruh „Bez internetu", položky hned na účtu, platba „čeká na odeslání", po připojení číslo účtenky.
//   T8 Ostatní obrazovky (Historie, Report, Stanice, editor stolů) se otevřou bez chyb v konzoli.
//   T9 Na výšku (820 × 1180) bez vodorovného posuvníku.
//
// Snímky (deviceScaleFactor 1) 1180 × 820 a 820 × 1180 do SONDY_SNIMKY (výchozí složka scratchpadu session).
//   SONDY_ZAKLAD=http://localhost:3000 node scripts/sondy/terminal.mjs
import { mkdirSync } from 'node:fs';
import { browser, tvrdi, konec, pragaCas, BASE } from './k68-spolecne.mjs';

const SNIMKY = process.env.SONDY_SNIMKY ?? '/tmp/claude-0/s/884221907056/scratchpad/shots3/sonda/';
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

// Kdo je v ukázce na směně, plyne z denní doby (ráno Tomáš a Petra, od 14:00 Eliška sama až do uzávěrky).
// Tok proto běží v pevných 18:00 s jedním člověkem; ptaní při dvou lidech hlídá T0. Bez toho sonda
// procházela jen odpoledne a dopoledne čekala na „Nový účet" za otázkou „Kdo teď u tabletu stojí?".
async function otevri(vp, hm = '18:00') {
  const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, locale: 'cs-CZ' });
  await ctx.clock.install({ time: pragaCas(hm) });
  const p = await ctx.newPage();
  const chyby = [];
  p.on('pageerror', e => chyby.push(`pageerror: ${String(e).slice(0, 200)}`));
  p.on('console', m => { if (m.type() === 'error') chyby.push(m.text().slice(0, 200)); });
  await p.goto(BASE + '/demo?scena=terminal', { waitUntil: 'networkidle' });
  await p.waitForFunction(() => (window.__demoUdalosti ?? []).some(u => u.typ === 'demo-pripraveno'), null, { timeout: 30000 });
  if (hm === '18:00') await p.getByRole('button', { name: 'Nový účet' }).waitFor({ timeout: 15000 });
  return { ctx, p, chyby };
}

const cena = (n) => new RegExp(`${String(n).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '\\s?')}\\s*Kč`);
const mereni = async (p, kde) => {
  await p.waitForTimeout(350);
  const m = await p.evaluate(MERENI);
  tvrdi(`T6 ${kde}: žádný text pod 14 px`, m.male.length === 0, m.male.slice(0, 5).join(' | '));
  tvrdi(`T6 ${kde}: žádný dotykový cíl pod 44 px`, m.uzke.length === 0, m.uzke.slice(0, 6).join(' | '));
};
const bezPosuvniku = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const kategorie = (p, nazev) => p.locator('nav[aria-label="Kategorie"] button', { hasText: nazev });
const stul = (p, n) => p.getByRole('button', { name: new RegExp(`^${n} · \\d`) });

// ---------------------------------------------------------------------------------------------------------------
// Dopoledne, dva lidé na směně
// ---------------------------------------------------------------------------------------------------------------
{
  const { ctx, p } = await otevri({ width: 1180, height: 820 }, '10:50');
  await p.getByRole('heading', { name: 'Kdo teď u tabletu stojí?' }).waitFor({ timeout: 15000 });
  tvrdi('T0 dva na směně: dokud tablet neví, kdo u něj stojí, neprodává', await p.getByRole('button', { name: 'Nový účet' }).count() === 0);
  await p.getByRole('button', { name: 'Vybrat sebe' }).click();
  await p.getByRole('dialog').getByRole('button', { name: /Tomáš/ }).click();
  tvrdi('T0 po výběru člověka se otevře plán stolů', await p.getByRole('button', { name: 'Nový účet' }).waitFor({ timeout: 8000 }).then(() => true, () => false));
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------------------------
// Na šířku 1180 × 820: celý tok
// ---------------------------------------------------------------------------------------------------------------
{
  const { ctx, p, chyby } = await otevri({ width: 1180, height: 820 });
  const zalozky = await p.locator('nav button').allInnerTexts();
  tvrdi('T1 záložka Terminál je první v pásu', /^Terminál/.test(zalozky[0] ?? ''), zalozky.join(' | '));
  const poradi = await p.locator('ul[aria-label], section ul').first().locator('li button').evaluateAll(els => els.map(e => e.getAttribute('aria-label').split(' · ')[0]));
  tvrdi('T1 dlaždice v pořadí Pódium 1–2, 1–8, Lounge 1–3', poradi.join('|') === ['Pódium 1', 'Pódium 2', ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => `Stůl ${n}`), 'Lounge 1', 'Lounge 2', 'Lounge 3'].join('|'), poradi.join('|'));
  tvrdi('T1 jedna místnost: bez záložek a bez nadpisu sekce', await p.getByRole('tab').count() === 0);
  tvrdi('T1 stůl s účtem ukazuje částku', await stul(p, 'Pódium 1').isVisible() && /306\s?Kč/.test(await stul(p, 'Pódium 1').getAttribute('aria-label')));
  tvrdi('T1 upozornění „neodesláno“ vede na stůl 2', await p.getByRole('button', { name: 'Stůl 2 · neodesláno' }).isVisible());
  const lista = p.getByRole('navigation', { name: 'Terminál' });
  tvrdi('T1 lišta: Plán, Účty, Historie, Report, Stanice', (await lista.innerText()).split('\n').join(' ').match(/Plán.*Účty.*Historie.*Report.*Stanice.*Nový účet/) != null, await lista.innerText());
  await mereni(p, 'plán');
  await p.screenshot({ path: SNIMKY + 'terminal-plan-1180x820.png' });

  // T2 volné Pódium 2 → Karkade, Kombucha, Japonský zelený 0,5 l
  await p.getByRole('button', { name: /^Pódium 2 · Volný/ }).click();
  await p.getByRole('button', { name: /^Zaplatit/ }).waitFor();
  const panel = p.locator('aside[aria-label="Účet"]');
  tvrdi('T2 prázdný účet: Zaplatit je vypnuté, nápověda místo prázdna', await p.getByRole('button', { name: /^Zaplatit/ }).isDisabled() && await p.getByText('Klepni na dlaždici').isVisible());
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  await kategorie(p, 'Nealko').click();
  await p.getByRole('button', { name: 'Kombucha', exact: true }).click();
  await kategorie(p, 'Čaje').click();
  await p.getByRole('button', { name: 'Japonský zelený', exact: true }).click();
  const okno = p.locator('.terminal-okno');
  await okno.getByRole('button', { name: /0,5 l/ }).waitFor();
  await mereni(p, 'výběr velikosti');
  await p.screenshot({ path: SNIMKY + 'terminal-varianty-1180x820.png' });
  await okno.getByRole('button', { name: /0,5 l/ }).click();
  await okno.getByRole('button', { name: /^Přidat na účet/ }).click();
  await panel.getByText('Japonský zelený – 0,5 l').waitFor();
  tvrdi('T2 tři položky na účtu, součet 69 + 75 + 98 = 242', (await panel.locator('li').count()) === 3 && await p.getByRole('region', { name: 'Akce účtu' }).getByText(cena(242)).filter({ visible: true }).isVisible());
  await mereni(p, 'účet');

  // T3 odeslat na bar
  await p.getByRole('region', { name: 'Akce účtu' }).getByRole('button', { name: /^Odeslat/ }).click();
  await panel.getByText(/Odesláno \d/).waitFor({ timeout: 8000 });
  tvrdi('T3 odesláno: 1. chod má „Odesláno“ a nic nečeká', await p.getByRole('region', { name: 'Akce účtu' }).getByRole('button', { name: /^Odeslat/ }).isDisabled());
  await p.screenshot({ path: SNIMKY + 'terminal-ucet-1180x820.png' });

  // T4 rozdělit Kombuchu mezi 2 hosty
  await panel.getByRole('button', { name: /^Kombucha/ }).click();
  await okno.getByRole('button', { name: 'Rozdělit mezi hosty' }).click();
  await okno.getByRole('button', { name: '2', exact: true }).click();
  tvrdi('T4 náhled: každý zaplatí 37,50 Kč', /Každý zaplatí 37,50\s?Kč/.test(await okno.innerText()));
  await mereni(p, 'rozdělení položky');
  await p.screenshot({ path: SNIMKY + 'terminal-rozdelit-1180x820.png' });
  await okno.getByRole('button', { name: 'Rozdělit na 2' }).click();
  await panel.getByText('1/2').first().waitFor();
  tvrdi('T4 dva díly Kombuchy po 37,50 Kč, součet zůstává 242 Kč', (await panel.getByRole('button', { name: /^Kombucha · 37,50/ }).count()) === 2 && await p.getByRole('region', { name: 'Akce účtu' }).getByText(cena(242)).filter({ visible: true }).isVisible());

  // T5 platba hotově: host dá 260 (dýško 18), platí pětistovkou → vrátit 240
  await p.getByRole('button', { name: /^Zaplatit/ }).click();
  await p.getByRole('button', { name: /Dokončit platbu/ }).waitFor();
  const klav = p.getByRole('group', { name: 'Klávesnice' });
  await klav.getByRole('button', { name: 'Vymazat' }).click();
  for (const c of '260') await klav.getByRole('button', { name: c, exact: true }).click();
  tvrdi('T5 přepsaná částka 260 = dýško 18 Kč', await p.getByText(/Dýško 18\s?Kč/).first().isVisible());
  await p.getByRole('group', { name: 'Přijato od hosta' }).or(p.getByRole('region', { name: 'Přijato od hosta' })).getByRole('button', { name: cena(500) }).click();
  tvrdi('T5 vrátit hostovi 240 Kč', /vrátit hostovi[\s\S]{0,40}240\s?Kč/i.test(await p.locator('[data-terminal]').innerText()));
  await mereni(p, 'platba');
  await p.screenshot({ path: SNIMKY + 'terminal-platba-1180x820.png' });
  await p.getByRole('radio', { name: /QR Platba/ }).click();
  await p.locator('svg[role="img"][aria-label="QR Platba"]').waitFor({ timeout: 8000 });
  tvrdi('T5 QR na přepsanou částku 260 Kč', /260\s?Kč/.test(await p.getByRole('region', { name: 'QR Platba' }).innerText()));
  await p.screenshot({ path: SNIMKY + 'terminal-qr-1180x820.png' });
  await p.getByRole('radio', { name: /Hotově/ }).click();
  await klav.getByRole('button', { name: 'Vymazat' }).click();
  for (const c of '260') await klav.getByRole('button', { name: c, exact: true }).click();
  await p.getByRole('region', { name: 'Přijato od hosta' }).getByRole('button', { name: cena(500) }).click();
  await p.getByRole('button', { name: /Dokončit platbu/ }).click();
  await p.getByRole('heading', { name: 'Zaplaceno', exact: true }).waitFor();
  const text = await p.locator('body').innerText();
  tvrdi('T5 účtenka: číslo, dýško 18 Kč, vrátit 240 Kč', /Účtenka č\. \d+/.test(text) && /Dýško 18\s?Kč/.test(text) && /Vrátit hostovi[\s\S]*240\s?Kč/.test(text), text.slice(0, 400));
  tvrdi('T5 účtenka: QR s odkazem pro hosta', await p.locator('svg[role="img"][aria-label="Odkaz na účtenku"]').isVisible());
  await mereni(p, 'účtenka');
  await p.screenshot({ path: SNIMKY + 'terminal-uctenka-1180x820.png' });
  await p.getByRole('button', { name: 'Zpět na plán' }).click();
  // Hláška z účtu může doznít až na plánu: nesmí ležet přes spodní navigaci (ukazatel nad ní by jí zastavil odpočet).
  const presNavigaci = await p.evaluate(() => {
    const nav = document.querySelector('[data-terminal] nav')?.getBoundingClientRect();
    const dole = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lista-vyska').replace('calc(', '')) || 0;
    return nav ? Math.round(innerHeight - dole - nav.top) : 999;
  });
  tvrdi('T5 plán: hlášky mají místo nad spodní navigací', presNavigaci <= 0, `přesah ${presNavigaci} px`);
  tvrdi('T5 Pódium 2 je zase volný', await p.getByRole('button', { name: /^Pódium 2 · Volný/ }).isVisible());

  // T8 ostatní obrazovky
  for (const [nazev, znak] of [['Historie', 'Historie dne'], ['Report', /X report/], ['Účty', 'Otevřené účty']]) {
    await lista.getByRole('button', { name: new RegExp(`^${nazev}`) }).click();
    await p.getByText(znak).first().waitFor();
    await mereni(p, nazev);
  }
  await lista.getByRole('button', { name: /^Stanice/ }).click();
  await p.getByRole('heading', { name: 'Stanice' }).waitFor();
  await mereni(p, 'stanice');
  await p.getByRole('button', { name: 'Plán', exact: true }).click();
  await p.getByRole('button', { name: 'Upravit stoly' }).click();
  await p.getByRole('heading', { name: 'Upravit stoly' }).waitFor();
  tvrdi('T8 editor stolů: přidat stůl a seřadit automaticky', await p.getByRole('button', { name: 'Přidat stůl' }).isVisible() && await p.getByRole('button', { name: 'Seřadit automaticky' }).isVisible());
  await mereni(p, 'editor stolů');
  await p.screenshot({ path: SNIMKY + 'terminal-editor-1180x820.png' });
  await p.getByRole('button', { name: 'Zpět' }).click();

  // T7 offline
  await lista.getByRole('button', { name: 'Nový účet' }).click();
  await p.getByRole('button', { name: /^Zaplatit/ }).waitFor();
  await p.evaluate(() => {
    const puvodni = window.fetch.bind(window);
    window.__offline = true;
    window.fetch = (u, ...a) => (window.__offline && /\/api\/terminal\//.test(String(u?.url ?? u)) ? Promise.reject(new TypeError('Failed to fetch')) : puvodni(u, ...a));
  });
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  await p.getByText('Bez internetu').first().waitFor({ timeout: 8000 });
  const ofl = await p.locator('body').innerText();
  tvrdi('T7 offline: pruh „Bez internetu" a počet čekajících', /Bez internetu/.test(ofl) && /Čeká na odeslání: \d+/.test(ofl));
  tvrdi('T7 offline: položka je na účtu hned (2× Karkade = 138 Kč)', await p.getByRole('region', { name: 'Akce účtu' }).getByText(cena(138)).filter({ visible: true }).isVisible());
  await p.getByRole('button', { name: /^Zaplatit/ }).click();
  await p.getByRole('button', { name: /Dokončit platbu/ }).click();
  await p.getByRole('heading', { name: /čeká na odeslání/i }).waitFor({ timeout: 8000 });
  tvrdi('T7 offline platba: „čeká na odeslání", číslo účtenky ještě není', !/Účtenka č\. \d+/.test(await p.locator('body').innerText()));
  await p.evaluate(() => { window.__offline = false; window.dispatchEvent(new Event('online')); });
  await p.getByRole('heading', { name: 'Zaplaceno', exact: true }).waitFor({ timeout: 10000 });
  const hotovo = await p.locator('body').innerText();
  tvrdi('T7 po připojení se fronta odešle, číslo účtenky dorazí a pruh zmizí', /Účtenka č\. \d+/.test(hotovo) && !/Bez internetu/.test(hotovo));

  tvrdi('T-konzole: bez chyb', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

// ---------------------------------------------------------------------------------------------------------------
// Na výšku 820 × 1180
// ---------------------------------------------------------------------------------------------------------------
{
  const { ctx, p, chyby } = await otevri({ width: 820, height: 1180 });
  tvrdi('T9 na výšku: bez vodorovného posuvníku (plán)', await bezPosuvniku(p));
  await mereni(p, 'plán na výšku');
  await p.screenshot({ path: SNIMKY + 'terminal-plan-820x1180.png' });
  await stul(p, 'Stůl 2').click();
  await p.getByRole('button', { name: /^Zaplatit/ }).waitFor();
  const panel = p.locator('aside[aria-label="Účet"]');
  tvrdi('T9 na výšku: účet stolu 2 má dva chody', await panel.getByRole('region', { name: '1. chod' }).isVisible() && await panel.getByRole('region', { name: '2. chod' }).isVisible());
  tvrdi('T9 na výšku: bez vodorovného posuvníku (účet)', await bezPosuvniku(p));
  await mereni(p, 'účet na výšku');
  await p.screenshot({ path: SNIMKY + 'terminal-ucet-820x1180.png' });
  await p.getByRole('button', { name: /^Zaplatit/ }).click();
  await p.getByRole('button', { name: /Dokončit platbu/ }).waitFor();
  tvrdi('T9 na výšku: platba bez posuvníku', await bezPosuvniku(p));
  await mereni(p, 'platba na výšku');
  await p.screenshot({ path: SNIMKY + 'terminal-platba-820x1180.png' });
  tvrdi('T-konzole (na výšku): bez chyb', chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

await konec();
