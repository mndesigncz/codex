// Terminál × EET 2.0: napojení platby a vrácení na frontu tržeb (lib/eet2/fronta.ts).
//
// Pravidlo: EET se volá AŽ PO potvrzení platby v databázi a nikdy ji neblokuje ani nezhatí. zaevidujTrzbu tržbu nejdřív
// uloží (outbox) a teprve potom zkusí online odeslání s krátkým timeoutem (2,5 s); co se nepotvrdí, dožene fronta.
// Mapování platba → záznam (číslo, částka, čas) je čistá funkce v lib/terminalPravidla.ts (eetVstupZPlatby / eetVstupZVraceni).
import { neon } from '@neondatabase/serverless';
import { zaevidujTrzbu, stavEet } from './eet2/fronta';
import { eetVstupZPlatby, eetVstupZVraceni, stavZVysledku, eetRozhodnuti, type EetStavTrzby, type EetNastaveniKroky } from './terminalPravidla';
import type { NastaveniTerminalu } from './terminalUctyDb';

export type { EetStavTrzby };

const sql = neon(process.env.DATABASE_URL!);

/** Po zaplacení účtu (volat až po commitu platby). Nikdy nevyhazuje. */
export async function eetPoPlatbe(teamId: number, v: { uid: string; cisloUctenky: number | null; uctovano: number; zaplaceno: Date }): Promise<EetStavTrzby | null> {
  try {
    if (v.cisloUctenky == null) return null; // číslo přidělila transakce platby; bez něj není co evidovat
    return stavZVysledku(await zaevidujTrzbu(teamId, eetVstupZPlatby({ ...v, cisloUctenky: v.cisloUctenky })));
  } catch (e) {
    console.error('eet: platbu se nepodařilo předat', (e as Error)?.message);
    return null;
  }
}

/**
 * Po vrácení účtu (volat až po commitu vrácení): záporný záznam s vlastním číslem a časem vratky.
 * Vratka ruší to, co šlo ven při platbě; když platba v EET evidovaná nebyla (EET se zapnulo později), není co stornovat.
 */
export async function eetPoVraceni(teamId: number, v: { uid: string; cisloUctenky: number | null; vraceno: Date }): Promise<EetStavTrzby | null> {
  try {
    if (v.cisloUctenky == null) return null;
    const [orig] = await sql`SELECT celk_trzba, provozovna, pokladna FROM eet_records WHERE team_id = ${teamId} AND bill_ref = ${`pay:${v.uid}`}` as any[];
    if (!orig) return null;
    return stavZVysledku(await zaevidujTrzbu(teamId, {
      ...eetVstupZVraceni({ uid: v.uid, cisloUctenky: v.cisloUctenky, puvodniCastka: Number(orig.celk_trzba), vraceno: v.vraceno }),
      // Vratka patří do EET, i když se EET mezitím vypnulo nebo se smazal certifikát: jde s údaji původního záznamu a odešle se, až to půjde.
      vynutit: true, provozovna: orig.provozovna ?? undefined, pokladna: orig.pokladna ?? undefined,
    }));
  } catch (e) {
    console.error('eet: vratku se nepodařilo předat', (e as Error)?.message);
    return null;
  }
}

/** Stav evidence tržby účtu (z fronty), pro GET účtu: `null`, když tržba v EET evidovaná není. */
export async function eetStavUctu(teamId: number, uid: string, vratka = false): Promise<EetStavTrzby | null> {
  try {
    const [r] = await sql`SELECT state, pok, last_error FROM eet_records WHERE team_id = ${teamId} AND bill_ref = ${`${vratka ? 'refund' : 'pay'}:${uid}`}` as any[];
    if (!r) return null;
    if (r.state === 'sent') return { state: 'sent', pok: String(r.pok), test: /-ff$/i.test(String(r.pok)) };
    return r.state === 'error' ? { state: 'error', reason: String(r.last_error ?? 'chyba') } : { state: 'queued', reason: r.last_error ? String(r.last_error) : null };
  } catch { return null; }
}

/** Stav fronty EET pro tablet (`GET /api/terminal/state` → `eet`). `null`, když EET není zapnuté. */
export interface EetProTablet {
  /** Počet neodeslaných tržeb. */
  pending: number;
  /** Stáří nejstarší neodeslané tržby v hodinách (zákonná lhůta je 48 h). */
  oldestHours: number | null;
  /** `ok` | `upozorneni` (nad 12 h) | `poplach` (nad 40 h). */
  alarm: 'ok' | 'upozorneni' | 'poplach';
  /** Kolik hodin zbývá do 48 h u nejstarší tržby. */
  hoursLeft: number | null;
  lastError: string | null;
  /** Tržeb, které vyžadují zásah (špatný certifikát, číslo jednotky). */
  failing: number;
  /** `ok` | `missing` (nenahraný) | `expired` | `soon` (do 21 dnů vyprší). */
  certificate: 'ok' | 'missing' | 'expired' | 'soon';
  environment: 'playground' | 'production';
  /** EET běží (zapnuté + certifikát + ID provozovny + ID pokladny). Tablet značku ukazuje jen při `true`. */
  aktivni: boolean;
  /** Které kroky nastavení jsou hotové. */
  nastaveni: EetNastaveniKroky;
}

export async function eetProTablet(teamId: number, n: NastaveniTerminalu): Promise<EetProTablet | null> {
  try {
    if (!n.eetEnabled) return null;
    const s = await stavEet(teamId);
    const c = s.certifikat;
    const { aktivni, nastaveni } = eetRozhodnuti({ zapnuto: true, certifikat: !!c, provozovna: n.eetProvozovna, pokladna: n.eetPokladna });
    return {
      pending: s.cekajici, oldestHours: s.nejstarsiHodin == null ? null : Math.round(s.nejstarsiHodin * 10) / 10, alarm: s.alarm.uroven,
      hoursLeft: s.alarm.zbyvaHodin == null ? null : Math.round(s.alarm.zbyvaHodin * 10) / 10, lastError: s.posledniChyba, failing: s.chybnych,
      certificate: !c ? 'missing' : c.prosly ? 'expired' : c.brzyVyprsi ? 'soon' : 'ok', environment: s.prostredi, aktivni, nastaveni,
    };
  } catch { return null; }
}
