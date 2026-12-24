// Je vidět, kde zrovna jsem?
//
// Kolo 7 zařídilo, že se klávesnicí dá všude dojít. Jestli je poznat, na
// čem fokus stojí, nikdo neměřil — a bez toho je průchod klávesnicí chůze
// poslepu.
//
// Pozor na past, do které spadla první verze téhle sondy: aplikace kreslí
// prstenec přes `:focus-visible`, což je správně (u myši se neukazuje).
// Programové `el.focus()` ale `:focus-visible` nespustí, takže se první
// verzi jevilo 30 z 92 prvků jako „bez označení" — falešně. Proto se tu
// mačká skutečný Tab.
import { chromium } from 'playwright-core';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
const BASE = process.env.SONDY_ZAKLAD ?? process.env.SONDY_BASE ?? 'http://localhost:3000';
const DIR = new URL('./fixtury/', import.meta.url).pathname;
const VSE = [
  ...JSON.parse(readFileSync(new URL('./screens.json', import.meta.url).pathname, 'utf8')),
  ...JSON.parse(readFileSync(new URL('./screens-client.json', import.meta.url).pathname, 'utf8')),
];
const SCREENS = [...new Map(VSE.map(r => [r[2], r])).values()];
const have = new Set(readdirSync(DIR).map(f => f.replace(/\.json$/, '')));
const keyFor = (u2) => { const u = new URL(u2); const p = u.pathname.replace(/^\/api\//, '');
  const wq = (p + (u.search || '')).replace(/[?/=&]/g, '_'); if (have.has(wq)) return wq;
  const bare = p.replace(/[/]/g, '_'); return have.has(bare) ? bare : null; };
const tok = (r) => execSync(`NEXTAUTH_SECRET=${process.env.NEXTAUTH_SECRET ?? "design-round-secret-0123456789ab"} node ${new URL('./cookie-role.mjs', import.meta.url).pathname} ${r}`, { encoding: 'utf8' }).trim();

// Co se počítá za viditelné označení: obrys nebo prstenec ve stínu.
const ZNAK = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  // Fokus uvnitř vloženého rámu (ukázka na prodejní stránce): označení kreslí prvek v rámu, ne <iframe>.
  if (el.tagName === 'IFRAME') return null;
  const znak = cs => (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0
    && !/rgba\\(0,\\s*0,\\s*0,\\s*0\\)|transparent/.test(cs.outlineColor))
    || (cs.boxShadow !== 'none' && /0px 0px 0px [1-9]/.test(cs.boxShadow));
  const cs = getComputedStyle(el);
  const obrys = znak(cs);
  // Řádek seznamu kreslí prstenec přes celý řádek na ::after (Procedures, Guides) — i to je vidět.
  const prstenec = znak(getComputedStyle(el, '::after')) || znak(getComputedStyle(el, '::before'));
  const kde = (el.className || '').toString().replace(/\\s+/g, ' ').slice(0, 46) || el.tagName.toLowerCase();
  // Pole vsazené do pilulky (rychlé přidání úkolu): samo obrys nemá, prstenec kreslí jeho těsný obal přes
  // :focus-within. Uznává se jen obal POLE — nejvýš dva kroky nahoru, sám bez fokusu neoznačený, nejvýš
  // o 24 px vyšší než pole a jen u psacích polí. Prstenec kolem celé karty nebo stránky se nepočítá.
  let obal = false;
  if (!obrys && !prstenec && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
    const vyska = el.getBoundingClientRect().height;
    for (let r = el.parentElement, i = 0; r && i < 2 && !obal; r = r.parentElement, i++) {
      if (r.getBoundingClientRect().height > vyska + 24) break;
      obal = r.matches(':focus-within') && znak(getComputedStyle(r));
    }
  }
  return { ok: obrys || prstenec || obal, kde, tag: el.tagName.toLowerCase(),
           jmeno: (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g,' ').slice(0, 24) };
})()`;

const b = await chromium.launch({ executablePath: process.env.SONDY_CHROMIUM || undefined });
let celkem = 0, bez = 0;
const vzorky = new Map();
for (const [name, role, path] of SCREENS) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, locale: 'cs-CZ' });
  if (role) await ctx.addCookies([{ name: 'next-auth.session-token', value: tok(role), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await ctx.route('**/api/**', async route => {
    const u = route.request().url();
    if (u.includes('/api/auth/')) return route.continue();
    const k = keyFor(u);
    if (k && existsSync(DIR + k + '.json')) return route.fulfill({ status: 200, contentType: 'application/json', body: readFileSync(DIR + k + '.json', 'utf8') });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  const p = await ctx.newPage();
  await p.goto(BASE + path, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
  // Prstenec fokusu se od redesignu v3 rozsvěcí přechodem (Button `transition duration-200`): hned po
  // Tabu je stín ještě na nule a sonda ho (s exit 0) hlásila jako chybějící u 78 prvků. Měří se konečný
  // stav, proto přechody a animace vypnout — stejně jako k68-design čeká na dojetí animací (kolo 93).
  await p.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' }).catch(() => {});
  await p.waitForTimeout(900);
  let naObrazovce = 0, bezTady = 0;
  const videno = new Set();
  for (let i = 0; i < 35; i++) {
    await p.keyboard.press('Tab');
    const r = await p.evaluate(ZNAK).catch(() => null);
    if (!r) continue;
    const klic = r.tag + '|' + r.kde + '|' + r.jmeno;
    if (videno.has(klic)) continue;
    videno.add(klic);
    naObrazovce++;
    if (!r.ok) { bezTady++; const v = `${r.tag} ${r.kde}`; vzorky.set(v, (vzorky.get(v) ?? 0) + 1); }
  }
  celkem += naObrazovce; bez += bezTady;
  if (bezTady) console.log(`  ✗ ${name}: ${bezTady} z ${naObrazovce} bez viditelného fokusu`);
  await ctx.close();
}
console.log(`\nProšlo Tabem ${celkem} prvků. Bez viditelného označení: ${bez}.`);
for (const [v, n] of [...vzorky.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 10)) console.log(`  ${String(n).padStart(4)}×  ${v}`);
await b.close();
process.exit(bez ? 1 : 0);
