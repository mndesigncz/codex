// Objednávka hosta od stolu → otevřený účet stolu v Terminálu (místo Storyous Delivery API).
//
// Volá se po potvrzení objednávky obsluhou (lib/clientOrders.sendToPos), když je zdrojem tržeb Terminál.
// Položky jdou na účet stolu se zdrojem 'guest', ceny z databáze (nikdy z objednávky). Je idempotentní:
// uid položek se odvozují z čísla objednávky, takže opakované „Poslat do kasy" nic nezdvojí.

import { neon } from '@neondatabase/serverless';
import { otevriUcet, pridejPolozku } from './terminalUctyDb';
import { uidHosta, tajemstviServeru } from './terminalPravidla';

export { uidZTextu } from './terminalPravidla';

const sql = neon(process.env.DATABASE_URL!);

/** Uid z čísla objednávky: stabilní (opakování stejné), ale s tajemstvím serveru a id podniku — nikdo si ho nespočítá předem. */
const uidObjednavky = (teamId: number, text: string): string => uidHosta(teamId, text, tajemstviServeru());

export async function pridejObjednavkuNaUcet(teamId: number, o: { id: number; table_id: number | null; items: any; customer_name?: string | null; note?: string | null }): Promise<{ ok: boolean; note: string; billId: number | null }> {
  const radky = Array.isArray(o.items) ? o.items as any[] : [];
  if (!radky.length) return { ok: false, note: 'Objednávka je prázdná.', billId: null };
  // Účet stolu: první otevřený; jinak nový (u objednávky bez stolu s jménem hosta).
  let billId: number | null = null;
  if (o.table_id != null) {
    const [b] = await sql`SELECT id FROM terminal_bills WHERE team_id = ${teamId} AND table_id = ${Number(o.table_id)} AND status = 'open' ORDER BY id LIMIT 1` as any[];
    if (b) billId = Number(b.id);
  }
  if (billId == null) {
    // Jedno uid na objednávku: opakované odeslání otevře tentýž účet.
    const r = await otevriUcet(teamId, null, { uid: uidObjednavky(teamId, `mgr-ord-bill-${o.id}`), tableId: o.table_id, name: o.table_id != null ? null : (o.customer_name ?? null) });
    if (!r.ok) return { ok: false, note: `Účet v Terminálu se nepodařilo otevřít: ${r.error}`, billId: null };
    billId = r.bill.id;
    if (r.bill.status !== 'open') return { ok: false, note: 'Účet pro tuhle objednávku už je zaplacený. Přidej položky ručně na nový účet.', billId };
  }
  const chyby: string[] = [];
  let i = 0;
  for (const l of radky) {
    const r = await pridejPolozku(teamId, null, { id: billId }, {
      uid: uidObjednavky(teamId, `mgr-ord-${o.id}-${i++}`), menuItemId: l.itemId, qty: Math.min(Math.max(Math.round(Number(l.count)) || 1, 1), 99), source: 'guest',
      // Velikost a příplatky jen když je host (nebo budoucí hostovské menu) skutečně vybral; jinak cena z menu, kterou viděl.
      variantId: l.variantId ?? null, modifierIds: Array.isArray(l.modifierIds) ? l.modifierIds : [],
      note: i === 1 && o.note ? o.note : null,
    });
    if (!r.ok) chyby.push(`${String(l.name ?? 'Položka')}: ${r.error}`);
  }
  // Aspoň jeden řádek na účtu = objednávka je odeslaná (jinak by ji další „Poslat do kasy" přidala podruhé a zdvojila řádky,
  // které už na účtu jsou); co se nedostalo, jde v poznámce, ať to obsluha doplní ručně.
  const prosly = radky.length - chyby.length;
  if (chyby.length && prosly <= 0) return { ok: false, note: `Na účet se nedostalo: ${chyby.slice(0, 3).join('; ')}`, billId };
  if (chyby.length) return { ok: true, note: `Na účtu stolu, ale chybí: ${chyby.slice(0, 3).join('; ')}. Doplň je ručně.`, billId };
  return { ok: true, note: 'Objednávka je na účtu stolu v Terminálu.', billId };
}

