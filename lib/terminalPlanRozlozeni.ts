// Terminál, plán: pořadí dlaždic stolů. Čistá funkce, bez Reactu.
// Ruční pořadí (`tileOrder`, nastavené v „Upravit stoly“) má přednost; bez něj platí přirozené: nejdřív „Pódium …“,
// pak stoly, jejichž jméno je jen číslo (vzestupně podle hodnoty), pak zbytek přirozeně („Lounge 2“ před „Lounge 10“).

export interface RaditelnyStul { id: number; name: string; tileOrder?: number | null }

/** Malá písmena bez diakritiky a okrajových mezer. */
const zaklad = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const skupina = (name: string): 0 | 1 | 2 => {
  const z = zaklad(name);
  if (/^podium(\s|$|\d)/.test(z)) return 0;
  if (/^\d+$/.test(z)) return 1;
  return 2;
};

/** Přirozené porovnání jmen (čísla uvnitř se porovnají číselně). */
const prirozene = (a: string, b: string) => zaklad(a).localeCompare(zaklad(b), 'cs', { numeric: true, sensitivity: 'base' });

/** Výchozí (přirozené) pořadí: Pódium, čísla, ostatní. */
export function seradPrirozene<T extends RaditelnyStul>(stoly: readonly T[]): T[] {
  return [...stoly].sort((a, b) => {
    const ga = skupina(a.name), gb = skupina(b.name);
    if (ga !== gb) return ga - gb;
    if (ga === 1) return Number(zaklad(a.name)) - Number(zaklad(b.name)) || a.id - b.id;
    return prirozene(a.name, b.name) || a.id - b.id;
  });
}

/** Je nastavené ruční pořadí aspoň u jednoho stolu? */
export const maRucniPoradi = (stoly: readonly RaditelnyStul[]): boolean => stoly.some(s => s.tileOrder != null);

/** Pořadí dlaždic: ruční (stoly bez čísla na konec, přirozeně), jinak přirozené. */
export function poradiDlazdic<T extends RaditelnyStul>(stoly: readonly T[]): T[] {
  const prirozeno = seradPrirozene(stoly);
  if (!maRucniPoradi(stoly)) return prirozeno;
  const idx = new Map(prirozeno.map((s, i) => [s.id, i]));
  return [...stoly].sort((a, b) => {
    const oa = a.tileOrder, ob = b.tileOrder;
    if (oa != null && ob != null) return oa - ob || idx.get(a.id)! - idx.get(b.id)!;
    if (oa != null) return -1;
    if (ob != null) return 1;
    return idx.get(a.id)! - idx.get(b.id)!;
  });
}
