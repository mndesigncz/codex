// Sondy v prohlížeči — spouštěč.
//
// Každá sonda (*.mjs v téhle složce) otevře aplikaci na SONDY_ZAKLAD
// (výchozí http://localhost:3000) v Chromiu, API podvrhne fixturami z ./fixtury a tvrdí, co má být na
// obrazovce vidět. Dřív žily jen v pracovní složce jedné session a při
// její ztrátě se musely skládat z historie; tady jsou v repu a v CI.
//
// Použití:
//   node scripts/sondy/spust.mjs            # sondy ze seznamu ZELENE
//   node scripts/sondy/spust.mjs k64 k60    # jen vybrané
//   node scripts/sondy/spust.mjs --vse      # všechny (i rozpracované)
//   node scripts/sondy/spust.mjs --dil=2/6  # druhý ze šesti dílů (CI je pouští na šesti strojích naráz)
//
// Předpoklad: běží `next start -p 3000` (nebo jiný port a SONDY_ZAKLAD=http://localhost:<port>)
// se stejným NEXTAUTH_SECRET, jaký má tenhle proces (sondy si podle něj razí session cookie).
//
// Jazyk: od kola 93 rozhoduje (bez cookie managero-lang) jazyk prohlížeče. Kontext Playwrightu bez
// `locale` posílá Accept-Language en-US, takže aplikace odpoví anglicky — sonda, která tvrdí české
// texty, si proto nastaví `locale: 'cs-CZ'` (nebo cookie managero-lang).
//
// Sonda spadla, když skončí nenulovým kódem, NEBO když její výpis má řádek
// začínající „✗" (i odsazený). Pojistka pro sondy, které nález jen vypíšou
// a skončí 0: dřív je spouštěč i CI měly za zelené (kolo 93).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('./', import.meta.url).pathname;

