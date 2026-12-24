// Název přednastavené role v jazyce rozhraní (nález N59).
//
// Přednastavené role žijí v kódu (lib/opravneniKatalog.ts) s českým názvem a server ho posílá
// tak, jak je. Štítek role v Týmu byl proto v polštině a angličtině česky („Kuchař“,
// „Barista / Obsluha“), zatímco „Vlastník“ vedle něj přeložený byl. Vlastní role podniku
// (role_id) se nepřekládá: její název napsal člověk.

type Preklad = (klic: string) => string;

/** Přeloží název role, když jde o přednastavenou (má `klic` a nemá `id`); jinak ho vrátí beze změny. */
export function nazevRoleVJazyce(t: Preklad, nazev: string, role: { klic?: string | null; id?: number | null }): string {
  if (!role.klic || role.id != null) return nazev;
  switch (nazev) {
    case 'Majitel / Vedení': return t('Majitel / Vedení');
    case 'Provozní / Manažer směny': return t('Provozní / Manažer směny');
    case 'Barista / Obsluha': return t('Barista / Obsluha');
    case 'Kuchař': return t('Kuchař');
    case 'Skladník': return t('Skladník');
    case 'Účetní': return t('Účetní');
    // „Kiosk (tablet)“ zůstává: je to název zařízení a v ostatních jazycích zní stejně.
    default: return nazev;
  }
}
