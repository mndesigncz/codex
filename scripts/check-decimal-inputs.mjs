#!/usr/bin/env node
// Množství se v česku píše s desetinnou čárkou. Pole <input type="number">
// ale „0,7" nepovažuje za platnou hodnotu a pošle prázdný řetězec — číslo
// tiše zmizí a uloží se nula. U velikosti balení nebo gramáže v receptuře
// to znamená špatný odpis ze skladu a špatnou marži.
//
// Desetinná pole proto necháváme textová, jen s inputMode="decimal", a
// hodnotu parsujeme přes replace(',', '.').

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOTS = ['app', 'components'];
const BAD = /type=["']number["'][^>]*inputMode=["']decimal["']|inputMode=["']decimal["'][^>]*type=["']number["']/;

// Rozšíření 2026-12-24 (nález N2): type="number" nesmí mít ŽÁDNÉ pole, nejen
// desetinné. Čárku čte podle jazyka prohlížeče — v anglickém nebo německém
// Chromu se z „123,50" v pohybu kasy stalo 12 350 Kč (čárka se zahodila) a
// tahle kontrola to nechytila, protože pole mělo inputMode="numeric". Číselné
// pole je <PoleCisla> z components/ui (textové, čárka i tečka, české hlášky
// min/max), množství ve skladu <PoleMnozstvi>.
// Výjimky smí jen ubývat (soubor → kolik polí type="number" v něm zbývá).
const VYJIMKY = {
};
const NUMBER = /type=["']number["']/;
const KOMENTAR = /^\s*(\/\/|\/?\*|\{\/\*)/;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '.next') yield* walk(p); }
    else if (/\.tsx$/.test(name)) yield p;
  }
}

const hits = [];
const cisla = [];
const pocty = {};
for (const root of ROOTS) {
  for (const file of walk(root)) {
    const rel = relative('.', file).replaceAll('\\', '/');
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (BAD.test(line)) hits.push(`${rel}:${i + 1}  ${line.trim().slice(0, 110)}`);
      // Řádek, který o type="number" jen mluví (komentář), se nepočítá.
      const kod = line.replace(/\/\/.*$/, '').replace(/\{\/\*.*?\*\/\}/g, '');
      if (NUMBER.test(kod) && !KOMENTAR.test(line)) {
        pocty[rel] = (pocty[rel] ?? 0) + 1;
        cisla.push(`${rel}:${i + 1}  ${line.trim().slice(0, 110)}`);
      }
    });
  }
}

if (hits.length) {
  console.error('\nDesetinné pole nesmí být type="number" — česká čárka se v něm zahodí a uloží se nula.');
  console.error('Nech pole textové s inputMode="decimal" a číslo parsuj přes replace(\',\', \'.\').\n');
  for (const h of hits) console.error('  ' + h);
  console.error(`\n${hits.length} ${hits.length === 1 ? 'místo' : 'míst'} k opravě.\n`);
  process.exit(1);
}

