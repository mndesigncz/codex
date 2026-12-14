// EET 2.0: čistá logika fronty (kdy zkusit znovu, co po odpovědi zapsat, kdy bít na poplach).
// Bez databáze a bez sítě, aby šla otestovat; DB část je ve fronta.ts.
//
// Zákon: první pokus v okamžiku tržby (§16), při výpadku odeslat bez prodlení po odpadnutí
// příčiny, nejpozději do 48 hodin (§20). Povinnost po 48 h nezaniká, proto se záznam nikdy
// nevzdává: i „trvalá“ chyba se zkouší dál, jen řidčeji (po opravě certifikátu projde).

import type { VysledekOdeslani } from './klient.ts';

export const LIMIT_HODIN = 48;
/** Od kolika hodin nejstarší neodeslané tržby se zobrazí poplach (zbývá 8 h do zákonné lhůty). */
export const POPLACH_HODIN = 40;
/** Od kolika hodin se zobrazí upozornění (zatím klidnější tón). */
export const UPOZORNENI_HODIN = 12;

/** Odklady po selhání v minutách: 1. selhání → 1 min, pak 2, 5, 10, 20, dál po 30 min. */
export const ODKLADY_MIN = [1, 2, 5, 10, 20, 30];
/** Po trvalé chybě (špatný podpis, neplatná data) zkoušet znovu po 6 hodinách. */
export const ODKLAD_TRVALA_MIN = 6 * 60;
/** Bez certifikátu se čeká na jeho nahrání, zkouší se po 15 minutách. */
export const ODKLAD_BEZ_CERTIFIKATU_MIN = 15;

export const odkladMin = (pokusu: number, prechodna: boolean): number =>
  prechodna ? ODKLADY_MIN[Math.min(Math.max(pokusu, 1), ODKLADY_MIN.length) - 1] : ODKLAD_TRVALA_MIN;

export type StavZaznamu = 'pending' | 'sent' | 'error';

export interface ZmenaZaznamu {
  state: StavZaznamu;
  pok: string | null;
  tries: number;
  lastError: string | null;
  /** Čas příštího pokusu, null = hotovo. */
  nextTryAt: Date | null;
  /** Nastavit first_sent_at (jen u prvního úspěšného potvrzení). */
  potvrzeno: boolean;
}

/** Co zapsat po pokusu o odeslání. `pokusuPred` = počet pokusů před tímto. */
export function poOdeslani(pokusuPred: number, v: VysledekOdeslani, ted: Date): ZmenaZaznamu {
  const tries = pokusuPred + 1;
  if (v.ok && !v.overeno) return { state: 'sent', pok: v.pok, tries, lastError: null, nextTryAt: null, potvrzeno: true };
  if (v.ok) // ověřovací režim nic nepotvrzuje: záznam zůstane k odeslání (nemělo by nastat, produkční zprávy nejsou overeni)
    return { state: 'pending', pok: null, tries, lastError: 'ověřovací režim', nextTryAt: new Date(ted.getTime() + 60_000), potvrzeno: false };
  const min = odkladMin(tries, v.prechodna);
  return {
    state: v.prechodna ? 'pending' : 'error', pok: null, tries,
    lastError: v.duvod.slice(0, 200), nextTryAt: new Date(ted.getTime() + min * 60_000), potvrzeno: false,
  };
}

export const stariHodin = (datTrzby: Date, ted: Date): number => Math.max(0, (ted.getTime() - datTrzby.getTime()) / 3_600_000);

export type UrovenAlarmu = 'ok' | 'upozorneni' | 'poplach';

export interface StavAlarmu { uroven: UrovenAlarmu; hodin: number | null; zbyvaHodin: number | null }

/** Alarm podle stáří NEJSTARŠÍ neodeslané tržby (od okamžiku tržby, jak počítá zákon). */
export function alarmFronty(nejstarsi: Date | null, ted: Date): StavAlarmu {
  if (!nejstarsi) return { uroven: 'ok', hodin: null, zbyvaHodin: null };
  const h = stariHodin(nejstarsi, ted);
  const uroven: UrovenAlarmu = h > POPLACH_HODIN ? 'poplach' : h >= UPOZORNENI_HODIN ? 'upozorneni' : 'ok';
  return { uroven, hodin: Math.round(h * 10) / 10, zbyvaHodin: Math.round((LIMIT_HODIN - h) * 10) / 10 };
}

/** Kolik dní zbývá do konce platnosti certifikátu (záporné = prošlý). Obnova se doporučuje 2–3 týdny předem. */
export const dnuDoKonceCertifikatu = (platiDo: Date, ted: Date): number => Math.floor((platiDo.getTime() - ted.getTime()) / 86_400_000);
export const CERTIFIKAT_UPOZORNIT_DNU = 21;
