// Ukázka: EET 2.0 — stejný tvar odpovědí jako app/api/eet/*. Nic se neodesílá, certifikát je vymyšlený
// (playground, EIČ ukázkového podniku). Nahrání certifikátu v ukázce jen přepne stav na „nahráno“.

import { ok, chyba, type Obsluha } from '../typy';
import { eetRozhodnuti } from '@/lib/terminalPravidla';

const DNU = 24 * 3_600_000;
let nahran = false;

const certifikat = () => (nahran ? {
  eic: 'CZ00000019', platiDo: new Date(Date.now() + 300 * DNU).toISOString(), dnuZbyva: 300, prosly: false, brzyVyprsi: false,
  prostredi: 'playground', nahrano: new Date().toISOString(),
} : null);

export const demoCertifikatNahran = () => nahran;

/** Nastavení EET z ukázky Terminálu (zapíše terminal.ts; tady zůstává jen čtečka, ať se moduly neimportují do kruhu). */
let cteNastaveni: () => { zapnuto: boolean; provozovna: string | null; pokladna: string | null } = () => ({ zapnuto: false, provozovna: null, pokladna: null });
export const zaregistrujNastaveniEet = (f: typeof cteNastaveni) => { cteNastaveni = f; };

/** Stejné rozhodnutí jako server (lib/terminalPravidla.eetRozhodnuti): zapnuté + certifikát + ID provozovny + ID pokladny. */
export const demoEetRozhodnuti = () => { const n = cteNastaveni(); return eetRozhodnuti({ zapnuto: n.zapnuto, certifikat: nahran, provozovna: n.provozovna, pokladna: n.pokladna }); };

const alarm = { uroven: 'ok', hodin: null, zbyvaHodin: null };

export const eet: Obsluha = (p) => {
  if (!p.cesta.startsWith('/api/eet/')) return undefined;
  const m = p.metoda;
  if (p.cesta === '/api/eet/stav' && m === 'GET') {
    const n = cteNastaveni();
    return ok({ zapnuto: n.zapnuto, provozovna: n.provozovna, pokladna: n.pokladna, ...demoEetRozhodnuti(), certifikat: certifikat(), prostredi: 'playground', cekajici: 0, chybnych: 0, nejstarsiHodin: null, alarm, posledniChyba: null });
  }
  if (p.cesta === '/api/eet/certifikat') {
    if (m === 'GET') return ok({ certifikat: certifikat(), prostredi: 'playground' });
    if (m === 'POST') { nahran = true; return ok({ certifikat: certifikat(), prostredi: 'playground' }); }
    if (m === 'DELETE') { nahran = false; return ok({ ok: true }); }
    return chyba('Metoda není povolená.', 405);
  }
  if (p.cesta === '/api/eet/overeni' && m === 'POST') {
    return ok(nahran ? { stav: 'ok', varovani: [], prostredi: 'playground' } : { stav: 'bez_certifikatu', duvod: 'Nejdřív nahraj certifikát pokladny.' });
  }
  if (p.cesta === '/api/eet/tick' && m === 'GET') return ok({ ok: true, vybrano: 0, odeslano: 0, zbyva: 0, nestihnuto: false });
  return undefined;
};