// Sondy, které na aktuálním kódu procházejí a hlídají se v CI. Kdo
// sondu rozbije, opraví kód, ne seznam; kdo přidá novou zelenou, připíše ji.
export const ZELENE = [
  'a11y',
  'att',
  'b2',
  'barva',
  'boundary',
  'bulk',
  'chat',
  'chatdom',
  'chatgeom',
  'crash',
  'csp',
  'cta',
  'dark',
  'esc2',
  'esc3',
  'focus',
  'fokus',
  'formulare',
  'guard',
  'hints',
  'host',
  'ipad',
  'k10',
  'k11',
  'k12',
  'k13',
  'k15',
  'k17',
  'k40',
  'k54',
  'k55',
  'k56',
  'k57',
  'k60',
  'k61',
  'k62',
  'k64',
  'k9',
  'kb',
  'kiosk',
  'kolize',
  'koncept',
  'landing',
  'listy',
  'menu',
  'menu-bg',
  'menu-ipad',
  'mobil',
  'modal',
  'modal2',
  'obal-most',
  'odeslani',
  'odeslani2',
  'offline',
  'one',
  'prostor',
  'role',
  'sanity',
  'skok',
  'stavy',
  'taps',
  'tokeny',
  'trial',
  'tyden',
  'zamek',
  'zasah',
  'hledani',
  'k53',
  'koncept2',
  'navody',
  'prepnuti',
  'search',
  'slib',
  'k68-plocha',
  'k68-telefon',
  'k68-klavesnice',
  'k68-opravneni',
  'k68-vychozi',
  'k68-design',
  'k68-fyzika',
  'k69-b5a',
  'k69-b5b',
  'k69-b3',
  'k69-b4',
  'k69-b1',
  'k69-b2',
  'k69-b6a',
  'k69-b6b',
  'k69-b7',
  'k69-b8',
  'w2-body',
  'k69-b9',
  'k69-mereni-1',
  'k69-mereni-2',
  'k69-mereni-3',
  'rozvrh-navrh',
  'rozvrh-generator',
  'rozvrh-filtr',
  'k70-povinne',
  'k71-role',
  'k74-demo',
  'k77-obchody',
  'k88-klient-obal',
  'k73-pruvodce',
  'k76-jazyk',
  'k75-landing',
  'k78-zamestnanec',
  'k78-sprava',
  'k78-rozvrh-sklad',
  'k78-spolecne',
  'k73-sirky',
  'terminal',
  'terminal-telefon',
  'tisk-nahled',
  'ctecka',
  'k88-ctecka',
  'nakup-seznam',
  'sirka-sklad',
  'k82-sklad-jednotky',
  'sirka-zam',
  's-kym',
  'finance-uzaverky',
  'widgety-sbalit',
  'finance-den',
  'obdobi-graf',
  'ukoly-pohledy',
  'widgety-zvetsit',
  'globalni-hledani',
  'den-detail',
  'poznamky',
  'k83-dochazka',
  'k83-rezervace',
  'k83-rozvrh',
  'k83-ukoly',
  'ukol-fotka',
  'k83-sklad',
  'k83-postupy',
  'k83-nastaveni',
  'k84-vyplaty',
  'k84-klient',
  'k84-navigace',
  'k84-dochazka',
  'k84-uzaverky',
  'k84-tym',
  'k84-finance',
  // účtenky s položkami: našeptávač, součet, zdražení, sklad jen jednou, úprava, smazání
  'uctenky-polozky',
  'k85-navic-z',
  'k85-navic-ved',
  'k86-tresty-z',
  'k86-tresty-ved',
  'k87-za-body-z',
  'k87-za-body-ved',
  'k88-souhlas',
  's2-opravy',
  's3-opravy',
  // Kolo 4 štafety: N61 odeslaná částka, N62/N69 hlášky pole, N67 uzávěrky na telefonu, N66 navigace tabletu de,
  // N68 řádek skladu, N25 filtr bez posuvu, Terminál storno hned a Vrátit zpět na serveru.
  's4-opravy',
  's5-opravy',
  // právní stránky 2026-10-21: provozovatel, obchodní podmínky, DPA, subzpracovatelé (cs + en)
  'pravni',
  // spuštění, balík C: fyzické kartičky (správa, přiřazení u kasy, Moje)
  'k90-karty',
  'k90-bezpecnost',
  'k90-host-data',
  // kolo 91 (body-R): způsob počítání bodů, denní strop, ruční přednost, přepočet zpětně
  'k91-body-rezim',
  'preteceni-vedeni',
  'preteceni-vedeni-tablet',
  'preteceni-zamestnanec',
  'preteceni-kiosk',
  'preteceni-okna',
  'preteceni-jazyky',
  'preteceni-jazyky-zamestnanec',
  // přestavba hosta 2026-10-21: ukázka /client/demo — Karta, Podniky, Odměny, Aktivita, Moje, podnik; 320–1280, cs/de/pl
  'preteceni-host',
  // redesign v4 „skladba" (spec §8): hrany, řady, výšky, šířky, dvojice karet — 24 obrazovek, 390 + 1280, světle i tmavě
  'skladba',
  // kolo 94: hodnocení směny jako celku (kritika i pochvala, rozpis bodů na osádku)
  'hodnoceni-smeny',
  // ověření kola 92: čtečka u kasy ↔ host (přibalená odměna, jedna akce, živá odezva +2 a uplatnění)
  'k92-ctecka-host',
  // kolo 93: v angličtině a němčině žádná čeština mimo data ukázky (/demo všechny role a záložky Managero client, /client/demo)
  'k93-jazyk-ui',
  // správa platformy jen na admin.managero.app (lokálně admin.localhost): přihlášení heslem + TOTP, na www /admin 404
  'sprava-host',
  // podklady pro účetní (2026-11): pohled Pro účetní, náhled, ZIP, odkaz, e-mail, nastavení; doklad u příjmu objednávky
  'ucetni-export',
  // Terminál (2026-12): správa pro vedení v ukázce — Nastavení → Pokladna (zdroj tržeb, účet, QR) a editor menu (varianty, příplatky)
  'terminal-nastaveni',
];

