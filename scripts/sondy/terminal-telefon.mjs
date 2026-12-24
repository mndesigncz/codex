// Terminál z vlastního telefonu (docs/TERMINAL.md, F9) proti ukázce /demo?scena=terminal&mobil=1 — bez databáze.
//
//   M1 Telefon otevře rovnou Terminál (ne Směnu) bez hlavičky a záložek tabletu, s cestou zpět do aplikace.
//   M2 Hlavní akce jsou celé na obrazovce: Nový účet, Zaplatit, Odeslat, Dokončit platbu (dřív „Zaplatit" leželo mimo displej).
//   M3 Nabídka a účet jsou dva pohledy; dlaždicím zbude aspoň 40 % výšky displeje.
//   M4 Gesto Zpět: okno → účet → nabídka → plán, teprve pak pryč ze stránky.
//   M5 Platba: klávesnice jen na vyžádání, zaplacení vybraných položek, vrácení, účtenka.
//   M6 Žádný vodorovný posuv na 320 a 390 px (česky i německy) a dotykové cíle ≥ 44 px.
//
//   SONDY_ZAKLAD=http://localhost:3000 node scripts/sondy/terminal-telefon.mjs   (SONDY_SNIMKY=složka uloží snímky)
import { mkdirSync } from 'node:fs';
import { browser, tvrdi, konec, pragaCas, BASE } from './k68-spolecne.mjs';

const SNIMKY = process.env.SONDY_SNIMKY;
if (SNIMKY) mkdirSync(SNIMKY, { recursive: true });
const b = await browser();

