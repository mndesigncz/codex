// Terminál — plán stolů (F5): čistá pravidla bez databáze (testuje je `npm test`).
// Tvar stolu, velikost, otočení, kapacita a přiřazení k místnosti; cokoli přijde z tabletu, projde tímhle sítem.

export const FORMY_STOLU = ['round', 'square', 'rect'] as const;
export type FormaStolu = (typeof FORMY_STOLU)[number];

const cisloVRozsahu = (v: unknown, lo: number, hi: number, vychozi: number | null): number | null => {
  if (v === null || v === undefined || v === '') return vychozi;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n * 10) / 10)) : vychozi;
};

/** Tvar z nového `form` nebo ze staršího `map_shape` (`circle` = kulatý, `rect` = obdélník); jinak podle kapacity. */
export function formaStolu(form: unknown, mapShape: unknown, seats: number): FormaStolu {
  if (form === 'round' || form === 'square' || form === 'rect') return form;
  if (mapShape === 'circle') return 'round';
  if (mapShape === 'rect') return 'rect';
  return seats >= 5 ? 'rect' : 'round';
}

/** Starší `map_shape` pro veřejný půdorys: kulatý stůl je `circle`, všechno ostatní `rect`. */
export const mapShapeZFormy = (f: FormaStolu): 'circle' | 'rect' => (f === 'round' ? 'circle' : 'rect');

export interface StulVstup {
  id: number | null; name: string; seats: number; roomId: number | null; form: FormaStolu;
  x: number | null; y: number | null; w: number | null; h: number | null; rot: number; active: boolean;
  /** Ruční pořadí dlaždice: číslo 0–9999, null = smazat (přirozené řazení), undefined = neměnit. */
  tileOrder?: number | null;
}

/** Jeden stůl z těla editoru: souřadnice jsou středy v % plánu (2–98), rozměry 4–60 %, otočení 0–359°, kapacita 1–40. */
export function normalizujStul(raw: any): { ok: true; stul: StulVstup } | { ok: false; error: string } {
  const name = String(raw?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const id = Number.isInteger(Number(raw?.id)) && Number(raw?.id) > 0 ? Number(raw.id) : null;
  if (!name && id == null) return { ok: false, error: 'Stůl potřebuje jméno.' };
  const seats = Math.max(1, Math.min(40, Math.round(Number(raw?.seats)) || 2));
  const roomId = raw?.roomId === null || raw?.roomId === '' || raw?.roomId === undefined ? null : Number(raw.roomId);
  const form = formaStolu(raw?.form, raw?.shape ?? raw?.mapShape, seats);
  const rot = ((Math.round(Number(raw?.rot) || 0) % 360) + 360) % 360;
  return {
    ok: true,
    stul: {
      id, name, seats, roomId: roomId != null && Number.isInteger(roomId) && roomId > 0 ? roomId : null, form,
      x: cisloVRozsahu(raw?.x ?? raw?.mapX, 2, 98, null), y: cisloVRozsahu(raw?.y ?? raw?.mapY, 2, 98, null),
      w: cisloVRozsahu(raw?.w ?? raw?.mapW, 4, 60, null), h: cisloVRozsahu(raw?.h ?? raw?.mapH, 4, 60, null),
      rot, active: raw?.active !== false,
      ...(raw?.tileOrder === undefined ? {} : { tileOrder: raw.tileOrder === null || raw.tileOrder === '' || !Number.isFinite(Number(raw.tileOrder)) ? null : Math.max(0, Math.min(9999, Math.round(Number(raw.tileOrder)))) }),
    },
  };
}

/** Sloučené stoly jednoho účtu: hlavní stůl první, ostatní bez duplicit; nejvýš 12. */
export function slouceneStoly(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = raw.map(Number).filter(n => Number.isInteger(n) && n > 0);
  return Array.from(new Set(ids)).slice(0, 12);
}
