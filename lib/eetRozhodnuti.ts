// EET 2.0 je volitelné: čistě (bez Node importů, běží i v ukázce v prohlížeči) rozhodnutí, jestli evidence opravdu běží.

/** Kroky nastavení EET 2.0 (každý je hotový, nebo chybí). */
export interface EetNastaveniKroky { certifikat: boolean; provozovna: boolean; pokladna: boolean }

/**
 * EET je VOLITELNÉ. Evidence běží (`aktivni`) jen když je zapnutá A je nahraný certifikát A je zadané ID provozovny
 * A ID pokladny. Do té doby se tržba nefrontuje (zpětné odesílání po 48 h by bylo špatně) a platba jede normálně.
 */
export function eetRozhodnuti(v: { zapnuto: boolean; certifikat: boolean; provozovna: string | null | undefined; pokladna: string | null | undefined }): { aktivni: boolean; nastaveni: EetNastaveniKroky } {
  const nastaveni = { certifikat: v.certifikat === true, provozovna: /^[1-9][0-9]{0,8}$/.test((v.provozovna ?? '').trim()), pokladna: (v.pokladna ?? '').trim() !== '' };
  return { aktivni: v.zapnuto === true && nastaveni.certifikat && nastaveni.provozovna && nastaveni.pokladna, nastaveni };
}