const MIMO = new Set(['spust', 'pruchod', 'cookie-role', 'fixtury-k53', 'fixtury-navody', 'k68-spolecne', 'k69-mereni-jadro', 'import-karticka', 'w1-razitka', 'w5-host-bannery', 'poukazy', 'urovne', 'bannery', 'bannery-sprava', 'pruchod-hloubka', 'razitka-kasa', 'vernost-pravidla', 'w6-poukazy-bannery', 'k81-clenove-zpravy', 'preteceni-jadro']);
const vsechny = readdirSync(DIR).filter(f => f.endsWith('.mjs')).map(f => f.slice(0, -4)).filter(n => !MIMO.has(n)).sort();

const args = process.argv.slice(2);
const vyber = args.filter(a => !a.startsWith('--'));
const vybrane = args.includes('--vse') ? vsechny : vyber.length ? vyber : ZELENE;

// Díly: sondy se rozdají od nejdelší vždy do dílu, který má zatím nejmíň práce. Doby (s) jsou z běhu CI
// v doby.json; jsou jen odhad pro vyvážení, sonda bez záznamu se počítá za 40 s. Žádná sonda se nevynechá.
const DOBY = JSON.parse(readFileSync(DIR + 'doby.json', 'utf8'));
const doba = (n) => DOBY[n] ?? 40;
function dil(seznam, k, z) {
  const dily = Array.from({ length: z }, () => ({ s: 0, jmena: [] }));
  for (const n of [...seznam].sort((a, b) => doba(b) - doba(a) || a.localeCompare(b))) {
    const d = dily.reduce((m, x) => (x.s < m.s ? x : m));
    d.s += doba(n); d.jmena.push(n);
  }
  return dily[k - 1].jmena;
}
const argDil = args.find(a => a.startsWith('--dil='));
const [cislo, celkem] = argDil ? argDil.slice(6).split('/').map(Number) : [1, 1];
if (!(Number.isInteger(cislo) && Number.isInteger(celkem) && cislo >= 1 && cislo <= celkem)) { console.error(`Neplatný díl: ${argDil}`); process.exit(2); }
const jmena = argDil ? dil(vybrane, cislo, celkem) : vybrane;
if (args.includes('--seznam')) { console.log(jmena.join('\n')); process.exit(0); }
const nezname = jmena.filter(n => !vsechny.includes(n));
if (nezname.length) { console.error(`Neznámé sondy: ${nezname.join(', ')}`); process.exit(2); }

// Štafeta kolo 4 (k77-obchody): odhlášení přesměruje na adresu, kterou má SERVER v NEXTAUTH_URL. Když ji
// vezme z vývojářova .env (produkční doména) nebo ji nemá vůbec (NextAuth pak míří na localhost:3000),
// sonda po odhlášení skončí na ERR_CONNECTION_REFUSED a vypadá to jako vada aplikace. Zeptat se serveru
// předem a říct to rovnou — CI má NEXTAUTH_URL nastavenou na adresu serveru, lokálně se zapomínala.
{
  const zaklad = (process.env.SONDY_ZAKLAD ?? 'http://localhost:3000').replace(/\/$/, '');
  try {
    const r = await fetch(`${zaklad}/api/auth/providers`, { signal: AbortSignal.timeout(8000) });
    const prvni = r.ok ? Object.values(await r.json())[0] : null;
    const adresa = prvni?.signinUrl ? new URL(prvni.signinUrl).origin : null;
    if (adresa && adresa !== new URL(zaklad).origin) {
      console.error(`Server na ${zaklad} má NEXTAUTH_URL = ${adresa} (z .env, nebo vůbec nenastavenou).\n`
        + `Sondy s odhlášením by přesměroval jinam. Spusť ho takhle:\n`
        + `  NEXTAUTH_URL=${zaklad} NEXTAUTH_SECRET=… npx next start -p ${new URL(zaklad).port || 80}`);
      process.exit(2);
    }
  } catch { /* server neběží nebo neodpovídá — řeknou to sondy samy */ }
}

