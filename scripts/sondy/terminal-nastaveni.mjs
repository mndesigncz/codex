// Terminál — správa pro vedení v ukázce (/demo): Nastavení → Pokladna a editor menu.
//
// Proti mock serveru v prohlížeči (lib/demo), takže bez fixtur a bez databáze. Tvrdí:
//  T1 Položka Pokladna v navigaci (Kasa & sklad) otevře Nastavení → Pokladna se zdrojem tržeb.
//  T2 Přepnutí zdroje se potvrzuje oknem s důsledky: Zrušit nic nezmění, potvrzení přepne;
//     bez Terminálu je vidět návod „Jak začít“, s ním karty QR Platby, DPH a EET.
//  T3 Účet „19-2000145399/0800“ ukáže platný IBAN a náhledový QR, nesmysl chybu; uložení projde.
//  T4 EET: v ukázce je vidět stav certifikátu („Zatím nenahraný“) a tlačítko Nahrát certifikát, nic nespadne.
//  T5 Editor menu: u položky přidat variantu (název + cena) a příplatek, uložit; po načtení tam jsou.
//  T6 Žádný požadavek na skutečné /api, čistá konzole, bez vodorovného přetečení na 390 px.
// Snímky: SONDY_SNIMKY (výchozí scripts/sondy/shots/), šířky 1280 a 390, deviceScaleFactor 1.
import { mkdirSync } from 'node:fs';
import { browser, tvrdi, konec, BASE, OUT } from './k68-spolecne.mjs';

const SNIMKY = process.env.SONDY_SNIMKY ?? OUT;
mkdirSync(SNIMKY, { recursive: true });

const b = await browser();

async function otevri(viewport) {
  const ctx = await b.newContext({ viewport, locale: 'cs-CZ', deviceScaleFactor: 1, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  const p = await ctx.newPage();
  const api = []; const chyby = [];
  ctx.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) api.push(`${r.method()} ${u.pathname}`); });
  p.on('pageerror', e => chyby.push(`pageerror: ${String(e).slice(0, 200)}`));
  p.on('console', m => { if (m.type() === 'error') chyby.push(m.text().slice(0, 240)); });
  await p.goto(`${BASE}/demo?scena=prehled&role=vedeni`, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => (window.__demoUdalosti ?? []).some(u => u.typ === 'demo-pripraveno'), null, { timeout: 20000 });
  await p.waitForTimeout(500);
  return { ctx, p, api, chyby };
}
const pretece = (p) => p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);

