// Účtenky s položkami — hlavní tok na ukázce /demo (skutečná aplikace, stavový mock v prohlížeči).
//
//  U1 Našeptávač: bez diakritiky, klávesnicí i klepnutím; Escape zavře jen seznam, ne okno.
//  U2 Výběr položky doplní jednotku a poslední cenu; prázdná částka se doplní součtem.
//  U3 Zdražení u řádku („o 23 % dražší než …"), rozdíl součtu je upozornění, ne brána.
//  U4 „Přidat do skladu" naskladní jednou i při dvojkliku na Uložit.
//  U5 Úprava množství posune sklad jen o rozdíl; smazání s vrácením ho vrátí na začátek.
//  U6 Widget Zdražilo je ve výchozím rozložení Financí a ukazuje novou i starou cenu.
//  U7 390 px a 320 px (de, pl): formulář i detail bez vodorovného přetečení, cíle ≥ 44 px.
import { browser, tvrdi, konec, BASE, OUT, dokud } from './k68-spolecne.mjs';

const b = await browser();
const NAZEV = 'Ovesný nápoj barista';

async function finance(w, { locale = 'cs-CZ' } = {}) {
  const mobil = w < 600;
  const ctx = await b.newContext({ viewport: { width: w, height: mobil ? 844 : 950 }, locale, isMobile: mobil, hasTouch: mobil });
  const p = await ctx.newPage();
  const chyby = [];
  p.on('pageerror', e => chyby.push(String(e)));
  await p.goto(`${BASE}/demo?scena=prehled&role=vedeni`, { waitUntil: 'domcontentloaded' });
  await p.locator('[data-plocha] li[data-instance]').first().waitFor({ timeout: 20000 });
  const nazevFinanci = { 'cs-CZ': 'Finance', de: 'Finanzen', pl: 'Finanse' }[locale];
  if (mobil) {
    await p.locator('nav button').last().click();
    await p.locator('button').filter({ hasText: new RegExp(`^${nazevFinanci}$`) }).last().click();
  } else await p.locator(`button[title="${nazevFinanci}"]`).first().click();
  await p.locator('section[aria-labelledby="finance-vydaje"] li').first().waitFor({ timeout: 15000 });
  return { ctx, p, chyby };
}
const sklad = (p) => p.evaluate(async (n) => {
  const d = await (await fetch('/api/inventory')).json();
  return Number((Array.isArray(d) ? d : d.items ?? d.inventory).find(x => x.name === n)?.quantity);
}, NAZEV);
const pocetUctenek = (p) => p.evaluate(async () => (await (await fetch('/api/receipts')).json()).receipts.length);
const pretece = (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1
  || [...document.querySelectorAll('[role="dialog"]')].some(d => d.scrollWidth > d.clientWidth + 1));
const volby = (p) => p.locator('[role="listbox"] [role="option"]');
const pole = (p, l) => p.getByLabel(l, { exact: true });
const vydaje = (p) => p.locator('section[aria-labelledby="finance-vydaje"]');

