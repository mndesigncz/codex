// Terminál — nastavení pro vedení: kontrola účtu pro QR Platbu a náhledový QR.
import type { Testy } from './_testy.ts';
import { zkontrolujUcet, ibanSeMezerami, zkusebniSpayd, BARVY_DLAZDIC, SAZBY_DPH } from '../../lib/terminalNastaveni.ts';
import { jeIban } from '../../lib/spayd.ts';

export default function ({ eq, ok }: Testy) {
  const IBAN = 'CZ6508000000192000145399';
  eq('účet: české číslo → platný IBAN', zkontrolujUcet('19-2000145399/0800'), { stav: 'ok', iban: IBAN, zCislaUctu: true });
  eq('účet: IBAN s mezerami a malými písmeny', zkontrolujUcet('cz65 0800 0000 1920 0014 5399'), { stav: 'ok', iban: IBAN, zCislaUctu: false });
  eq('účet: prázdné pole není chyba', zkontrolujUcet('  '), { stav: 'prazdny' });
  eq('účet: nesmysl i chybný kontrolní součet', [zkontrolujUcet('12345').stav, zkontrolujUcet('CZ6608000000192000145399').stav], ['chyba', 'chyba']);
  eq('IBAN po čtveřicích', ibanSeMezerami(IBAN), 'CZ65 0800 0000 1920 0014 5399');
  eq('náhledový QR je platba 1 Kč', zkusebniSpayd(IBAN, 'Čajovna Pangea'), `SPD*1.0*ACC:${IBAN}*AM:1.00*CC:CZK*MSG:TEST QR PLATBY*RN:CAJOVNA PANGEA`);
  eq('náhledový QR bez platného IBAN je null', zkusebniSpayd('nic', null), null);
  ok('paleta dlaždic jsou tokeny kategorií', BARVY_DLAZDIC.every(b => /^cat-[1-6]$/.test(b)));
  ok('sazby DPH: 21, 12, 0', SAZBY_DPH.join() === '21,12,0' && jeIban(IBAN));
}
