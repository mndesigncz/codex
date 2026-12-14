// Ukázka: EET 2.0 — stejný tvar odpovědí jako app/api/eet/*. Nic se neodesílá, certifikát je vymyšlený
// (playground, EIČ ukázkového podniku). Nahrání certifikátu v ukázce jen přepne stav na „nahráno“.

import { ok, chyba, type Obsluha } from '../typy';

const DNU = 24 * 3_600_000;
let nahran = false;

const certifikat = () => (nahran ? {
  eic: 'CZ00000019', platiDo: new Date(Date.now() + 300 * DNU).toISOString(), dnuZbyva: 300, prosly: false, brzyVyprsi: false,
  prostredi: 'playground', nahrano: new Date().toISOString(),
} : null);

export const demoCertifikatNahran = () => nahran;

const alarm = { uroven: 'ok', hodin: null, zbyvaHodin: null };

export const eet: Obsluha = (p) => {
  if (!p.cesta.startsWith('/api/eet/')) return undefined;
  const m = p.metoda;
  if (p.cesta === '/api/eet/stav' && m === 'GET') {
    return ok({ zapnuto: true, provozovna: '303', pokladna: 'POKLADNA 1', certifikat: certifikat(), prostredi: 'playground', cekajici: 0, chybnych: 0, nejstarsiHodin: null, alarm, posledniChyba: null });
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