// ---------- 1280 ----------
{
  const { ctx, p, api, chyby } = await otevri({ width: 1280, height: 900 });

  // T1
  await p.getByRole('link', { name: 'Pokladna', exact: true }).or(p.getByRole('button', { name: 'Pokladna', exact: true })).first().click();
  await p.locator('[data-pokladna]').waitFor({ timeout: 10000 });
  tvrdi('T1 Pokladna v navigaci otevře Zdroj tržeb', await p.getByRole('heading', { name: 'Zdroj tržeb' }).isVisible());
  tvrdi('T1 jsou tři zdroje', (await p.getByRole('group', { name: 'Zdroj tržeb' }).locator('button').count()) === 3);
  tvrdi('T1 vysvětluje, že počítá jen jeden zdroj', await p.getByText('Tržby může počítat jen jeden zdroj').isVisible());
  await p.screenshot({ path: `${SNIMKY}/terminal-nastaveni-1280.png` });

  // T2: zrušit nic nezmění
  const zdroje = p.getByRole('group', { name: 'Zdroj tržeb' });
  await zdroje.getByRole('button', { name: /Žádná/ }).click();
  const okno = p.getByRole('dialog');
  tvrdi('T2 okno s důsledky', await okno.getByText('Co se přepnutím změní').isVisible());
  await okno.getByRole('button', { name: 'Zrušit' }).click();
  tvrdi('T2 Zrušit nezměnilo zdroj', (await zdroje.getByRole('button', { name: /Integrovaný terminál/ }).getAttribute('aria-pressed')) === 'true');
  // T2: přepnout na Žádná → návod
  await zdroje.getByRole('button', { name: /Žádná/ }).click();
  await okno.getByRole('button', { name: 'Přepnout zdroj' }).click();
  await p.getByRole('heading', { name: 'Jak začít s Terminálem' }).waitFor({ timeout: 5000 });
  tvrdi('T2 bez Terminálu je vidět návod se čtyřmi kroky', (await p.locator('#pok-start-t').locator('xpath=..').locator('ol > li').count()) === 4);
  tvrdi('T2 bez Terminálu nejsou karty QR Platby', (await p.getByRole('heading', { name: 'QR Platba' }).count()) === 0);
  await p.screenshot({ path: `${SNIMKY}/terminal-nastaveni-zadna-1280.png` });
  // zpět na Terminál
  await zdroje.getByRole('button', { name: /Integrovaný terminál/ }).click();
  await okno.getByRole('button', { name: 'Přepnout zdroj' }).click();
  await p.getByRole('heading', { name: 'QR Platba' }).waitFor({ timeout: 5000 });
  tvrdi('T2 s Terminálem jsou karty QR, DPH a EET', await p.getByRole('heading', { name: 'Pokladna a účtenka' }).isVisible() && await p.getByRole('heading', { name: 'EET 2.0 (volitelné)' }).isVisible());

  // T3
  const ucet = p.locator('#pok-ucet');
  await ucet.fill('19-2000145399/0800');
  await p.locator('[data-iban]').waitFor({ timeout: 3000 });
  tvrdi('T3 číslo účtu ukáže platný IBAN', (await p.locator('[data-iban]').innerText()) === 'CZ65 0800 0000 1920 0014 5399', await p.locator('[data-iban]').innerText());
  await p.locator('[data-qr-nahled] svg').waitFor({ timeout: 5000 });
  tvrdi('T3 náhledový QR je vykreslený', (await p.locator('[data-qr-nahled] svg').count()) === 1);
  await p.screenshot({ path: `${SNIMKY}/terminal-nastaveni-ucet-1280.png` });
  await ucet.fill('12345');
  tvrdi('T3 nesmysl ukáže chybu a vypne uložení', await p.getByText('Tohle není platné číslo účtu ani IBAN').isVisible() && await p.getByRole('button', { name: 'Uložit účet' }).isDisabled());
  await ucet.fill('19-2000145399/0800');
  await p.getByRole('button', { name: 'Uložit účet' }).click();
  await p.getByText('Účet pro QR Platbu je uložený.').waitFor({ timeout: 5000 });
  tvrdi('T3 uložení projde (v poli zůstane IBAN)', (await ucet.inputValue()) === 'CZ6508000000192000145399', await ucet.inputValue());

  // T4
  tvrdi('T4 EET je výchozně vypnuté: žádný průvodce ani certifikát', (await p.locator('[data-eet-kroky]').count()) === 0 && (await p.locator('[data-eet-certifikat]').count()) === 0);
  await p.getByRole('switch', { name: 'Chci evidovat tržby (EET)' }).click();
  await p.locator('[data-eet-kroky]').waitFor({ timeout: 5000 });
  tvrdi('T4 po zapnutí kontrolní seznam: 3 povinné kroky chybí, evidence neběží', (await p.locator('[data-eet-kroky]').getByText('chybí', { exact: true }).count()) === 3 && await p.locator('[data-eet-neni-aktivni]').isVisible());
  tvrdi('T4 certifikát EET: stav „Zatím nenahraný“', await p.locator('[data-eet-certifikat]').getByText('Zatím nenahraný', { exact: true }).isVisible());

  // T5: editor menu v Managero client → Menu (stejný editor jako Menu v aplikaci)
  await p.getByRole('button', { name: /Marta Havlíková/ }).click();
  await p.getByText('Managero client').first().click();
  await p.getByRole('tab', { name: 'Menu' }).or(p.getByRole('button', { name: 'Menu', exact: true })).first().click();
  await p.locator('[data-terminal-polozky]').first().waitFor({ timeout: 10000 });
  const prvni = p.locator('[data-terminal-polozky]').first();
  await prvni.click();
  const m = p.getByRole('dialog', { name: /Terminál a varianty/ });
  await m.locator('[data-pridat-variantu]').click();
  await m.getByRole('textbox', { name: 'Název varianty 1' }).fill('Velká');
  await m.getByRole('textbox', { name: /Cena varianty 1/ }).fill('65');
  await m.locator('[data-pridat-variantu]').click();
  await m.getByRole('textbox', { name: 'Název varianty 2' }).fill('Malá');
  await m.getByRole('textbox', { name: /Cena varianty 2/ }).fill('45');
  await p.screenshot({ path: `${SNIMKY}/terminal-menu-varianty-1280.png` });
  await m.getByRole('button', { name: 'Hotovo' }).click();
  tvrdi('T5 položka ukazuje počet variant', (await p.locator('[data-terminal-polozky]').first().innerText()).includes('2'));
  await p.getByRole('button', { name: /^Uložit/ }).first().click();
  await p.getByText(/Uloženo\./).first().waitFor({ timeout: 5000 });
  await p.locator('[data-terminal-polozky]').first().click();
  const m2 = p.getByRole('dialog', { name: /Terminál a varianty/ });
  tvrdi('T5 varianty po uložení zůstaly', (await m2.getByRole('textbox', { name: 'Název varianty 1' }).inputValue()) === 'Velká' && (await m2.getByRole('textbox', { name: 'Název varianty 2' }).inputValue()) === 'Malá');
  // příplatky: nová skupina
  await m2.getByRole('button', { name: 'Spravovat skupiny příplatků' }).click();
  const s = p.getByRole('dialog', { name: /příplatků/ });
  await s.getByRole('button', { name: 'Nová skupina' }).click();
  await s.getByRole('textbox', { name: 'Název skupiny' }).fill('Sirupy');
  await s.getByRole('textbox', { name: 'Název příplatku 1' }).fill('Vanilka');
  await s.getByRole('textbox', { name: 'Cena příplatku 1' }).fill('10');
  await s.getByRole('button', { name: 'Uložit skupinu' }).click();
  await s.getByText('Sirupy').waitFor({ timeout: 5000 });
  tvrdi('T5 nová skupina příplatků je v seznamu', await s.getByText('Vanilka').isVisible());
  await s.getByRole('button', { name: 'Hotovo' }).click();
  await p.screenshot({ path: `${SNIMKY}/terminal-menu-priplatky-1280.png` });

  tvrdi('T6 žádný požadavek na skutečné API (1280)', api.length === 0, api.slice(0, 5).join(', '));
  tvrdi('T6 čistá konzole (1280)', chyby.length === 0, chyby.slice(0, 3).join(' | '));
  await ctx.close();
}

