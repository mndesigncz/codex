// Zdroj tržeb podniku — čisté rozhodnutí (bez databáze), ať jde otestovat.
//
// Jeden podnik má vždy právě jeden zdroj tržeb a tržby se nikdy nepočítají
// dvakrát: buď je píše vlastní Terminál (pos_bills s order_provider
// 'managero'), nebo je stahuje pokladna partnera (dnes Storyous), nebo nic.
//
// teams.pos_mode: 'terminal' | 'partner' | 'none' | 'auto'
//   auto = dnešní chování: partner, když podnik má připojenou pokladnu
//          (řádek v pos_connections), jinak none.

export type ZdrojTrzeb = 'terminal' | 'partner' | 'none';
export type PosMode = 'terminal' | 'partner' | 'none' | 'auto';

export const POS_MODY: readonly PosMode[] = ['terminal', 'partner', 'none', 'auto'];

/** Nečistá hodnota z databáze nebo z těla požadavku → známý režim ('auto' u neznámého). */
export function normalizujPosMode(v: unknown): PosMode {
  return POS_MODY.includes(v as PosMode) ? (v as PosMode) : 'auto';
}

/** Rozhodne zdroj tržeb z režimu podniku a z toho, zda má připojenou pokladnu partnera. */
export function rozhodniZdroj(posMode: unknown, maPripojeniPartnera: boolean): ZdrojTrzeb {
  const m = normalizujPosMode(posMode);
  if (m === 'terminal') return 'terminal';
  if (m === 'partner') return 'partner';
  if (m === 'none') return 'none';
  return maPripojeniPartnera ? 'partner' : 'none';
}
