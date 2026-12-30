// Terminál — účtenka e-mailem hostovi (docs/TERMINAL.md, „Tisk a e-mail“).
//
// Čistý modul: adresa, limity a obsah e-mailu (předmět + HTML) bez odesílání a bez databáze, ať jde
// otestovat Nodem (scripts/testy/terminal-tisk.ts). Odesílá lib/email.ts (sendUctenkaEmail), routa je
// app/api/terminal/bills/[id]/email.
//
// E-mail je v jazyce podniku: věty jdou předaným `t` ze slovníku kiosku — na serveru getT(['kiosk']).
// Jméno podniku, položky i patička jdou do HTML jen přes escHtml.
//
// Co se děje s adresou hosta: přijde v těle požadavku, předá se odesílací službě a zahodí se. K účtu
// se neukládá. V auditu zůstane jen zamaskovaná („j•••@s•••.cz“), aby šlo dohledat, že se účtenka
// posílala, ale ne komu přesně.

import { escHtml, normalizujEmail, vypadaJakoEmail } from './emailAdresa.ts';
import { formatPrice } from './money.ts';
import { LOCALE_PRO_JAZYK, VYCHOZI, type Jazyk } from './i18n/config.ts';
import { casNaPapir, mnozstviNaPapir, radkyPlateb, type Preklad, type UctenkaTisk } from './terminalTisk.ts';

/** Kolikrát jde jedna účtenka poslat za den (překlep v adrese, host chce i na druhou adresu). */
export const LIMIT_NA_UCET = { max: 3, oknoSec: 24 * 3600 } as const;
/** Kolik účtenek smí podnik poslat za hodinu (rušný večer ano, rozesílka přes Terminál ne). */
export const LIMIT_NA_PODNIK = { max: 60, oknoSec: 3600 } as const;

