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
  // Procenta stupně slevy; soubor byl 24. 12. 2026 rozdělaný jinde, převést při příští úpravě.
  'components/employer/Inventory.tsx': 1,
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
