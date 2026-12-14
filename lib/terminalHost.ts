// Objednávka hosta od stolu → otevřený účet stolu v Terminálu (místo Storyous Delivery API).
//
// Volá se po potvrzení objednávky obsluhou (lib/clientOrders.sendToPos), když je zdrojem tržeb Terminál.
// Položky jdou na účet stolu se zdrojem 'guest', ceny z databáze (nikdy z objednávky). Je idempotentní:
// uid položek se odvozují z čísla objednávky, takže opakované „Poslat do kasy" nic nezdvojí.

import { createHash, randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { otevriUcet, pridejPolozku } from './terminalUctyDb';

const sql = neon(process.env.DATABASE_URL!);

/** Stabilní UUID z textu (stejný vstup → stejné uid). */
export function uidZTextu(s: string): string {
  const h = createHash('sha1').update(s).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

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
    const r = await otevriUcet(teamId, null, { uid: uidZTextu(`mgr-ord-bill-${o.id}`), tableId: o.table_id, name: o.table_id != null ? null : (o.customer_name ?? null) });
    if (!r.ok) return { ok: false, note: `Účet v Terminálu se nepodařilo otevřít: ${r.error}`, billId: null };
    billId = r.bill.id;
    if (r.bill.status !== 'open') return { ok: false, note: 'Účet pro tuhle objednávku už je zaplacený. Přidej položky ručně na nový účet.', billId };
  }
  const chyby: string[] = [];
  let i = 0;
  for (const l of radky) {
    const r = await pridejPolozku(teamId, null, { id: billId }, {
      uid: uidZTextu(`mgr-ord-${o.id}-${i++}`), menuItemId: l.itemId, qty: Number(l.count) || 1, source: 'guest',
      note: i === 1 && o.note ? o.note : null,
    });
    if (!r.ok) chyby.push(`${String(l.name ?? 'Položka')}: ${r.error}`);
  }
  if (chyby.length) return { ok: false, note: `Na účet se nedostalo: ${chyby.slice(0, 3).join('; ')}`, billId };
  return { ok: true, note: 'Objednávka je na účtu stolu v Terminálu.', billId };
}

void randomUUID;