// Pevná denní doba: ráno, kdy Eliška podle rozvrhu ještě nezačala (tehdy telefon hlásil „Nejsi na směně“),
// a odpoledne během její směny.
async function otevri(sirka, vyska, hm = '18:00') {
  const ctx = await b.newContext({ viewport: { width: sirka, height: vyska }, deviceScaleFactor: SNIMKY ? 2 : 1, isMobile: true, hasTouch: true, locale: 'cs-CZ' });
  await ctx.clock.install({ time: pragaCas(hm) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  const chyby = [];
  p.on('pageerror', e => chyby.push(String(e).slice(0, 200)));
  p.on('console', m => { if (m.type() === 'error') chyby.push(m.text().slice(0, 200)); });
  // Stránka před Terminálem: ať je kam odejít posledním Zpět.
  await p.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  await p.goto(`${BASE}/demo?scena=terminal&mobil=1`, { waitUntil: 'networkidle' });
  await p.locator('[data-terminal] nav').waitFor({ timeout: 30000 });
  return { ctx, p, chyby };
}
const foto = async (p, jmeno) => { if (SNIMKY) { await p.waitForTimeout(400); await p.screenshot({ path: `${SNIMKY}/${jmeno}.png` }); } };
/** Celý prvek leží na displeji a nic ho nepřekrývá. */
const vidimCely = (l) => l.evaluate(el => {
  const r = el.getBoundingClientRect();
  const vrch = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && !!vrch && el.contains(vrch);
});
const mereni = async (p, kde) => {
  await p.waitForTimeout(300);
  const m = await p.evaluate(() => {
    const male = [];
    for (const el of document.querySelectorAll('[data-terminal] button, .terminal-okno button')) {
      let r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const pr = getComputedStyle(el, '::before');
      if (pr.content !== 'none' && pr.position === 'absolute') r = { width: Math.max(r.width, parseFloat(pr.width) || 0), height: Math.max(r.height, parseFloat(pr.height) || 0) };
      if (r.width < 43.5 || r.height < 43.5) male.push(`${(el.getAttribute('aria-label') || el.textContent).slice(0, 24)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    // Text přes hranu tlačítka nebo přes sousední štítek. Měří se skutečná šířka textu;
    // odznaky s počtem jsou přes roh schválně (absolutní pozice), ty se nepočítají.
    const presah = [];
    for (const el of document.querySelectorAll('[data-terminal] button')) {
      if (!el.offsetWidth) continue;
      const hrana = el.getBoundingClientRect();
      const texty = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (texty.nextNode()) {
        const otec = texty.currentNode.parentElement;
        let mimo = false;
        for (let r = otec; r && r !== el; r = r.parentElement) if (getComputedStyle(r).position === 'absolute' || getComputedStyle(r).overflowX === 'hidden') mimo = true;
        if (mimo || !texty.currentNode.textContent.trim()) continue;
        const rozsah = document.createRange();
        rozsah.selectNodeContents(texty.currentNode);
        const r = rozsah.getBoundingClientRect();
        if (!r.width) continue; // skryté na telefonu
        if (r.right > hrana.right + 1 || r.left < hrana.left - 1) presah.push(`${texty.currentNode.textContent.slice(0, 24)} +${Math.round(Math.max(r.right - hrana.right, hrana.left - r.left))}`);
      }
    }
    return { sirka: document.documentElement.scrollWidth, okno: innerWidth, male, presah };
  });
  tvrdi(`M6 ${kde}: bez vodorovného posuvu`, m.sirka <= m.okno, `${m.sirka} > ${m.okno}`);
  tvrdi(`M6 ${kde}: dotykové cíle ≥ 44 px`, m.male.length === 0, m.male.slice(0, 5).join(' | '));
  tvrdi(`M6 ${kde}: text nepřetéká z tlačítek`, m.presah.length === 0, m.presah.slice(0, 5).join(' | '));
};
const stul = (p, n) => p.getByRole('button', { name: new RegExp(`^${n} · `) });
const zaplatit = (p) => p.getByRole('region', { name: 'Akce účtu' }).getByRole('button', { name: 'Zaplatit' });

async function tok(sirka, vyska, hm) {
  const { ctx, p, chyby } = await otevri(sirka, vyska, hm);
  const v = `${sirka}×${vyska}`;
  tvrdi(`M1 ${v}: otevře se plán stolů, ne Směna`, await stul(p, 'Pódium 1').isVisible() && await p.getByRole('heading', { name: 'Směna' }).count() === 0);
  tvrdi(`M1 ${v}: bez záložek a odhlášení tabletu`, await p.getByRole('button', { name: /Odhlásit|Úkoly|Sklad/ }).count() === 0);
  // V ukázce vede zpět do ukázky zaměstnance, ne na skutečné přihlášení (nález D1); naostro na /employee/shifts.
  tvrdi(`M1 ${v}: Zpět do aplikace vede na směny (v ukázce do ukázky)`, await p.getByRole('link', { name: 'Zpět do aplikace' }).getAttribute('href') === '/demo?scena=rozvrh&role=zamestnanec');
  tvrdi(`M2 ${v}: Nový účet je celý vidět`, await vidimCely(p.getByRole('button', { name: 'Nový účet' })));
  await foto(p, `plan-${sirka}`);
  await mereni(p, `${v} plán`);
  const lista = p.getByRole('navigation', { name: 'Terminál' });
  for (const z of ['Účty', 'Historie', 'Report']) {
    await lista.getByRole('button', { name: new RegExp(`^${z}`) }).click();
    await foto(p, `${z}-${sirka}`);
    await mereni(p, `${v} ${z}`);
  }
  await p.goBack();
  tvrdi(`M4 ${v}: Zpět z Reportu vrátí plán`, await stul(p, 'Pódium 1').isVisible().catch(() => false) || (await stul(p, 'Pódium 1').waitFor().then(() => true, () => false)));

  // Účet: nabídka, položky, odeslání.
  await stul(p, 'Pódium 2').click();
  await p.getByRole('button', { name: 'Karkade', exact: true }).click();
  await p.locator('nav[aria-label="Kategorie"] button', { hasText: 'Nealko' }).click();
  await p.getByRole('button', { name: 'Kombucha', exact: true }).click();
  await p.waitForTimeout(300);
  const odeslat = p.getByRole('region', { name: 'Akce účtu' }).getByRole('button', { name: /Odeslat/ });
  tvrdi(`M2 ${v}: Zaplatit i Odeslat jsou celé vidět`, await vidimCely(zaplatit(p)) && await vidimCely(odeslat));
  const podil = await p.evaluate(() => { const el = [...document.querySelectorAll('[data-terminal] section[aria-label]')].find(s => s.offsetHeight)?.parentElement; return el ? el.clientHeight / innerHeight : 0; });
  tvrdi(`M3 ${v}: dlaždice mají ≥ 40 % výšky`, podil >= 0.4, podil.toFixed(2));
  await foto(p, `nabidka-${sirka}`);
  await mereni(p, `${v} nabídka`);
  await p.getByRole('button', { name: 'Zobrazit účet' }).click();
  const panel = p.locator('aside[aria-label="Účet"]');
  tvrdi(`M3 ${v}: účet ukáže obě položky a akce se štítky`, await panel.getByRole('button', { name: /^(Karkade|Kombucha) · / }).count() === 2 && await vidimCely(panel.getByRole('button', { name: 'Rozdělit' })));
  await foto(p, `ucet-${sirka}`);
  await mereni(p, `${v} účet`);

  // Zpět po krocích.
  await panel.getByRole('button', { name: /^Kombucha/ }).click();
  await p.getByRole('dialog').waitFor();
  await foto(p, `radek-${sirka}`);
  await mereni(p, `${v} okno položky`);
  const krok = async (popis, podminka) => { await p.goBack(); await p.waitForTimeout(450); tvrdi(`M4 ${v}: ${popis}`, await podminka(), p.url()); };
  await krok('Zpět zavře okno, účet zůstane', async () => await p.getByRole('dialog').count() === 0 && await panel.isVisible());
  await krok('Zpět z účtu vrátí nabídku', async () => !(await panel.isVisible()) && await zaplatit(p).isVisible());
  await krok('Zpět z nabídky vrátí plán', async () => await stul(p, 'Pódium 1').isVisible());

  // Platba vybraných položek, vrácení, účtenka.
  await stul(p, 'Stůl 1').click();
  await zaplatit(p).click();
  const dokoncit = p.getByRole('button', { name: 'Dokončit platbu' });
  tvrdi(`M5 ${v}: Dokončit platbu je vidět, klávesnice schovaná`, await vidimCely(dokoncit) && await p.getByRole('group', { name: 'Klávesnice' }).count() === 0);
  await foto(p, `platba-${sirka}`);
  await mereni(p, `${v} platba`);
  await p.getByRole('button', { name: 'Částka, kterou host platí' }).click();
  await p.getByRole('group', { name: 'Klávesnice' }).getByRole('button', { name: 'Vymazat' }).click();
  for (const c of '1400') await p.getByRole('group', { name: 'Klávesnice' }).getByRole('button', { name: c, exact: true }).click();
  tvrdi(`M5 ${v}: přepsaná částka 1 400 = dýško 8 Kč`, await p.getByText(/Dýško 8\s?Kč/).first().waitFor({ state: 'attached' }).then(() => true, () => false));
  await foto(p, `klavesnice-${sirka}`);
  await p.getByRole('button', { name: 'Hotovo' }).click();
  await p.getByRole('button', { name: 'Bez dýška' }).click();
  await p.getByRole('checkbox').nth(0).click();
  await p.getByRole('checkbox').nth(1).click();
  await p.getByRole('button', { name: /Zaplatit vybrané/ }).click();
  await dokoncit.waitFor();
  tvrdi(`M5 ${v}: vybrané položky jsou na vlastním účtu za 818 Kč`, /818\s?Kč/.test(await p.getByRole('region', { name: 'Dokončení platby' }).innerText()));
  await p.getByRole('button', { name: /^1\s000\s?Kč$/ }).click();
  tvrdi(`M5 ${v}: vrátit 182 Kč`, await p.getByText(/^182\s?Kč$/).isVisible());
  await p.getByRole('radio', { name: /QR/ }).click();
  const qr = p.locator('svg[role="img"][aria-label="QR Platba"]');
  await qr.waitFor();
  await p.waitForTimeout(700);
  tvrdi(`M5 ${v}: QR je na displeji celý`, await vidimCely(qr));
  await foto(p, `qr-${sirka}`);
  await p.getByRole('radio', { name: /Hotově/ }).click();
  await dokoncit.click();
  await p.getByRole('heading', { name: 'Zaplaceno' }).waitFor();
  await foto(p, `uctenka-${sirka}`);
  await mereni(p, `${v} účtenka`);
  await krok('Zpět z účtenky vrátí plán, ne zaplacený účet', async () => await stul(p, 'Pódium 1').isVisible());
  await p.goBack();
  tvrdi(`M4 ${v}: Zpět z plánu odejde z Terminálu`, await p.waitForURL(u => u.pathname === '/login', { timeout: 5000 }).then(() => true, () => false), p.url());
  tvrdi(`${v}: bez chyb v konzoli`, chyby.length === 0, chyby.slice(0, 3).join(' | '));
  await ctx.close();
}

/** Němčina má nejdelší štítky: lišty na 320 px. */
async function nemcina() {
  const ctx = await b.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, locale: 'de-DE' });
  await ctx.addCookies([{ name: 'managero-lang', value: 'de', url: BASE }]);
  const p = await ctx.newPage();
  await p.goto(`${BASE}/demo?scena=terminal&mobil=1`, { waitUntil: 'networkidle' });
  await p.locator('[data-terminal] nav').waitFor({ timeout: 30000 });
  await foto(p, 'plan-320-de');
  await mereni(p, '320 de plán');
  await stul(p, 'Pódium 1').click();
  await foto(p, 'nabidka-320-de');
  await mereni(p, '320 de nabídka');
  // Tmavý režim: text na limetce zůstává tmavý (globals.css přebarvuje text-[#16181A] na světlý, proto on-accent).
  const svetly = async () => p.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    return [...document.querySelectorAll('[data-terminal] *')].filter(e => e.offsetWidth && e.textContent.trim() && getComputedStyle(e).backgroundColor === 'rgb(200, 245, 66)' && getComputedStyle(e).color !== 'rgb(22, 24, 26)').map(e => e.textContent.trim().slice(0, 24));
  });
  let spatne = await svetly();
  tvrdi('M6 tmavý režim, nabídka: text na limetce je tmavý', spatne.length === 0, spatne.join(' | '));
  await p.getByRole('button', { name: 'Bezahlen' }).click();
  await p.getByRole('checkbox').first().click();
  await p.waitForTimeout(300);
  spatne = await svetly();
  tvrdi('M6 tmavý režim, platba: text na limetce je tmavý', spatne.length === 0, spatne.join(' | '));
  await ctx.close();
}

await Promise.all([tok(390, 844, '10:50'), tok(320, 568, '18:00'), nemcina()]);
await konec();
