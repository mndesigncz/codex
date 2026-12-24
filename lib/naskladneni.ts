// Naskladnění a jeho oprava — jediné místo, které zboží z nákupu přičítá do skladu.
//
// Vzniklo vytažením z příjmu objednávky (app/api/orders): účtenka s přepínačem
// „Přidat do skladu" dělá totéž a druhá kopie by se dřív nebo později rozešla
// (historie, nákupní cena, celé kusy u nemigrovaného sloupce). Objednávka
// položku hledá i podle názvu, účtenka jen podle id.
//
// Kdo volá, ručí za to, že se jeden nákup nepřičte dvakrát: objednávka stavem
// `ordered → received`, účtenka zápisem `receipt_items.stocked_qty`
// (lib/uctenkyPolozkyDb).

import { neon } from '@neondatabase/serverless';
import { cenaKZapisu, sloupecJeDesetinny } from './cenaSloupce';

const sql = neon(process.env.DATABASE_URL!);

/**
 * Množství tak, jak ho sklad unese: dokud je sloupec INTEGER (lib/cenaSloupce),
 * 2,5 kg se zaokrouhlí na celé, jinak by databáze přičtení odmítla.
 */
export async function zaokrouhleniSkladu(): Promise<(q: number) => number> {
  const desetinne = await sloupecJeDesetinny('inventory_items.quantity');
  return q => (desetinne ? Math.round(q * 1000) / 1000 : Math.round(q));
}

export interface PohybSkladu {
  teamId: number;
  meId: number;
  itemId: number | null;
  /** Náhradní hledání podle názvu (objednávka bez vazby na položku); účtenka ho nepoužívá. */
  nazev?: string | null;
  /** O kolik se stav mění; záporné = vrácení (nikdy pod nulu). Už zaokrouhlené přes zaokrouhleniSkladu. */
  zmena: number;
  poznamka: string;
}

/**
 * Změní stav položky a zapíše to do historie skladu. Vrací id položky a o kolik
 * se stav opravdu změnil (vrácení se zastaví na nule), nebo null, když položka
 * ve skladu není.
 */
export async function pohybSkladu(p: PohybSkladu): Promise<{ itemId: number; zmena: number } | null> {
  const uprav = async (podleId: boolean): Promise<any[]> => (podleId
    ? await sql`
        UPDATE inventory_items i SET quantity = GREATEST(0, i.quantity + ${p.zmena}), updated_by = ${p.meId}, updated_at = NOW()
        FROM (SELECT id, quantity FROM inventory_items WHERE id = ${p.itemId} AND team_id = ${p.teamId} FOR UPDATE) AS pred
        WHERE i.id = pred.id AND i.team_id = ${p.teamId}
        RETURNING i.id, i.quantity, pred.quantity AS pred`
    : await sql`
        UPDATE inventory_items i SET quantity = GREATEST(0, i.quantity + ${p.zmena}), updated_by = ${p.meId}, updated_at = NOW()
        FROM (SELECT id, quantity FROM inventory_items WHERE LOWER(name) = LOWER(${p.nazev ?? ''}) AND team_id = ${p.teamId} FOR UPDATE) AS pred
        WHERE i.id = pred.id AND i.team_id = ${p.teamId}
        RETURNING i.id, i.quantity, pred.quantity AS pred`);
  let radky: any[] = p.itemId ? await uprav(true) : [];
  if (radky.length === 0 && p.nazev) radky = await uprav(false);
  if (radky.length === 0) return null;
  const { id, quantity, pred } = radky[0];
  try {
    await sql`
      INSERT INTO inventory_log (item_id, user_id, old_quantity, new_quantity, note)
      VALUES (${id}, ${p.meId}, ${pred}, ${quantity}, ${p.poznamka})`;
  } catch { /* historie je navíc, stav platí i bez ní */ }
  return { itemId: Number(id), zmena: Math.round((Number(quantity) - Number(pred)) * 1000) / 1000 };
}

/**
 * Nákupní cena položky skladu z posledního nákupu. Stejná definice jako pole
 * položky a hromadná úprava: cena balení, bez balení cena jednotky.
 */
export async function zapisNakupniCenu(teamId: number, itemId: number, cena: number): Promise<void> {
  try {
    const uc = await cenaKZapisu('inventory_items.unit_cost', cena);
    await sql`UPDATE inventory_items SET unit_cost = ${uc} WHERE id = ${itemId} AND team_id = ${teamId}`;
  } catch { /* sloupec před migrací */ }
}