// Rozšíření 2026-12-24 (nález N61): odměna „123,50" se uložila jako 12 350 Kč.
// Pole bylo <PoleCisla>, ale jeho onChange si hodnotu ještě „čistil" přes
// `.replace(/\D/g, '')` — z „123.50" tak slepil 12350. Totéž dělala holá pole
// <Input inputMode="numeric"> u hodinové sazby. Proto:
//  A. v obsluze pole se z hodnoty nesmí mazat nečíslice (`/\D/g`, `/[^\d]/g`,
//     `/[^0-9]/g`), kromě vyjmenovaných polí, která nejsou číslo, ale kód
//     (PIN, jednorázový kód): soubor → kolik takových řádků v něm smí být;
//  B. <PoleCisla> v onChange hodnotu nijak nepřepisuje (`.replace(`, `parseInt`
//     po čištění…): dostává už číslo zaokrouhlené na místa pole;
//  C. číselnou klávesnici (inputMode="numeric") má jen <PoleCisla> a pole kódů.
const CISTENI = /\.value\.replace\(\/(\\D|\[\^\\d\]|\[\^0-9\])\/g/;
const KODY = {
  'components/KioskSettings.tsx': 1,       // PIN zaměstnance na tabletu
  'components/client/AuthForms.tsx': 1,    // jednorázový kód z e-mailu
  'components/employer/MenuEditor.tsx': 1, // PIN menu
};
const NUMERIC = /inputMode=["']numeric["']/;
const KLAVESNICE_KODU = {
  'components/KioskSettings.tsx': 1,               // PIN
  'components/client/AuthForms.tsx': 1,            // kód z e-mailu
  'components/employer/MenuEditor.tsx': 1,         // PIN menu
  'components/admin/PrihlaseniSpravy.tsx': 1,      // kód správy
  'components/pokladna/VlastniPokladna.tsx': 1,    // IČO
  'components/settings/SekcePokladna.tsx': 1,      // číslo provozovny EET
  'components/settings/SekcePodnik.tsx': 1,        // IČO
  'components/employer/BodyVstup.tsx': 1,          // body se znaménkem (lib/bodyVstup, vlastní testy)
  'components/employer/RewardsView.tsx': 1,        // cena odměny v bodech: text, špatný zápis odmítne hláškou
};
const vady = [];
const poctyCisteni = {}, poctyNumeric = {};
for (const root of ROOTS) {
  for (const file of walk(root)) {
    const rel = relative('.', file).replaceAll('\\', '/');
    const src = readFileSync(file, 'utf8');
    const radky = src.split('\n');
    radky.forEach((line, i) => {
      if (KOMENTAR.test(line)) return;
      if (CISTENI.test(line)) {
        poctyCisteni[rel] = (poctyCisteni[rel] ?? 0) + 1;
        if (poctyCisteni[rel] > (KODY[rel] ?? 0)) vady.push(`${rel}:${i + 1}  maže z hodnoty pole nečíslice — „123,50" slepí na 12350: ${line.trim().slice(0, 90)}`);
      }
      if (NUMERIC.test(line) && !/<PoleCisla\b/.test(line)) {
        poctyNumeric[rel] = (poctyNumeric[rel] ?? 0) + 1;
        if (poctyNumeric[rel] > (KLAVESNICE_KODU[rel] ?? 0)) vady.push(`${rel}:${i + 1}  číselná klávesnice mimo <PoleCisla>: ${line.trim().slice(0, 90)}`);
      }
    });
    // B: celý prvek <PoleCisla … /> (i přes víc řádků).
    for (const m of src.matchAll(/<PoleCisla\b[\s\S]*?\/>/g)) {
      const zmena = /onChange=\{[\s\S]*$/.exec(m[0])?.[0] ?? '';
      if (/\.replace\(/.test(zmena)) {
        const radek = src.slice(0, m.index).split('\n').length;
        vady.push(`${rel}:${radek}  <PoleCisla> si v onChange přepisuje hodnotu (.replace) — dostává už hotové číslo`);
      }
    }
  }
}
if (vady.length) {
  console.error('\nČíselné pole nesmí z hodnoty mazat znaky: desetinná čárka zmizí a číslo naroste stokrát (N61).');
  console.error('Použij <PoleCisla> (rodič dostane číslo zaokrouhlené na místa pole) a hodnotu už nečisti.\n');
  for (const v of vady) console.error('  ' + v);
  console.error(`\n${vady.length} ${vady.length === 1 ? 'místo' : 'míst'} k opravě.\n`);
  process.exit(1);
}
for (const [mapa, pocty, co] of [[KODY, poctyCisteni, 'KODY'], [KLAVESNICE_KODU, poctyNumeric, 'KLAVESNICE_KODU']]) {
  const stare = Object.entries(mapa).filter(([f, n]) => (pocty[f] ?? 0) < n);
  if (stare.length) {
    console.error(`\ncheck-decimal-inputs: výjimka v ${co} už neplatí — sniž nebo smaž ji:`);
    for (const [f, n] of stare) console.error(`  ${f}: povoleno ${n}, v souboru ${pocty[f] ?? 0}`);
    process.exit(1);
  }
}

const navic = cisla.filter(h => { const f = h.split(':')[0]; return (pocty[f] ?? 0) > (VYJIMKY[f] ?? 0); });
if (navic.length) {
  console.error('\nPole type="number" čte desetinnou čárku podle jazyka prohlížeče: „123,50" je v anglickém Chromu 12 350.');
  console.error('Použij <PoleCisla> z components/ui (stejné atributy, onChange dostane e.target.value pro Number()).\n');
  for (const h of navic) console.error('  ' + h);
  console.error(`\n${navic.length} ${navic.length === 1 ? 'místo' : 'míst'} k opravě.\n`);
  process.exit(1);
}
const zbytecne = Object.entries(VYJIMKY).filter(([f, n]) => (pocty[f] ?? 0) < n);
if (zbytecne.length) {
  console.error('\ncheck-decimal-inputs: výjimka už neplatí — sniž nebo smaž ji ve VYJIMKY:');
  for (const [f, n] of zbytecne) console.error(`  ${f}: povoleno ${n}, v souboru ${pocty[f] ?? 0}`);
  process.exit(1);
}
console.log(`check-decimal-inputs: v pořádku — žádné pole type="number" mimo ${Object.keys(VYJIMKY).length} výjimku, desetinná pole snesou čárku.`);