// Chromium: v CI ho stáhne `playwright-core install`, v cloudové session je
// předinstalovaný v /opt/pw-browsers — tam se vezme natvrdo, jinak by
// playwright-core hledal revizi, která na disku není.
const env = { ...process.env };
if (!env.SONDY_CHROMIUM) {
  const kandidat = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
  if (existsSync(kandidat)) env.SONDY_CHROMIUM = kandidat;
}

// Snímky obrazovek (shots/, v .gitignore) se píšou vedle sond, ne do kořene repa.
mkdirSync(DIR + 'shots', { recursive: true });

const SOUBEZNE = Number(env.SONDY_SOUBEZNE ?? 3);
const LIMIT_MS = Number(env.SONDY_LIMIT_MS ?? 240_000);
// Sondy, které měří desítky obrazovek ve čtyřech bězích (motiv × šířka), potřebují víc času.
const LIMITY = { skladba: 900_000, 'k93-jazyk-ui': 900_000 };

function spust(jmeno) {
  return new Promise(resolve => {
    const start = Date.now();
    const p = spawn(process.execPath, [DIR + jmeno + '.mjs'], { env, cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    const limit = LIMITY[jmeno] ?? LIMIT_MS;
    const casovac = setTimeout(() => { out += `\n(čas vypršel po ${limit / 1000} s)`; p.kill('SIGKILL'); }, limit);
    p.on('close', code => {
      clearTimeout(casovac);
      const krizek = /^\s*✗/m.test(out);
      if (code === 0 && krizek) out += '\n(sonda skončila 0, ale vypsala ✗: bere se jako spadlá)';
      resolve({ jmeno, ok: code === 0 && !krizek, sekund: Math.round((Date.now() - start) / 1000), out });
    });
  });
}

const fronta = [...jmena];
const vysledky = [];
await Promise.all(Array.from({ length: Math.min(SOUBEZNE, fronta.length) }, async () => {
  while (fronta.length) {
    const r = await spust(fronta.shift());
    vysledky.push(r);
    console.log(`${r.ok ? '✓' : '✗'} ${r.jmeno} (${r.sekund} s)`);
  }
}));

const spadle = vysledky.filter(r => !r.ok).sort((a, b) => a.jmeno.localeCompare(b.jmeno));
for (const r of spadle) {
  console.log(`\n──── ${r.jmeno} ────`);
  // Neprošlé tvrzení napřed: dlouhý výpis (tabulka měření) by ho jinak
  // vytlačil z posledních řádků a v logu CI by chyběla příčina.
  const radky = r.out.split('\n');
  const spadla = radky.filter(l => /^\s*✗/.test(l));
  if (spadla.length) console.log(spadla.join('\n') + '\n…');
  console.log(radky.filter(l => !/^\s*[✓✗]/.test(l)).slice(-25).join('\n'));
}
// V GitHub Actions i jako anotace: ty jdou číst přes API (check-runs/…/annotations),
// log jobu leží na externím úložišti a ne každý ho otevře.
if (process.env.GITHUB_ACTIONS === 'true') {
  const kod = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  for (const r of spadle.slice(0, 10)) {
    const radky = r.out.split('\n');
    // ✗ řádek i odsazené řádky pod ním (nálezy přetečení, viníci) — bez nich anotace neřekne kde.
    const pricina = [];
    radky.forEach((l, i) => {
      if (!/^\s*✗/.test(l) || pricina.length >= 30) return;
      pricina.push(l);
      for (let j = i + 1; j < radky.length && /^\s+\S/.test(radky[j]) && pricina.length < 30; j++) pricina.push(radky[j]);
    });
    const text = (pricina.length ? pricina : radky.filter(Boolean).slice(-8)).join('\n').slice(0, 1800);
    console.log(`::error title=Sonda ${r.jmeno}::${kod(text || 'spadla bez výpisu')}`);
  }
}
console.log(`\nSondy: ${vysledky.length - spadle.length} z ${vysledky.length} prošlo.`);
if (args.includes('--vse')) console.log('Zelené: ' + JSON.stringify(vysledky.filter(r => r.ok).map(r => r.jmeno).sort()));
process.exit(spadle.length ? 1 : 0);