/** Adresa hosta z formuláře: malá písmena, bez mezer, ověřený tvar; jinak null. */
export function emailHosta(raw: unknown): string | null {
  const e = normalizujEmail(raw);
  if (!e || e.length > 120 || !vypadaJakoEmail(e)) return null;
  // N90: přísněji než hrubá kontrola účtů — adresu hosta píše obsluha na tabletu a co by odesílací služba
  // odmítla (a spotřeboval se tím pokus), má odmítnout už formulář: jen písmena, číslice a . _ % + - ve schránce,
  // doména z písmen, číslic a pomlček s koncovkou aspoň dvou písmen; žádné dvě tečky za sebou, uvozovky, závorky,
  // středníky, procenta v doméně, řídicí ani neviditelné znaky (NUL by navíc shodil zápis do auditu, N85).
  if (!/^[\p{L}\p{N}_%+-]+(\.[\p{L}\p{N}_%+-]+)*@[\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?(\.[\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?)*\.(\p{L}{2,}|xn--[a-z0-9-]{2,})$/u.test(e)) return null;
  return e;
}

/**
 * Adresa do auditu a do hlášky: první znak schránky, první znak domény a koncovka („j•••@s•••.cz“). Celá adresa
 * se nikam neukládá. N85: celá doména u vlastní domény („jan@novak.cz“) říkala, komu přesně e-mail šel.
 */
export function maskujEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  const domena = email.slice(at + 1);
  const tecka = domena.lastIndexOf('.');
  return `${email[0]}•••@${domena.slice(0, 1)}•••${tecka > 0 ? domena.slice(tecka) : ''}`;
}

const OBAL = 'font-family:-apple-system,system-ui,sans-serif;max-width:520px;margin:0 auto;padding:28px;background:#F1F4EC;color:#16181A;border-radius:20px;';
const TLUMENE = 'color:#5c6353;';

/** Předmět a HTML e-mailu s účtenkou: shrnutí (položky, součet, platba) a odkaz na celou účtenku. */
export function emailUctenky(u: UctenkaTisk, v: { odkaz: string; t: Preklad; jazyk?: Jazyk }): { subject: string; html: string } {
  const { t, odkaz } = v;
  const jazyk = v.jazyk ?? VYCHOZI;
  const cena = (n: number) => escHtml(formatPrice(n, u.mena, LOCALE_PRO_JAZYK[jazyk]));
  const kdy = casNaPapir(u.zaplaceno, jazyk, u.pasmo);
  const radek = (l: string, r: string, styl = '') => `<tr><td style="padding:3px 0;${styl}">${l}</td><td style="padding:3px 0 3px 12px;text-align:right;white-space:nowrap;${styl}">${r}</td></tr>`;
  const polozky = u.polozky.map(p => {
    const ks = p.dil ? `${p.dil} ` : p.mnozstvi !== 1 ? `${mnozstviNaPapir(p.mnozstvi, jazyk)}× ` : '';
    const pod = p.priplatky.length ? `<br><span style="font-size:13px;${TLUMENE}">+ ${escHtml(p.priplatky.join(', '))}</span>` : '';
    return radek(`${escHtml(ks + p.nazev)}${pod}`, cena(p.celkem), 'border-bottom:1px solid #e3e7dc;vertical-align:top;');
  }).join('');
  const soucty = [
    u.sleva > 0 ? radek(escHtml(t('Sleva')), `−${cena(u.sleva)}`, TLUMENE) : '',
    u.zaokrouhleni !== 0 ? radek(escHtml(t('Zaokrouhlení')), cena(u.zaokrouhleni), TLUMENE) : '',
    radek(`<strong>${escHtml(t('Celkem'))}</strong>`, `<strong style="font-size:20px;">${cena(u.celkem)}</strong>`),
    ...radkyPlateb(u, t).map((x, i, vse) => radek(escHtml(vse.length === 1 ? t('Způsob platby') : x.nazev), vse.length === 1 ? escHtml(x.nazev) : cena(x.castka), TLUMENE)),
    // N87: dýško v „Celkem" není — stojí pod ním (jako na papíře) a s ním částka, kterou host opravdu zaplatil.
    u.spropitne > 0 ? radek(escHtml(t('Dýško')), cena(u.spropitne), TLUMENE) + radek(escHtml(t('Zaplaceno s dýškem')), cena(Math.round((u.celkem + u.spropitne) * 100) / 100), TLUMENE) : '',
  ].join('');
  const hlavicka = [u.cislo != null ? t('Účtenka č. {n}', { n: u.cislo }) : t('Účtenka'), [kdy.datum, kdy.cas].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  return {
    subject: u.cislo != null ? t('Účtenka č. {n} — {podnik}', { n: u.cislo, podnik: u.podnik.nazev }) : t('Účtenka — {podnik}', { podnik: u.podnik.nazev }),
    html: `
      <div style="${OBAL}">
        <p style="margin:0;font-size:12px;letter-spacing:.12em;text-transform:uppercase;${TLUMENE}">${escHtml(u.podnik.nazev)}</p>
        <p style="margin:6px 0 2px;font-size:20px;font-weight:800;">${escHtml(t('Děkujeme za návštěvu'))}</p>
        <p style="margin:0 0 14px;${TLUMENE}">${escHtml(hlavicka)}</p>
        ${u.vracena ? `<p style="margin:0 0 14px;padding:10px 14px;border:2px solid #16181A;border-radius:12px;font-weight:700;text-align:center;">${escHtml(t('Účet byl vrácen'))}</p>` : ''}
        <div style="background:#ffffff;border-radius:14px;padding:14px 16px;">
          <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:15px;">${polozky}${soucty}</table>
        </div>
        <p style="margin:18px 0 0;text-align:center;">
          <a href="${escHtml(odkaz)}" style="display:inline-block;background:#16181A;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;">${escHtml(t('Zobrazit celou účtenku'))}</a>
        </p>
        <p style="margin:14px 0 0;font-size:13px;${TLUMENE}">${escHtml(t('Na odkazu je účtenka včetně údajů podniku a rozpisu DPH; dá se vytisknout nebo uložit jako PDF.'))}</p>
        ${u.paticka ? `<p style="margin:14px 0 0;font-size:13px;white-space:pre-line;${TLUMENE}">${escHtml(u.paticka)}</p>` : ''}
        <p style="margin:16px 0 0;font-size:12px;color:#8a917f;">${escHtml(t('Tenhle e-mail ti na tvoje přání poslala obsluha podniku {podnik}. Adresu si podnik neukládá a nic dalšího ti na ni nepřijde.', { podnik: u.podnik.nazev }))} ${escHtml(t('Na tenhle e-mail neodpovídej, odpověď se k podniku nedostane.'))}</p>
      </div>`,
  };
}