for (const w of [1280, 390]) {
  const { ctx, p, chyby } = await finance(w);
  const zdrazilo = p.locator('[data-instance*="zdrazilo"]');
  tvrdi(`U6 ${w}: Zdražilo je ve výchozích Financích se starou i novou cenou`,
    await dokud(async () => /Sirup karamel/.test(await zdrazilo.innerText()) && /165/.test(await zdrazilo.innerText()) && /190/.test(await zdrazilo.innerText()), 8000));

  const pred = await sklad(p); const uctenek = await pocetUctenek(p);
  await vydaje(p).getByRole('button', { name: 'Nová účtenka' }).click();
  const okno = p.getByRole('dialog', { name: 'Nová účtenka' });
  await okno.locator('#uctenka-obchod').fill('mak');
  await volby(p).first().waitFor();
  await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter');
  tvrdi(`U1 ${w}: dodavatel se našeptá`, await okno.locator('#uctenka-obchod').inputValue() === 'Makro');

  await okno.getByRole('button', { name: 'Přidat položky' }).click();
  await pole(p, 'Název položky 1').fill('OVESNY');
  await volby(p).first().waitFor();
  tvrdi(`U1 ${w}: hledání bez diakritiky najde položku skladu`, (await volby(p).first().innerText()).includes(NAZEV));
  tvrdi(`U7 ${w}: řádek našeptávače má aspoň 44 px`, (await volby(p).first().boundingBox()).height >= 44);
  await p.keyboard.press('Escape');
  tvrdi(`U1 ${w}: Escape zavře seznam, okno zůstane`, await dokud(async () => await volby(p).count() === 0, 2000) && await okno.isVisible());
  await pole(p, 'Název položky 1').fill('ovesn');
  await volby(p).first().click();
  tvrdi(`U2 ${w}: výběr doplní jednotku a poslední cenu`, await pole(p, 'Jednotka položky 1').inputValue() === 'l' && await pole(p, 'Cena za položku 1 celkem').inputValue() === '61');
  await pole(p, 'Množství položky 1').fill('2');
  await pole(p, 'Cena za položku 1 celkem').fill('150');
  tvrdi(`U2 ${w}: prázdná částka se doplní součtem`, await dokud(async () => await okno.locator('#uctenka-castka').inputValue() === '150', 2000));
  tvrdi(`U3 ${w}: u řádku stojí zdražení`, /o 23 % dražší než/.test((await okno.locator('[data-zdrazeni]').innerText()).replace(/\s/g, ' ')));
  await okno.locator('#uctenka-castka').fill('200');
  tvrdi(`U3 ${w}: rozdíl se ukáže a neblokuje`, await dokud(async () => /chybí 50/.test((await okno.innerText()).replace(/\s/g, ' ')), 2000)
    && await okno.getByRole('button', { name: 'Uložit účtenku' }).isEnabled());
  await okno.getByRole('button', { name: 'Použít součet položek' }).click();
  await okno.getByRole('switch', { name: 'Přidat do skladu' }).click();
  tvrdi(`U7 ${w}: formulář nepřetéká`, !(await pretece(p)));
  await p.screenshot({ path: OUT + `uctenky-polozky-${w}.png` });
  // Dvojklik: dva kliky ve stejném tiku, dřív než React stihne tlačítko zamknout.
  await okno.getByRole('button', { name: 'Uložit účtenku' }).evaluate(el => { el.click(); el.click(); });
  await okno.waitFor({ state: 'detached', timeout: 8000 });
  tvrdi(`U4 ${w}: dvojklik založil jednu účtenku a naskladnil jednou`, await sklad(p) === pred + 2 && await pocetUctenek(p) === uctenek + 1, `${pred} → ${await sklad(p)}`);
  tvrdi(`U6 ${w}: Zdražilo hned zná novou cenu`, await dokud(async () => /75/.test(await zdrazilo.innerText()), 6000));

  await vydaje(p).locator('li').filter({ hasText: 'Makro' }).first().locator('button').first().click();
  const detail = p.getByRole('dialog', { name: 'Makro' });
  await detail.getByText(NAZEV).waitFor();
  tvrdi(`U5 ${w}: detail ukáže položku i zdražení`, /dražší/.test(await detail.innerText()));
  await detail.getByRole('button', { name: 'Upravit položky' }).click();
  await pole(p, 'Množství položky 1').fill('5');
  await p.getByRole('button', { name: 'Uložit', exact: true }).click();
  tvrdi(`U5 ${w}: úprava 2 → 5 přičte jen rozdíl`, await dokud(async () => await sklad(p) === pred + 5, 5000), String(await sklad(p)));
  tvrdi(`U7 ${w}: detail nepřetéká`, !(await pretece(p)));

  await p.getByRole('button', { name: 'Smazat účtenku' }).click();
  const dotaz = p.getByRole('dialog', { name: 'Smazat účtenku?' });
  const vratit = dotaz.getByRole('switch', { name: 'Odebrat zboží ze skladu' });
  if (await vratit.getAttribute('aria-checked') !== 'true') await vratit.click();
  await dotaz.getByRole('button', { name: 'Smazat', exact: true }).click();
  tvrdi(`U5 ${w}: smazání s vrácením vrátí sklad na začátek`, await dokud(async () => await sklad(p) === pred && await pocetUctenek(p) === uctenek, 5000), String(await sklad(p)));
  tvrdi(`${w}: bez chyb v konzoli`, chyby.length === 0, chyby.join(' | '));
  await ctx.close();
}

// U7) Nejužší telefon v jazycích s dlouhými slovy.
for (const [locale, nova, pridat] of [['de', /Beleg/, /Positionen|Artikel/], ['pl', /paragon/i, /pozycj/i]]) {
  const { ctx, p } = await finance(320, { locale });
  await vydaje(p).getByRole('button', { name: nova }).first().click();
  const okno = p.getByRole('dialog');
  await okno.getByRole('button', { name: pridat }).first().click();
  await okno.locator('[data-radek] input').first().fill('ovesn');
  await volby(p).first().click();
  tvrdi(`U7 320 ${locale}: formulář s položkou nepřetéká`, !(await pretece(p)));
  await p.waitForTimeout(400);
  await p.screenshot({ path: OUT + `uctenky-polozky-320-${locale}.png` });
  await ctx.close();
}
await konec();