// ---------- 390 ----------
{
  const { ctx, p, api, chyby } = await otevri({ width: 390, height: 844 });
  // Na telefonu je Pokladna v listu „Více“ nebo v nabídce; do Nastavení se dá i přímo přes adresu pohledu.
  await p.evaluate(() => window.postMessage({ typ: 'demo-scena', scena: 'prehled' }, location.origin));
  const jdi = async () => {
    const naPokladne = p.getByRole('button', { name: 'Pokladna', exact: true }).or(p.getByRole('link', { name: 'Pokladna', exact: true })).first();
    if (!(await naPokladne.isVisible().catch(() => false))) {
      await p.getByRole('button', { name: /Více/ }).first().click();
    }
    await naPokladne.click();
  };
  await jdi();
  await p.locator('[data-pokladna]').waitFor({ timeout: 10000 });
  tvrdi('T6 390: Nastavení → Pokladna se otevře', await p.getByRole('heading', { name: 'Zdroj tržeb' }).isVisible());
  tvrdi('T6 390: bez vodorovného přetečení', !(await pretece(p)));
  await p.screenshot({ path: `${SNIMKY}/terminal-nastaveni-390.png` });
  await p.locator('#pok-ucet').scrollIntoViewIfNeeded();
  await p.locator('#pok-ucet').fill('19-2000145399/0800');
  await p.locator('[data-qr-nahled] svg').waitFor({ timeout: 5000 });
  tvrdi('T6 390: s náhledem QR bez přetečení', !(await pretece(p)));
  await p.locator('[data-qr-nahled]').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SNIMKY}/terminal-nastaveni-ucet-390.png` });
  tvrdi('T6 žádný požadavek na skutečné API (390)', api.length === 0, api.slice(0, 5).join(', '));
  tvrdi('T6 čistá konzole (390)', chyby.length === 0, chyby.slice(0, 3).join(' | '));
  await ctx.close();
}

await konec();
