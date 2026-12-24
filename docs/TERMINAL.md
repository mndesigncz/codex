# Terminál — vlastní pokladna Managera (specifikace v1)

Zadání (Martin, 2026-12-14): náhrada rozbitého terminálu v Pangee. Toky a rychlost obsluhy jako
gastro POS typu Storyous (stoly → účet → kategorie a dlaždice → zaplatit), vizuální jazyk Managera
(DESIGN.md, kiosk pravidla: nic pod 14 px, terč ≥ 44 px). **Bez karet.** Platba **hotově** nebo
**QR Platbou** (SPAYD). Menu = jeden zdroj pravdy (menu z klientské sekce), editovatelné.

Rozhodnutí Martina:
- **Zdroj tržeb je přepínač v nastavení podniku**: `Integrovaný terminál (Managero)` /
  `Pokladna partnera` → výběr partnera (dnes Storyous) / `Žádná`. Výlučné — tržby se nikdy
  nepočítají dvakrát. Při režimu Terminál se Storyous synchronizace účtů pro podnik nespouští.
- Pangea je **neplátce DPH**; **EET 2.0** (zák. 180/2026 Sb., od 1. 1. 2027) se posílá z Terminálu
  (fáze 2, viz níž; v1 připraví data: DIČ, provozovna, pokladna, souvislé pořadové číslo).
- Položky mají **varianty (velikosti) i příplatky (modifikátory)** + poznámku.
- Účtenky původně **bez tisku**: na tabletu + QR odkaz / e-mail hostovi. Od kola štafety 3 (2026-12-24, Martinův plán „tisk účtenek“) jde účtenku i bon
  **vytisknout přes prohlížeč** a účtenku **poslat e-mailem** — viz „Kolo štafety 3 — F10“.

## Datový model (DDL v `app/api/init/route.ts`, mimo DO bloky, `IF NOT EXISTS`)

`teams` (ALTER):
- `pos_mode TEXT NOT NULL DEFAULT 'auto'` — `'terminal' | 'partner' | 'none' | 'auto'`
  (`auto` = dnešní chování: partner, když existuje `pos_connections`, jinak none).
- `pay_iban TEXT`, `pay_account_name TEXT` (RN v SPAYD), `vat_payer BOOLEAN NOT NULL DEFAULT FALSE`,
  `receipt_footer TEXT`, `eet_enabled BOOLEAN NOT NULL DEFAULT FALSE`, `eet_provozovna TEXT`,
  `eet_pokladna TEXT`, `terminal_board_id INTEGER` (které menu Terminál prodává; null = menu klientské
  sekce `client_profiles.menu_slug`, jinak první board podniku).

Menu (rozšíření, menu zůstává zdrojem pravdy):
- `menu_items` ALTER: `vat_rate NUMERIC(5,2)` (null = podle podniku), `on_terminal BOOLEAN NOT NULL
  DEFAULT TRUE`, `on_menu BOOLEAN NOT NULL DEFAULT TRUE` (skrýt z hostovského menu, prodávat jen na
  terminálu), `color TEXT` (barva dlaždice z palety tokenů, volitelné).
- `menu_item_variants (id SERIAL PK, team_id, item_id → menu_items ON DELETE CASCADE, name, price
  NUMERIC(12,2), position INT, pos_product_id TEXT)` — velikosti; když položka varianty má, cena
  položky je „od“.
- `menu_modifier_groups (id, team_id, board_id, name, min_sel INT DEFAULT 0, max_sel INT DEFAULT 1,
  position, i18n JSONB)`, `menu_modifiers (id, team_id, group_id CASCADE, name, price NUMERIC(12,2)
  DEFAULT 0, position)`, `menu_item_modifier_groups (team_id, item_id, group_id, PK(item_id,group_id))`.

Účty:
- `terminal_bills (id SERIAL, team_id, uid UUID` (z tabletu, idempotence offline; jedinečné **per podnik**, `UNIQUE(team_id, uid)`)`, version INT` (každá změna účtu ji zvedne, platba ji hlídá)`, vat_payer BOOL` (stav DPH v okamžiku platby)`, table_id
  INT NULL, name TEXT` (rychlý účet / jméno hosta)`, status TEXT 'open'|'paid'|'void', opened_by,
  opened_at, paid_at, paid_by, number INT` (souvislé pořadí per podnik a pokladna, přiděleno při
  zaplacení v transakci)`, method TEXT 'cash'|'qr'|'mixed', cash_amount, qr_amount, tendered,
  discount_pct, discount_amount, total, customer_id` (věrnost)`, receipt_token TEXT UNIQUE, note,
  split_from INT, eet_state TEXT, eet_payload JSONB, eet_code TEXT, eet_tries INT, eet_at)`.
- `terminal_bill_items (id SERIAL, team_id, bill_id, uid UUID` (`UNIQUE(team_id, uid)`)`, menu_item_id, variant_id,
  product_id TEXT` (stabilní id pro sklad: napojení na Storyous `menu_items.pos_product_id` / `menu_item_variants.pos_product_id`, jinak `m:<item>` nebo `m:<item>:v<variant>`; historické účty se nemění)`, name, unit_price,
  qty NUMERIC, modifiers JSONB [{id,name,price}], note, vat_rate, discount_pct, status 'active'|'void',
  void_reason, void_by, void_at, added_by, added_at, sent_at, source TEXT 'terminal'|'guest')`.
- `terminal_counters (team_id, register TEXT, last_number INT, PK(team_id, register))`.
- `terminal_cash_moves (id, team_id, kind 'in'|'out', amount, note, by, at, closing_id)` — vklad/výběr.
- `terminal_ops (team_id, uid UUID, kind, token, from_bill_id, to_bill_id, PK(team_id, uid))` — záznam přesunů a rozdělení; dělá je idempotentní.
- `teams.terminal_from / terminal_to` — okno, kdy tržby psal Terminál; účtenky pokladny partnera z něj se do zrcadla nepřebírají (nepočítá se dvakrát).

## Zaplacení = zápis do zrcadla pokladny

Při zaplacení se v jedné transakci zapíše `pos_bills` (`bill_id='mgr-<id>'`, `day` podle časové
zóny podniku, `final_price`, `without_tax`, `tax_summaries` jen u plátce DPH, `cash`, `card=0`,
`other` = QR, `other_methods` `{qr: …}`, `tips`, `discount`, `items_synced=TRUE`, `order_provider=
'managero'`) a `pos_bill_items` (`product_id` = stabilní id). Díky tomu bez dalších změn fungují:
uzávěrka (prefill `/api/pos/summary`), živé tržby, přehledy, marže, export pro účetní, odpis skladu
(`runPosSync`) a věrnost (`pripisZUctu` s `billId`). Brány `getConnection` v těchto konzumentech se
rozšíří o helper `zdrojTrzeb(teamId)` → `'terminal' | 'partner' | 'none'` (lib/zdrojTrzeb.ts);
`mirrorCovers` pro terminal vrací pokrytí vždy.

Katalog pro sklad: při každé změně menu (a při startu) se nativní produkty zrcadlí do `pos_products`
(`product_id='m:…'` jen pro položky bez Storyous id; položky s `pos_product_id` už v `pos_products` jsou, `category` = sekce, `price`, `vat_rate`) → receptury, nenamapované produkty a
marže fungují stejně jako se Storyous.

Storyous synchronizace (`/api/pos/cron`, tick, webhook) se pro podnik s `pos_mode='terminal'`
přeskočí. Objednávka od stolu z Managero client (`client_orders`) při `pos_mode='terminal'` po
potvrzení obsluhou spadne na otevřený účet stolu (položky `source='guest'`, ceny z DB) místo
Storyous Delivery API.

## Toky (tablet, záložka „Terminál“ v kiosku)

1. **Stoly**: mapa podle půdorysu (`client_tables` x/y, FloorPlan) nebo seznam; stav stolu (volný /
   otevřený účet + částka + jak dlouho); „Rychlý účet“ bez stolu; seznam otevřených účtů.
2. **Účet**: vlevo kategorie (sekce menu), uprostřed dlaždice (název, cena, vyprodáno), hledání;
   vpravo účet (položky, množství ±, poznámka, příplatky, mezisoučet). Klep = +1; položka s variantou
   nebo povinným příplatkem otevře výběr. Dlouhý stisk dlaždice = rychlá úprava ceny / vyprodáno
   (oprávnění `menu.ceny` / `menu.vyprodano`).
3. **Akce účtu**: přesunout položky na jiný stůl/účet, rozdělit účet (vybrat položky → nový účet),
   sleva (% nebo částka, na položku i účet; oprávnění), storno položky s důvodem (oprávnění; po
   zaplacení jen vrácení), přejmenovat, přiřadit věrnostní kartu hosta (čtečka / QR).
4. **Zaplatit**: hotově (částka k úhradě, rychlé bankovky, zadáno → vrátit), QR Platba (velký QR,
   částka, VS = číslo účtenky, obsluha potvrdí „Zaplaceno“), kombinace hotově + QR. Dýško volitelně.
5. **Účtenka**: obrazovka s QR odkazem `/u/<token>` (veřejná stránka účtenky) a e-mail hostovi.
6. **Pokladna**: vklad / výběr hotovosti, přehled dne (hotově / QR / počet účtů) → uzávěrka (Kasa).

## Offline

Tablet drží stav otevřených účtů lokálně (IndexedDB nebo localStorage, vzor `lib/kioskOffline.ts`)
a každou operaci posílá s `uid` (idempotence na serveru). Při výpadku: přidávání položek, přesuny i
zaplacení hotově jdou dál a fronta se dorovná; QR platba offline funguje (QR se generuje na
klientovi). Pořadové číslo účtenky přidělí server při synchronizaci (offline účet ukazuje dočasné).

## Oprávnění (oblast Pokladna)

`terminal.prodavat` (otevřít účet, přidat položky, přijmout platbu), `terminal.storno`,
`terminal.sleva`, `terminal.presun` (přesun/rozdělení), `terminal.pokladna` (vklad/výběr),
`terminal.nastavit` (režim zdroje tržeb, IBAN, EET, způsoby platby, stanice), `terminal.stanice` (obrazovka stanice: fronta bonů, odškrtávání; kolo 3), úprava plánu stolů `stoly.upravit`. Kiosk role a bílá listina tabletu:
prodavat, presun, pokladna; storno a sleva podle role podniku (přednastavené role Barista a Provozní mají `terminal.sleva`; upravená přednastavená role starší než Terminál dostane `terminal.*` z výchozího presetu, pozdější úprava platí doslova). **Na tabletu o storno, slevě, vrácení a přesunu
rozhoduje role JEDNAJÍCÍ osoby** (odpíchnutý člověk z `actingAs` / cookie), ne účet tabletu; bez jednající osoby ani při
nenačtené roli zůstává vše citlivé zamčené.

## EET 2.0 (fáze 2)

Po vydání certifikátu v DIS+ (MOJE daně → Evidence tržeb → certifikát pokladny) ho vedení nahraje v nastavení Pokladny. Každé zaplacení
vytvoří záznam ve frontě (EIČ z certifikátu, provozovna a pokladna z nastavení, pořadové číslo, čas, částka), fronta s opakováním a alarmem
(upozornění 12 h, poplach 40 h, zákonná lhůta 48 h). Technický popis: `docs/EET2.md`.

Napojení (`lib/terminalEet.ts`, volá `zaplatUcet` a `vratUcet` až PO commitu transakce; platbu to nikdy neblokuje ani nezhatí, `zaevidujTrzbu` nevyhazuje):

- **Kdy**: EET je **volitelné** a ve výchozím stavu vypnuté; Terminál funguje plně i bez něj. Evidence je aktivní, jen když je `teams.eet_enabled` **a** nahraný certifikát **a** ID provozovny **a** ID pokladny (`eetRozhodnuti` v `lib/terminalPravidla.ts`). Do té doby `zaevidujTrzbu` vrátí `nenastaveno`, nic nefrontuje, `eet` v odpovědi platby je `null` a platby i účtenky se nemění (zpětné odesílání po 48 h by bylo špatně). Nastavení vede v Nastavení → Pokladna kontrolní seznam (certifikát, ID provozovny, ID pokladny, ověřovací zpráva); zapnutí lze uložit i s neúplným nastavením.
- **`porad_cis`** = číslo účtenky (`bill.number`; pokladna je zvlášť v `id_pokl`), **`id_jednotky`** = `eet_provozovna`, **`id_pokl`** = `eet_pokladna`, **čas** = `paid_at` (u offline platby čas z tabletu), **idempotence** `billRef = pay:<uid účtu>`.
- **`celk_trzba` = co host zaplatil za účet, tedy hotovost + QR po zaokrouhlení hotovosti (`bill.total`), BEZ spropitného.** Spropitné je dobrovolný dar obsluze,
  ne protiplnění za zboží nebo službu, a do tržby nepatří (stejně jako v EET 1.0). Zaokrouhlení hotovosti do tržby patří (host zaplatil právě tolik). Pokud by účetní rozhodla jinak,
  mění se to na jednom místě: `eetVstupZPlatby` v `lib/terminalPravidla.ts`.
- **Vrácení**: nový záznam se **zápornou** částkou (opak toho, co šlo ven při platbě), vlastním číslem `S<číslo vrácené účtenky>`, časem vratky a `billRef = refund:<uid>`. Když platba v EET evidovaná nebyla (EET se zapnulo později), vratka se neposílá.
- Tablet o chybě EET nic nerozhoduje: odpověď platby nese `eet`, UI jen ukáže stav (viz API).

## Budoucí kroky (návrh)

- Automatické párování QR plateb z banky (Fio API po 30 s podle VS a částky; potvrzení obsluhou zůstane).
- Přímý tisk bez dialogu prohlížeče (Epson ePOS / Star WebPRNT, ESC/POS po síti): dnes se tiskne přes `window.print` (F10), obsluha tisk potvrzuje v dialogu.
- Automatický tisk bonu na tiskárnu stanice (dnes ruční: tlačítko na obrazovce stanice a nabídka po odeslání).

## API

Backend v1 je hotový (`app/api/terminal/*`, `app/api/u/[token]`); **kolo 3** (rozdělení položky, víc rozměrů výběru, dýško přepsáním částky, bony a chody, místnosti a plán, oblíbené, historie / X / Z report, způsoby platby) je popsané v podsekcích „Kolo 3 — F1…F7“ níže a je zpětně kompatibilní (stará těla požadavků fungují). Všechno je JSON, chyba je vždy `{ error: '<česká věta>' }` se stavem
4xx/5xx (věta je klíč překladu ve slovníku `api`, UI ji ukazuje přes `tg()`). Odpovědi, které vrací účet, mají tvar `bill` (viz níž).
Peníze jsou čísla v měně podniku (`CZK`, dvě desetinná místa); ceny **nikdy neposílá klient**, server je bere z menu.

**Oprávnění a tarif.** Čtení a prodej: `terminal.prodavat`; **odebrání nezaplacené položky i snížení množství na otevřeném účtu také jen `terminal.prodavat`** (důvod volitelný, audit vždy se jménem jednajícího). Storno celého účtu a vrácení zaplaceného účtu: `terminal.storno`. Slevy: `terminal.sleva`.
Přesun/rozdělení: `terminal.presun`. Hotovostní pohyby: `terminal.pokladna`. Nastavení: `terminal.nastavit`. Rychlá úprava ceny
dlaždice `menu.ceny`, vyprodáno `menu.vyprodano`, úpravy menu `menu.upravit`. Zápisy vyžadují tarif **Pro** (402 jinak). Prodej a
zápisy vrací **409** „Terminál není zapnutý…“, dokud `pos_mode` podniku není `terminal` (tržby by se jinak počítaly dvakrát).
Účet tabletu jedná za odpíchnutého člověka: pošli `actingAs: <userId>` v těle (jinak cookie `managero-kiosk-acting`; u `GET /state` jako `?actingAs=`).
**Citlivé operace (storno, sleva, vrácení, přesun) se kontrolují proti roli jednající osoby**, ne proti účtu tabletu; `state.can` ukazuje práva jednající osoby.
**Na směně prodává každý:** routy hlídá `pozadujTerminal` (`lib/terminalMobil.ts`), která odpíchnutému člověku přidá `terminal.prodavat` bez ohledu na roli (kuchař, skladník, účetní), ale jen při zapnutém Terminálu. Pokladnu, ceny ani nastavení směna neodemyká.
Vrácení a přesun/rozdělení proto routa pouští s `terminal.prodavat` a oprávnění ověřuje po zjištění jednající osoby (403 jinak).

**Idempotence.** Každá operace, kterou tablet může zopakovat, nese `uid` (UUID v4 vygenerovaný na tabletu): otevření účtu, přidání položky,
hotovostní pohyb, **přesun a rozdělení** (`uid` operace; u rozdělení je to `newBillUid`), platba je idempotentní sama o sobě. Opakování vrátí stejný
výsledek (`existed` / `duplicate: true`), nic se nezdvojí. uid je jedinečné jen v rámci podniku.
**Souběh.** Každý účet má `version`, kterou zvedne každá jeho změna; změna a přidání položky na účet, který už není `open`, skončí **409** „Účet už není otevřený.“
(zaplacený účet nikdy nepřijme položku). Chyby 409, po kterých má UI účet načíst znovu, nesou `code` (`bill_changed`, `item_changed`). V adrese se účet i položka dají
zadat číslem, nebo uid (`/api/terminal/bills/<id|uid>/items/<itemId|uid>`) — offline založený účet tak nepotřebuje číslo ze serveru.

### Čtení

| Požadavek | Odpověď |
|---|---|
| `GET /api/terminal/state` | `{ eet, tables: [{ id, name, seats, mapX, mapY, mapW, mapH, shape, rot, bills, total, since }], bills: [{ id, uid, tableId, tableName, name, openedAt, openedByName, total, items, guestItems, customerId }], enabled, zdroj, settings: { teamName, currency, vatPayer, cashRounding, qrReady, receiptFooter }, can: { sell, storno, discount, move, cash, settings, prices, soldOut, editMenu } }` |
| `GET /api/terminal/state` → `eet` | `null`, když EET není zapnuté, jinak `{ pending, oldestHours, alarm: 'ok'\|'upozorneni'\|'poplach', hoursLeft, lastError, failing, certificate: 'ok'\|'missing'\|'expired'\|'soon', environment: 'playground'\|'production', aktivni, nastaveni: { certifikat, provozovna, pokladna } }`. `aktivni` = EET zapnuté a dokončené (certifikát + ID provozovny + ID pokladny); **tablet ukazuje značku jen při `aktivni: true`** (při vypnutém i nedokončeném EET nic). Totéž `aktivni` / `nastaveni` vrací `GET /api/eet/stav`. `pending` = tržby čekající na odeslání, `oldestHours` = stáří nejstarší, `alarm` = `upozorneni` nad 12 h a `poplach` nad **40 h** (zbývá `hoursLeft` do zákonných 48 h), `failing` = kolik tržeb chce zásah (certifikát, číslo jednotky). Tablet (při `aktivni`) ukáže malou neblokující značku v hlavičce: `poplach` červeně, `upozorneni` a `certificate !== 'ok'` výrazně, `environment: 'playground'` jako „testovací režim“, jinak malý odznak s `pending`. |
| `GET /api/terminal/catalog` (`?all=1` s `menu.upravit`: i položky skryté z Terminálu) | `{ boardId, boardName, currency, sections: [{ id, title, position, items: [{ id, name, price, priceFrom, description, soldOut, onTerminal, onMenu, color, vatRate, productId, variants: [{ id, name, price, productId }], modifierGroups: [{ id, name, min, max, modifiers: [{ id, name, price }] }] }] }] }`. Menu: `teams.terminal_board_id` → menu klientské sekce (`menu_slug`) → první menu podniku. `priceFrom` = položka má varianty, před přidáním se musí vybrat. Čtení dorovná zrcadlo do `pos_products`. |
| `GET /api/terminal/bills` | otevřené účty (stejný tvar jako `state.bills`) |
| `GET /api/terminal/bills?status=paid&day=YYYY-MM-DD` | `{ day, bills: [bill bez items + itemCount] }` zaplacené a vrácené účty obchodního dne (den končí v 6:00) |
| `GET /api/terminal/bills/<id>` | `{ bill }` |
| `GET /api/terminal/day?day=` | `{ day, bills, total, cash, qr, tips, rounding, discounts, moves, cashIn, cashOut, expectedCash, openBills, openTotal }` — čísla z `pos_bills`, stejná předvyplní uzávěrku (Kasa) |

**`bill`**: `{ id, uid, version, tableId, tableName, name, status: 'open'|'paid'|'void', number, openedAt, openedBy, openedByName, paidAt, note, customerId,
splitFrom, discountPct, discountAmount, method, cashAmount, qrAmount, tendered, tip, rounding, change, receiptToken, total, items: [{ id, uid,
menuItemId, variantId, productId, name, unitPrice, qty, modifiers: [{ id, name, price }], note, vatRate, discountPct, status: 'active'|'void',
voidReason, source: 'terminal'|'guest', addedAt, sentAt, lineTotal }], summary: { mezisoucet, sleva, total, radku, dph, bezDph }, cashDue, cashRounding }`.
`summary.total` je k úhradě před zaokrouhlením; `cashDue` je hotovost při platbě celého účtu hotově (po zaokrouhlení na koruny, jen hotovost),
`cashRounding` rozdíl. `summary.dph` (rozpis po sazbách) a `bezDph` jsou jen u plátce DPH, jinak `null`. `number` a `receiptToken` jsou až po zaplacení.

### Účet a položky

| Požadavek | Tělo → odpověď |
|---|---|
| `POST /api/terminal/bills` | `{ uid, tableId?, name? }` → `{ bill, existed }` (201 / 200). Stůl musí patřit podniku. |
| `PATCH /api/terminal/bills/<id>` | `{ name?, tableId?, note?, customerId?, discountPct?, discountAmount?, void?, reason? }` → `{ bill }`. Sleva `terminal.sleva`; `void: true` + `reason` (storno celého účtu) `terminal.storno`; `customerId` = host s věrností. |
| `POST /api/terminal/bills/<id>/items` | `{ uid, menuItemId, variantId?, modifierIds?, qty?, note? }` → `{ bill, duplicate }`. **Volná položka:** místo `menuItemId` pošli `custom: { name, price, sectionId? }` (název 1–80 znaků, cena 0–100 000, `terminal.prodavat`, `product_id` `x:volna`); s `saveToMenu: true` (+ `sectionId`) a oprávněním `menu.upravit` jednající osoby vznikne položka v menu (`on_terminal = true`, `on_menu = false`) a řádek se na ni naváže (`product_id` `m:<id>`); bez oprávnění 403. Server ověří položku, variantu (povinná, má-li položka velikosti), příplatky a jejich min/max počty; vyprodané a skryté položky odmítne. |
| `PATCH /api/terminal/bills/<id>/items/<itemId>` | `{ qty?, note?, discountPct?, void?, reason? }` → `{ bill }`. Sleva `terminal.sleva`; `void` (+ volitelné `reason`) stačí `terminal.prodavat`. **`qty` je celé číslo 1–99** (menu zatím nezná jednotku „na váhu“; zlomky jsou odmítnuty). **Zvýšení** je prodej; **snížení** je odebrání (stačí `terminal.prodavat`, `reason` volitelný), zapíše se do auditu a rozdíl zůstane na účtu jako stornovaný řádek. Všechna oprávnění a vstupy se ověří před zápisem. |
| `DELETE /api/terminal/bills/<id>/items/<itemId>?reason=…` | odebrání nezaplacené položky (`terminal.prodavat`, `reason` volitelný) → `{ bill }`. Po zaplacení jen vrácení účtu. |
| `POST /api/terminal/bills/<id>/move` | `{ uid?, items: [{ id|uid, qty? }], toBillId? | toBillUid? | toTableId? | newBillUid?, name? }` → `{ from, to }` (`terminal.presun`). `qty` menší než na účtu rozdělí řádek. Zdrojový účet bez položek zaniká. `toTableId` bez účtu na stole založí nový. Odpověď nese `duplicate` (opakování stejného `uid` vrátí stav po prvním provedení, nic se nepřesune podruhé). Jedna transakce: oba účty musí být stále otevřené, jinak 409 `bill_changed` a nezapíše se nic. Bez `uid` (a bez `newBillUid`) idempotence není. |
| `POST /api/terminal/bills/<id>/split` | `{ items: [{ id|uid, qty? }] | lines: [{ itemUid, qty }] | itemUids: [uid], newBillUid?, name?, schvaleni? }` → `{ from, to }` — vybrané položky do nového účtu u téhož stolu (`splitFrom`), zdroj zůstává otevřený; `newBillUid` je zároveň uid operace (idempotence jako u přesunu). |

Po zaplacení účet nejde měnit (409) — použij vrácení.

### Platba a účtenka

`POST /api/terminal/bills/<id>/pay` — `{ method: 'cash'|'qr'|'mixed', qr?, cash?, tendered?, tip?, customerId?, version?, paidAt? }` →
`{ bill, alreadyPaid, change, receiptUrl: '/u/<token>', loyalty: { ok, message|error } | null, eet }`.

- **`eet`** (EET 2.0, `docs/EET2.md`): `null` = EET vypnuté; `{ state: 'sent', pok, test }` = Finanční správa potvrdila (`pok` = potvrzení, z playgroundu končí `-ff` a `test: true`);
  `{ state: 'queued', reason }` = uloženo a odešle se, až to půjde (výpadek, timeout 2,5 s, chybí certifikát); `{ state: 'error', reason }` = uloženo, ale odeslání vázne a chce zásah (špatný certifikát, číslo evidenční jednotky).
  **Platba je v každém případě hotová**, `eet` je jen informace. Volá se až po commitu platby. Stejné pole je v `bill.eet` u `GET /api/terminal/bills/<id>` zaplaceného účtu (u vráceného je to stav vratky), v odpovědi `bill.pay` v dávce a v `refund`. Veřejná účtenka `/api/u/<token>` nese `eet` jen u potvrzené tržby (F10): POK, provozovna a pokladna se pak tisknou na účtence.

- `cash`: hotově; částka se zaokrouhlí na celé koruny podle `teams.cash_rounding` (`nearest` | `up` | `down` | `none`), QR a spropitné se nezaokrouhlují.
- `qr`: platba QR Platbou (obsluha potvrdí „Zaplaceno“); `mixed`: `qr` = část QR, zbytek hotově (nebo pošli `cash` a `qr` se dopočítá).
- `tendered` = přijatá hotovost; `change` = přijato − (hotově + spropitné). Málo → 400 „Přijatá částka nestačí.“.
- `tip` jde k hotovosti (u `qr` do QR částky). `customerId` (host z `/api/client/...`) připíše věrnost přes `pripisZUctu` (idempotentně na účet `mgr-<id>`).
- Jedna transakce: účet → `paid`, **souvislé číslo účtenky** (`terminal_counters`, bez mezer; jen pro účet zaplacený touhle transakcí), `pos_bills`
  (`bill_id = 'mgr-<id>'`, `order_provider = 'managero'`, `cash`, `other` = QR, `other_methods { qr }`, `tips`, `rounding`, `discount`, DPH jen u plátce)
  a `pos_bill_items` (cena za kus po slevách, `product_id` = Storyous id položky/varianty, jinak `m:<položka>` / `m:<položka>:v<varianta>`). Potom odpis skladu (`runPosSync`) na pozadí.
- Opakované zaplacení vrátí hotovou účtenku (`alreadyPaid: true`). Platba je vázaná na **verzi účtu**: `version` (z `bill.version`, kterou obsluha viděla; bez ní se vezme verze přečtená na začátku platby) musí sedět, jinak 409 „Účet se mezitím změnil…“ s `code: 'bill_changed'` a UI účet načte znovu. Chrání před změnou položek, množství, slev i objednávkou hosta mezi čtením a platbou. **Offline platba z fronty** nese `offline: true` a `expectedTotal` (částka, kterou obsluha viděla): zastaralá `version` se pak převezme ze serveru jen tehdy, když se částka účtu nezměnila (typicky položky z téže fronty); jinak 409 `offline_review` a tablet platbu nezahodí, ale ukáže ji nahoře ke kontrole (zaplatit podle nové částky / zrušit platbu, účet zůstane otevřený).
- `paidAt` (ISO, čas platby na tabletu, pro offline platby): bere se, když je nejvýš 24 h v minulosti a 5 min v budoucnosti (vůči serveru), nikdy před otevřením účtu; podle něj se určí `paid_at` i obchodní den. Nesmyslný čas se ignoruje a platí čas serveru. Číslo účtenky přiděluje vždy server.
- `tip`, `tendered`, `cash`, `qr` mají strop 10 000 000. `change` je 0, když se nic neplatí hotově.

`GET /api/terminal/bills/<id>/qr?qr=<částka>&tip=<spropitné>&format=svg|json` — QR Platba (SPAYD) pro **otevřený** účet. `svg` (výchozí) je obrázek,
`json` vrací `{ spayd, amount, vs, message, svg }` (z řetězce si tablet umí nakreslit QR i offline). `VS` = číslo účtu v Terminálu (číslo účtenky
se přidělí až při zaplacení), `MSG` = „UCET <id>“, `RN` = `pay_account_name` nebo název podniku. Bez IBAN v nastavení **409** `{ error, code: 'iban_missing' }`.

`POST /api/terminal/bills/<id>/refund` — `{ reason }`, `terminal.storno` (jednající osoby): vrátí zaplacený účet (`status: 'void'`). **Původní účtenka a její den se nemění**; vrácení se zapíše jako
záporná účtenka `mgr-r-<id>` (`refunded_bill_id` = `mgr-<id>`, částka, hotovost, QR, spropitné a DPH s opačným znaménkem) v **obchodní den vrácení**, jako opravná účtenka Storyous.
Tržba, hotovost (`expectedCash`) a QR dne vrácení se o ni snižují, počet účtů ne (vykáže se jako `refundCount`/`refundTotal`), takže **výběr hotovosti se ručně nezapisuje**.
Věrnost za účet vezme zpět stávající `stornujUctenky`; **sklad se nevrací** (zboží je vydané, návrat zapíše obsluha ručně). Opakované vrácení se stejným `reason` vrátí hotový účet. Odpověď `{ bill, eet }`: u EET se pošle záporný záznam s vlastním číslem `S<číslo účtenky>` (viz EET 2.0).

`GET /api/u/<token>` — **veřejná účtenka**, bez přihlášení; token má 32 náhodných znaků. `{ receipt: { podnik: { nazev, ico, dic, adresa }, cislo, zaplaceno, mena, metoda,
polozky: [{ nazev, mnozstvi, cena, priplatky, poznamka (vždy null, poznámky k položkám jsou soukromé), celkem, slevaPct, dil }], mezisoucet, sleva, zaokrouhleni, spropitne, celkem, dph, paticka, vracena,
platby: [{ klic, nazev, castka }], prijato, vraceno, stul, eet: { pok, test, provozovna, pokladna } | null, pasmo, tisk: { sirka } } }` (pole od `platby` dál přidalo F10 pro tisk). Žádná jména ani id; nenalezeno = 404.
Stránku `/u/<token>` kreslí UI nad tímhle JSON (e-mail hostovi pošle UI ze stejné adresy).

### Hotovost

`POST /api/terminal/cash-moves` — `{ uid?, kind: 'in'|'out', amount, note? }` (`terminal.pokladna`) → `{ duplicate, moves, expectedCash }`;
`GET /api/terminal/cash-moves?day=` → `{ day, moves, cashIn, cashOut }`. `expectedCash` = hotově z účtů + vklady − výběry (bez počátečního stavu).

### Schválení vedoucím

Citlivá akce bez oprávnění jednající osoby (sleva, storno celého účtu, přesun/rozdělení, vrácení) vrátí **403** `{ error, code: 'needs_approval', akce: 'sleva'|'storno'|'presun'|'vraceni' }`
(v dávce `results[i].code/akce`). Tablet pak ukáže PIN klávesnici a zavolá:

- `POST /api/terminal/schvaleni` — `{ pin, akce }` → `{ token, kdo: { id, jmeno }, plati_do }` (`terminal.prodavat`). PIN (4–6 číslic, PIN tabletu `users.pin_hash`) se ověří proti členům podniku, kteří mají příslušné oprávnění
  (`terminal.sleva` / `terminal.storno` / `terminal.presun`; vrácení = `terminal.storno`). Pět chyb za sebou = pauza 30 s (**429**, `retryAfter`). Token je podepsaný, platí **60 s** a **jen jednou**, jen pro danou akci.
- Akci zopakuj s hlavičkou `X-Schvaleni: <token>` (nebo polem `schvaleni` v těle, v dávce u operace). Token nahradí oprávnění jednající osoby u té jedné akce; audit zapíše jednajícího (`terminal.storno`, `terminal.sleva`…)
  i schvalovatele (`terminal.schvaleni`, `terminal.schvaleni_vydano`). Má-li jednající oprávnění sám, token se nespotřebuje.

### Menu a nastavení

- `GET /api/terminal/catalog` navíc vrací `canAddToMenu` (jednající osoba má `menu.upravit`; `?actingAs=` za tabletem).
- `GET /api/terminal/storyous-rozdil` — `{ connected, chybi, ukazka: [{ name, category, price }] (max 10), rozdilneCeny }`: porovnání aktivních produktů Storyous (`pos_products`, `show_in_pos`) s menu Terminálu podle `pos_product_id` i názvu.
- `POST /api/terminal/storyous-doplnit` (`menu.upravit`, tarif Pro) → `{ pridano, sekci }`: stejná logika jako `/api/menu/pos` `mode: 'fill'` (`lib/menuPosDoplneni.ts`); nové položky `on_terminal = true`, `on_menu = false`, sekce podle kategorie Storyous.

- `PATCH /api/terminal/catalog/items/<id>` — rychlá úprava z dlaždice: `{ price?, soldOut?, variantId? }`; cena `menu.ceny` (s `variantId` mění cenu varianty), vyprodáno `menu.vyprodano` → `{ item }`.
- `PUT /api/terminal/catalog/items/<id>` (`menu.upravit`, varianty i `menu.ceny`) — `{ onTerminal?, onMenu?, color?, vatRate?, variants?: [{ id?, name, price }], modifierGroupIds?: number[] }`.
  Totéž umí i uložení menu (`PUT /api/menu`, položka smí nést stejná pole). `onMenu: false` skryje položku z hostovského menu.
- `GET|POST /api/terminal/modifier-groups`, `PUT|DELETE /api/terminal/modifier-groups/<id>` — skupiny příplatků `{ name, min, max, modifiers: [{ id?, name, price }] }` → `{ group: { id, boardId, name, min, max, modifiers, itemIds } }`.
- `GET|PUT /api/terminal/settings` (`terminal.nastavit`) — `posMode` se nepřepne pryč z Terminálu, dokud jsou v něm otevřené účty (**409**, `code: 'open_bills'`); ID pokladny (`eetPokladna`) je jen štítek zprávy do EET a jde změnit kdykoli (odpověď nese `warning`, když už byly odeslané tržby pod původním ID); číselná řada účtenek je na něm nezávislá (`registrCisel`: stabilní `main`, nebo dřívější klíč, pokud čítač už existuje, takže číslování nenaskočí od jedničky); číslo účtu se ověřuje kontrolním součtem (mod 11) před převodem na IBAN. Původní popis: — `{ settings: { posMode, zdroj, partnerConnected, payIban, payAccountName, vatPayer, cashRounding, receiptFooter, eetEnabled, eetProvozovna, eetPokladna, terminalBoardId, effectiveBoard, ico, dic } }`.
  `PUT` přijme libovolnou podmnožinu; `payIban` smí být IBAN i české číslo účtu (`19-2000145399/0800`), ukládá se IBAN; `posMode` `terminal|partner|none|auto`
  (zdroj je výlučný, Storyous se pro `terminal` nesynchronizuje). Změna na `terminal` zrcadlí menu do `pos_products`.

### Offline dávka

`POST /api/terminal/batch` — `{ ops: [...] }` (nejvýš 200, provádí se postupně v zadaném pořadí v časovém rozpočtu ~40 s; každá operace smí nést vlastní `actingAs`). Operace: `bill.open`, `item.add`, `item.update`, `bill.update`,
`bill.move`, `bill.split`, `bill.pay`, `cash.move` (pole jako u příslušných rout; účet se odkazuje `billUid` nebo `billId`, položka `itemUid` nebo `itemId`; úplný popis je
v hlavičce `app/api/terminal/batch/route.ts`). Odpověď `{ results: [{ index, type, uid, ok, duplicate?, error?, status?, code?, billId?, number?, receiptUrl?, change? }], applied, failed, remaining, timedOut? }`
(vždy 200; chyba je v řádku výsledku). **Co se nevejde do časového rozpočtu, se nezpracuje**: `remaining` je počet zbylých operací (tablet pošle `ops.slice(results.length)` znovu; operace jsou idempotentní, takže opakování i té, která mezitím doběhla na pozadí, nic nezdvojí). `bill.pay` smí nést `paidAt` a `version`. Číslo účtenky přidělí server při `bill.pay` (`number`), offline zobrazené číslo je jen dočasné.

### Kolo 3 — F1: rozdělení položky na díly

`POST /api/terminal/bills/<id>/items/<itemId>/divide` — `{ parts: 2–20, uid? }` → `{ bill, duplicate }` (`terminal.prodavat`, účet musí být otevřený). Jeden řádek (např. čaj za 120 Kč) se rozdělí na N **samostatných řádků** (dílů):
množství každého dílu je **1/N** (na tisíciny, zbytek na prvním dílu: 1 ks na 3 → 0,334 / 0,333 / 0,333), peníze jsou **v haléřích a zbytek je na prvním dílu** (100 Kč na 3 → 33,34 / 33,33 / 33,33), takže součet dílů je vždy přesně původní řádek.
Díl nese `lineAmount` (pevná hrubá částka v Kč před slevou; `radekHalere` ji používá místo cena × množství), `partNo` a `partCount` (pořadí od 1 a počet dílů). Díl 1 zůstává na původním řádku (stejné `id`/`uid`), díly 2..N mají **deterministická uid** (`uidDiluRadku`: podnik + `uid` operace + uid zdroje + pořadí), takže opakování se stejným `uid` nic nezdvojí (`duplicate: true`).
Díly jdou dál **přesunout / rozdělit na jiné účty** přes `move` / `split` (jen celé; díl po kusech nejde, `qty` u dílu se nemění, jinak 400), dělit se dají znovu, platí se zvlášť. Odpis skladu zůstává poměrný: `pos_bill_items.amount` = množství dílu (součet = původní množství). Sleva na položku se počítá z částky dílu.
Dávka: operace `item.divide { billUid|billId, itemUid|itemId, parts, uid? }`. DDL: `terminal_bill_items.line_amount NUMERIC(12,2)`, `part_no`, `part_count`.

### Kolo 3 — F2: víc rozměrů výběru, „od“ ceny, varianty jako dlaždice

Víc rozměrů výběru (velikost × druh čaje × mléko …) = **varianty (velikost) + libovolně mnoho skupin příplatků** (`menu_modifier_groups`, `min`/`max`). Skupina s `min = 1`, `max = 1` je **povinná volba jedné možnosti**; server ji vynucuje při přidání položky (`Chybí povinný výběr (příplatek).`, nejvýš `max`; host z aplikace povinné skupiny nevybírá).
Skupiny u položky mají **pořadí**: `menu_item_modifier_groups.position`, pořadí = pořadí `modifierGroupIds` v `PUT /api/terminal/catalog/items/<id>` (i v `PUT /api/menu`); katalog je vrací v tom pořadí.
`GET /api/terminal/catalog`, položka: nově `fromPrice` (nejnižší možná cena včetně povinných výběrů: nejlevnější varianta + `min` nejlevnějších příplatků z každé povinné skupiny; čistá funkce `cenaOd`), `needsChoice` (varianta nebo povinná skupina → před přidáním se musí vybírat), `variantsAsTiles` (varianty zobrazit jako samostatné dlaždice; nastaví `PUT .../catalog/items/<id>` `{ variantsAsTiles }`), a u každé skupiny `required` (`min ≥ 1`). `price` a `priceFrom` zůstávají beze změny (zpětná kompatibilita). Dlaždice ukáže „od `fromPrice`“, když `needsChoice` a `fromPrice` je vyšší než cena jedné možnosti, resp. vždy při `priceFrom`.
Řádek účtu u víc výběrů nese všechny zvolené příplatky v `modifiers` (`item add`: `variantId?`, `modifierIds: [...]`). DDL: `menu_items.variants_as_tiles`, `menu_item_modifier_groups.position`.

### Kolo 3 — F3: dýško přepsáním částky

`POST /api/terminal/bills/<id>/pay` navíc přijme **`received`** = kolik host dal celkem **včetně dýška** (obsluha v platbě přepíše „K úhradě“). Server spočítá **dýško = `received` − k úhradě** (k úhradě = hotovost po zaokrouhlení + QR část; vždy ≥ 0, méně → 400 „Přijatá částka nestačí.“) a uloží ho do `tip` (hotově i QR, `tips` v `pos_bills`). Při `received` se `tip` a `tendered` v těle ignorují; `tendered` se uloží jako hotovost celkem (`change` je 0, host dal přesně). Staré pole (`tip`, `tendered`) fungují beze změny.
- `cash`: `received` je hotovost (k úhradě = zaokrouhlená hotovost). `qr`: `received` je částka v QR (k úhradě = účet). `mixed`: `received` = hotově + QR dohromady, dýško jde do hotovosti jako dosud.
- `GET /api/terminal/bills/<id>/qr?amount=<částka>` — QR se vygeneruje přesně na `amount` (včetně dýška; menší než k úhradě → 400); `?qr=` + `amount` u smíšené platby dá QR částku `amount`. Odpověď `json` nese `amount` skutečně zakódované částky.
- **EET**: `celk_trzba` zůstává bez dýška (`bill.total`), viz EET 2.0 a `docs/EET2.md`; dýško se do evidence tržby nikdy nepřičítá.
- Dávka: `bill.pay` smí nést `received`.

### Kolo 3 — F4: bony, chody a stanice (KDS)

**Datový model.** `terminal_stations (id, team_id, name, kind 'bar'|'kitchen'|null, position, active)` — výchozí „Bar“ a „Kuchyň“ se založí při prvním čtení (`GET /stations`, `GET /state`). Přiřazení sekce menu → stanice: `menu_sections.terminal_station_id` (NULL = výchozí podle názvu sekce: jídlo, dezert, polévka, hlavní … → kuchyň, ostatní → bar; čistá funkce `vychoziDruhStanice`); nevypnutá nastavená stanice vyhrává (`ucinnaStanice`). Položka bez položky v menu (volná) jde na první stanici.
`terminal_bill_items.course TEXT` (`'1' | '2' | '3' | 'takeaway'`, `null` = bez chodu = 1.), `sent_at` (už existoval) = kdy se položka odeslala. `terminal_bons (id, bill_id, station_id, course, sent_at, sent_by, done_at, done_by)` a `terminal_bon_items (bon_id, item_id, name, qty, modifiers, note, voided)` (kopie řádku v okamžiku odeslání).

| Požadavek | Tělo → odpověď |
|---|---|
| `POST /api/terminal/bills/<id>/items` | navíc `course?` (`1`/`2`/`3`/`takeaway`); `PATCH .../items/<itemId>` `{ course }` změní chod (jen neodeslané položce, jinak 409). Chod na řádku účtu: `items[].course`. |
| `POST /api/terminal/bills/<id>/send` | `{ course? }` → `{ bill, bons, sent }` (`terminal.prodavat`). Bez `course` se pošle 1. chod + položky bez chodu + „s sebou“; `2` / `3` pošle čekající chod později; `all` vše. Vznikne **jeden bon na stanici a chod**. Jeden SQL příkaz (odeslání je atomické a idempotentní: odeslaná položka se podruhé neodešle, opakování vrátí `sent: 0`). Dávka: `bill.send { billUid|billId, course? }`. |
| `GET /api/terminal/bills/<id>` | položka nese `sentAt` a `bon: { id, stationId, stationName, done } \| null` (stav „odesláno / hotovo“). Snížení množství odeslané položky se na bonu neprojeví (bon je kopie), storno položky ano (`voided`). |
| `GET /api/terminal/stations` | `{ stations: [{ id, name, kind, position, active }], sections: [{ id, title, boardId, stationId, effectiveStationId }] }` (`terminal.prodavat` nebo `terminal.stanice`). |
| `PUT /api/terminal/stations` | `{ stations?: [{ id?, name, kind?, active? }] (pořadí = pořadí v poli, nepřišlé stanice se smažou, nebo vypnou, mají-li bony), sections?: { "<sectionId>": stationId \| null } }` → jako GET (`terminal.nastavit`, tarif Pro). |
| `GET /api/terminal/station/<id>/bons?status=pending\|done\|all&since=<ISO>` | **Obrazovka stanice (KDS)**, `terminal.stanice`: `{ station, bons: [{ id, billId, billName, tableId, tableName, waiter, stationId, course, sentAt, doneAt, doneBy, cancelled, items: [{ id, itemId, name, qty, modifiers, note, voided }] }], serverTime, pending }`. `pending` (výchozí) = nehotové (bony se všemi položkami stornovanými, `cancelled`, v něm nejsou), `done` = hotové za posledních 8 h, `all`. **Polling:** další dotaz s `since = serverTime` vrátí jen bony, které vznikly nebo se změnily (odškrtnutí / vrácení). Bony starší než 3 dny se nevrací. |
| `PATCH /api/terminal/bons/<id>` | `{ done: boolean }` → `{ bon }`, `terminal.stanice`; `done: false` vrátí bon do fronty, opakování nic nemění. |

`GET /api/terminal/state` navíc nese `stations: [{ id, name, kind }]` (aktivní) a `can.station`. **Oprávnění `terminal.stanice`** („Obrazovka stanice (bar, kuchyň)“): je v bílé listině kiosku (`KIOSK_BILA_LISTINA`), v systémových rolích Majitel / Vedení, Provozní, Barista a Kiosk. Tisk bonu: tlačítko na každém bonu na obrazovce stanice a volitelná nabídka po odeslání (F10).

### Kolo 3 — F5: místnosti, plán stolů, spojení stolů, hosté a obsluha

**Datový model.** `terminal_rooms (id, team_id, name, position, plan JSONB)` (volitelný vlastní půdorys místnosti, stejný tvar jako `lib/floorplan.ts`); `client_tables` navíc `room_id`, `terminal_form` (`round`|`square`|`rect`; starší `map_shape` `circle`|`rect` zůstává pro veřejný půdorys a hostovské menu, při uložení z editoru Terminálu se přepíše podle tvaru), velikost `map_w`/`map_h`, `map_rot` (0–359), `seats`. `terminal_bill_tables (bill_id, table_id)` = přidružené stoly účtu (spojené stoly); hlavní stůl je `terminal_bills.table_id`. `terminal_bills.guests` (počet hostů 0–99), `terminal_bills.waiter_id` (obsluha účtu = člen podniku; bez něj platí ten, kdo účet otevřel).

- `GET /api/terminal/state`: `rooms: [{ id, name, position }]`; každý stůl nově `roomId`, `form` (`round`|`square`|`rect`) vedle dosavadního `shape` (`circle`|`rect`, **zůstává kvůli dnešnímu tabletu**), `mapW`/`mapH`/`rot`, `seats`. Účet, který obsazuje víc stolů, se počítá u **každého** z nich (`bills`, `total`, `since`). Otevřený účet (`bills[]`) nese `guests`, `waiterId`, `waiterName`, `tableIds`. `can.floorplan` = jednající má `stoly.upravit`.
- **Účet (`bill`)** navíc: `guests`, `waiterId`, `waiterName`, `tableIds` (hlavní stůl první), `tableNames`.
- `POST /api/terminal/bills` navíc `guests?`, `waiterId?`. `PATCH /api/terminal/bills/<id>`: `guests` (0–99 nebo `null`), `waiterId` (člen podniku nebo `null`), `tableIds: [..]` = **spojení stolů** (první je hlavní; stoly musí patřit podniku a nesmí mít jiný otevřený účet, jinak 409; prázdné pole stoly odpojí; přesun `tableId` spojení zruší). Audit `terminal.spojeni_stolu`.
- **Editor plánu**: `GET /api/terminal/floorplan` → `{ rooms: [{ id, name, position, plan }], tables: [{ id, name, seats, roomId, form, mapX, mapY, mapW, mapH, rot, active }] }` (`terminal.prodavat` nebo `stoly.upravit`; i vypnuté stoly). `PUT /api/terminal/floorplan` — **hromadné uložení** (`stoly.upravit`, tarif Pro): `{ rooms?: [{ id?, key?, name, plan? }], tables?: [{ id?, name, seats, roomId?, roomKey?, form, x, y, w, h, rot, active? }] }`. Místnosti se řadí podle pořadí v poli, chybějící se smažou (jejich stoly zůstanou bez místnosti), `key` u nové místnosti dovolí odkázat se na ni ze stolu (`roomKey`). Stoly se **nemažou, jen vypínají** (`active: false`), nový stůl dostane tajný kód pro QR. Souřadnice `x`/`y` jsou středy v % plánu (2–98), `w`/`h` 4–60 %, `rot` 0–359, `seats` 1–40. Odpověď: totéž co GET + `saved: { rooms, tables }`.

### Kolo 3 — F6: oblíbené, nejprodávanější dnes, obrázek položky

`menu_items.favorite BOOLEAN`, `menu_items.image_url TEXT`. `GET /api/terminal/catalog` navíc:
- položka: `favorite`, `imageUrl` (soubor nahraný do aplikace `/api/upload/<id>` / `/api/client/img/<id>`, nebo https adresa; jiné se při uložení zahodí → `null`);
- `favorites: number[]` — id oblíbených položek v pořadí menu (lišta „Oblíbené“);
- `topToday: [{ id, qty }]` — 12 nejprodávanějších dnešního obchodního dne (den končí v 6:00) podle kusů na účtech Terminálu (otevřené i zaplacené, bez storna; jen položky, které katalog vrací). Lišta „Nejprodávanější dnes“ je první kategorie; UI si položky dohledá podle `id` v `sections`.
- Nastavení: `PATCH /api/terminal/catalog/items/<id>` `{ favorite: boolean }` (hvězdička, stačí `terminal.prodavat`); `PUT /api/terminal/catalog/items/<id>` (i `PUT /api/menu`) `{ favorite?, imageUrl? }` s `menu.upravit`. Obrázek se nahraje stávajícím `POST /api/upload` (vrátí `url`), ten se pak pošle jako `imageUrl`.

### Kolo 3 — F7: historie, znovu otevřít, sloučení, X/Z report, způsoby platby

**Způsoby platby.** `teams.terminal_pay_methods JSONB` = `[{ key, label, enabled }]` pro `cash` (hotově, vždy zapnuté), `qr` (QR Platba, ve výchozím stavu zapnuté), `voucher` (stravenky), `transfer` (převodem), `other` (jiné); vlastní název (`label`, 24 znaků). `GET|PUT /api/terminal/settings` nese `payMethods` (`terminal.nastavit`, `PUT` přijme seznam a doplní chybějící klíče); `GET /api/terminal/state` → `settings.payMethods: [{ key, label }]` (jen zapnuté, pro platební obrazovku).
`POST /api/terminal/bills/<id>/pay` navíc **`payments: [{ method, amount }]`** — libovolná kombinace způsobů, nahrazuje `method`/`qr`/`cash`/`tip`/`received` (staré tělo funguje beze změny). `amount` je to, co podnik z daného způsobu **přijme**; **přebytek nad účtem je dýško** (jako F3). Pravidla (čistá funkce `spocitejPlatby`): nehotové částky se odečtou od účtu a **jen zbytek se platí hotově a zaokrouhluje**; nehotový přebytek (QR s dýškem, stravenky nad účet) se strhne z posledního nehotového řádku a stává se dýškem; hotovost při už pokrytém účtu → 400; málo → 400 „Přijatá částka nestačí.“; nezapnutý způsob → 400. Volitelné `tendered` (hotovost předaná hostem) jen pro výpočet `change`.
Zápis: `terminal_bills.method` = jediný použitý způsob, jinak `mixed`; `terminal_bills.payments` = rozpis za účet bez dýška (`bill.payments`, např. `{ cash: 100, voucher: 87 }`; u starších účtů dopočtený z hotovosti a QR); `cash_amount` / `qr_amount` zůstávají. **`pos_bills`**: `cash` = hotovost, `other` = všechny nehotové způsoby dohromady, `other_methods` = rozpis `{ qr?, voucher?, transfer?, other? }` (hotově → `cash`; QR, převodem a stravenky → `other` / `other_methods`), `tips` dýško. Vrácení zrcadlí stejný rozpis se záporným znaménkem.
**Uzávěrka (`GET /api/pos/summary`, zdroj `terminal`)**: `other` a `qr` zůstávají **nehotově celkem** (kolonka „QR Platba“ v uzávěrce, aby součet seděl), nově `methods: { qr, voucher, transfer, other }` (součet = `other`).

**Historie.** `GET /api/terminal/bills?status=paid&day=YYYY-MM-DD&q=&refunded=1&limit=` → `{ day, bills, count, total }` — zaplacené a vrácené účty obchodního dne (nejnovější první, bez položek, s `itemCount`; `total` jen z nevrácených). `q` hledá v čísle účtenky (celé číslo), částce (`120` / `120,50`), jménu účtu, názvu stolu a názvech položek (bez ohledu na velikost písmen); `refunded=1` jen vrácené. Detail: `GET /api/terminal/bills/<id>` → `{ bill, receiptUrl }` (`receiptUrl` = `/u/<token>`, veřejná účtenka). Vrátit: `POST .../refund` (beze změny).
**Znovu otevřít** — `POST /api/terminal/bills/<id>/reopen` `{ uid?, reason? }` → `{ refunded, bill, duplicate }`. Oprávnění `terminal.storno` jednající osoby, jinak 403 `needs_approval` (`akce: 'vraceni'`, schválení vedoucím jako u vrácení). Provede stávající vrácení (záporná účtenka `mgr-r-<id>` v den vrácení a EET storno, `vratUcet`) a založí **nový otevřený účet** (uid odvozené z `uid` operace) s kopií aktivních položek (i dílů, příplatků, slev a chodů), stolu, spojených stolů, hosta, slevy a obsluhy; odeslané položky zůstanou odeslané (kuchyně je znovu nedostane). Opakování se stejným `uid` vrátí stejný nový účet.
**Sloučení** — `POST /api/terminal/bills/<id>/merge` `{ fromBillId | fromBillUid, uid? }` → `{ from, to, duplicate }` (`terminal.presun`, jinak `needs_approval`). Všechny aktivní položky `from` přejdou na `<id>` (stávající přesun po řádcích, idempotentní), `from` zanikne. Sleva na celý účet zdrojového účtu se nepřenáší (slevy na položkách ano).

**X report** — `GET /api/terminal/reports/x?day=` (`terminal.pokladna`, nic nezapisuje) → `{ report, shiftNumber }`, `report`: `{ day, from, to, bills, total, average, cash, nonCash, methods: { qr, voucher, transfer, other }, tips, tipsCash, tipsNonCash, discounts, rounding, refunds: { count, total }, voids: { items: { count, total }, bills }, moves: { in, out }, expectedCash, open: { count, total } }`. Směna = obchodní den (do 6:00), nebo jeho část od posledního Z reportu; čísla jsou z `pos_bills` (stejná jako uzávěrka), vratky snižují tržbu a nezvyšují počet účtů, dýško jde k způsobu, kde bylo víc peněz z účtenky (jako v uzávěrce).
**Z report** — `POST /api/terminal/reports/z` `{ day?, uid?, note?, countedCash?, force? }` → `{ shift: { id, number, day, closedAt, closedBy, note, countedCash }, report, closing: { date, summaryUrl, prefill: { cashRevenue, cardRevenue, tips, tipsCard } }, duplicate }`. Uzavře směnu (`terminal_shifts`, souvislé `number` podniku, idempotence podle `uid`) a další X report počítá od teď. Nezaplacené účty bez `force: true` → 409 `open_bills`. `closing` je odkaz na předvyplnění uzávěrky (Kasa): `summaryUrl` = `/api/pos/summary?date=` (celý den), `prefill` = hodnoty kolonek podle této směny (`hodnotyTrzeb`). `GET /api/terminal/reports/z?day=` → `{ shifts }` uzavřené směny dne.

### Kolo 4 — F8: rozdělení účtu na platbě

Na platební obrazovce (`PlatbaObrazovka.tsx`) jde u účtu s víc než jednou položkou zaškrtnout jednotlivé řádky (checkbox u názvu, „Vybrat vše“ / „Zrušit výběr“ v hlavičce); nad klávesnicí se ukazuje počet a mezisoučet vybraného (`soucetVybranych`, `lib/terminalUcet.ts` — stornované řádky se nepočítají). Beze změny zůstává **„Dokončit platbu“**: bez výběru platí celý účet jako dřív (to je „Zaplatit vše“ — žádné samostatné tlačítko navíc), s výběrem rovnou platí účet, který zbude po vyčlenění.

Tlačítko **„Zaplatit vybrané“** (vedle „Dokončit platbu“, jen s neprázdným a neúplným výběrem) zavolá `TerminalStore.split()` (`lib/terminalStore.ts`): vybrané `itemUids` se přes `POST /api/terminal/bills/<id>/split` vyčlení do nového účtu u téhož stolu (`terminal.presun` jednající osoby — na Terminálu ho má automaticky každý, kdo smí prodávat, viz „Oprávnění“), obrazovka platby se přepne na tenhle dílčí účet (`aktivniUid`) a vstup částky se vynuluje. Zaplatí se jím běžným tokem (hotově, QR, kombinace) přes stávající `/pay`; zbytek položek zůstává na původním účtu otevřený a jde zaplatit (celý nebo zase po částech) stejnou cestou znovu. Je-li vybrané úplně vše, rozdělení se přeskočí (vedlo by jen ke kopii celého účtu) a platí se rovnou přes „Dokončit platbu“. Bez spojení `split()` zařadí stejnou operaci `bill.split` do fronty jako přesun z obrazovky účtu — dílčí účet je k zaplacení hned, server frontu dorovná. Test čisté aritmetiky: `scripts/testy/terminal-rozdeleni-platby.ts`.

### Kolo 4 — F9: Terminál z mobilu zaměstnance (a vedení) během směny

Nárok má (kolo 5) **každý zaměstnanec na směně**, žádné zvláštní oprávnění se už nekontroluje — tlačítko „Terminál“ je normální dlaždice v hotbaru (`lib/navigace.ts`, `VYCHOZI_NAV.zamestnanec`, i v doku) a vede na `/employee/terminal`. Kolo 6 (Martin 2026-12-23) přidává tutéž dlaždici i do `VYCHOZI_NAV.vedeni` (sekce „Kasa & sklad“, mimo dok) s vlastní route `/employer/terminal` — stejná pravidla, stejný zámek, jen jiný návrat (`/employer/overview`). Dlaždice je vidět **i mimo směnu** (u obou rolí) — nikdy úplně nezmizí, mimo směnu se jen zamkne.

Kdo je právě odpíchnutý na směnu (`time_entries`, bez `clock_out`), dostane **tutéž obrazovku Terminálu jako tablet podniku** — stejná data, stejné API, sdílené stoly a účty (synchronizace přes `lib/terminalStore.ts` podle `teamId`, žádný nový mechanismus). Rozhoduje čistá funkce `rozhodniSmi` (`lib/terminalMobilPravidla.ts`, test `scripts/testy/terminal-mobil.ts`) ze dvou podmínek, se kterými vstup zjišťuje I/O obálka `smiNaTerminalMobil` (`lib/terminalMobil.ts`, role-neutrální od kola 6):

1. je právě na směně,
2. podnik má Terminál zapnutý jako zdroj tržeb (jinak by se tržby počítaly dvakrát).

Chybí-li některá z nich, `app/employee/terminal/page.tsx` (a obdobně `app/employer/terminal/page.tsx`) to neschová za tiché přesměrování — dlaždice v hotbaru nezmizí, ale stránka ukáže zámek na kresleném náhledu plánu stolů s přesným důvodem („Nejsi na směně“ / „Terminál není zapnutý“) a odkaz zpátky na směny/přehled. Chyba při zjišťování kteréhokoli vstupu (DB, zdroj tržeb) se chová jako „ne“ — nikdy se nepovolí naslibo. `EmployeeLayout` a `EmployerLayout` dlaždici `terminal` neschovávají za žádné oprávnění (není v `KLICE_POHLEDU`) a klik na ni přesměruje skutečnou navigací (`router.push`) místo přepnutí SPA pohledu — Terminál běží mimo dok a boční panel.

`KioskApp` dostane navíc `mobile` a interně `soloId` (id přihlášeného zaměstnance): `KioskShiftProvider` pak zúží rozpis směny jen na jeho vlastní řádek, takže se nikdy neukáže volič „kdo teď stojí u tabletu“ — na sdíleném tabletu jde bez PINu přepnout na kohokoli na směně, což by z osobního telefonu udělalo nástroj na zaúčtování akcí pod cizím jménem. Data, API a pravidla prodeje jsou stejná jako na tabletu; rozvržení je pro telefon vlastní (viz níž).

Zámek (`components/kiosk/terminal/ZamekTerminalu.tsx`) má kreslený rozmazaný plán stolů, takže mimo směnu nenačítá žádná data podniku. Stejný zámek (`MimoSmenuNaMobilu`) se ukáže, když směna skončí při otevřeném Terminálu.

**Rozvržení na telefonu** (pod 640 px, `max-sm:`; pod 360 px zmenšené přes `max-[359px]:`):

- Otevře se rovnou plán stolů. Hlavička je jeden řádek: zpět do aplikace, název, jméno. Záložky tabletu (Směna, Úkoly, Sklad…) tu nejsou, tytéž věci má člověk v aplikaci.
- Spodní lišta: obrazovky vedle sebe s ikonou a štítkem, „Nový účet“ jako limetkové kolečko u palce.
- Účet má dva pohledy, **nabídku** a **účet**. Přepíná je tlačítko s částkou ve spodní liště, Odeslat a Zaplatit zůstávají vidět v obou.
- Placení je jeden sloupec; klávesnice se otevře až klepnutím na částku. Po výběru položek je limetkové „Zaplatit vybrané“.
- Systémové Zpět vrací po jedné obrazovce (okno → účet → nabídka → plán → aplikace): `useKrokZpet` v `lib/useModal.ts`, jeden záznam v historii, dokud je člověk hlouběji než na plánu.

Ukázka bez databáze: `/demo?scena=terminal&mobil=1`. Sonda `terminal-telefon` měří 390 × 844, 320 × 568 a němčinu na 320 px (viditelnost Zaplatit, cíle ≥ 44 px, přetékání textu, krok zpět, platbu vybraných položek).

### Kolo štafety 3 — F10: tisk účtenek a bonů, účtenka e-mailem

**Jak se tiskne.** Přes prohlížeč (`window.print`) s tiskovým stylem podle papíru. Obsah i styl skládá čistý modul `lib/terminalTisk.ts` (test `scripts/testy/terminal-tisk.ts`), na tiskárnu ho pošle `lib/terminalTiskOkno.ts`:
výtisk se vloží do živé stránky do prvku `#mgr-tisk` (na obrazovce mimo plochu), pro tisk se zbytek stránky schová (`@media print`) a zavolá se `window.print()` téže stránky.
Ne vyskakovací okno jako `lib/printDoc.ts`: Terminál běží na tabletu a telefonu jako nainstalovaná aplikace, kde `window.open` okno nepustí, a páska potřebuje stránku vysokou přesně jako obsah.
Před tiskem se proto výtisk změří a `@page` dostane `size: <šířka>mm <výška obsahu + 4>mm; margin: 0` (PDF má jednu stránku, pokladní tiskárna nevysouvá prázdný papír). V nativním obalu (`ManageroApp/…`), kde `window.print()` nedělá nic,
jde dokument do sdílecího listu jako soubor HTML (stejně jako `openPrint`). Když zařízení tisknout neumí, obrazovka to řekne hláškou.

**Papír.** `teams.receipt_width TEXT` (`'80'` | `'58'` | `'a5'` | `'a4'`, `NULL` = 80 mm), volí se v Nastavení › Pokladna › „Papír pro tisk účtenek a bonů“ (`GET|PUT /api/terminal/settings` → `receiptWidth`, neznámá hodnota 400; audit `terminal.tisk_nastaveni`).
Páska 80 mm tiskne 72 mm (okraj 4 mm, písmo 10 pt), páska 58 mm 48 mm (okraj 5 mm, písmo 8,5 pt); A5 a A4 mají formát papíru s okrajem 12 / 15 mm a účtenku ve sloupci nejvýš 120 mm.
Černobíle: žádné pozadí ani šedá, důraz nese velikost, tučnost a čára; stav („Účet byl vrácen“, „STORNO“) je vždy slovem. Dlouhý název se láme (`overflow-wrap: anywhere`), částka vpravo nikdy.
Tablet šířku zná ze `state.settings.receiptWidth`, veřejná účtenka z `receipt.tisk.sirka`.
Na 58mm pásku se tabulka DPH se čtyřmi částkami nevejde: úzká páska má tytéž údaje pod sebou (Základ / DPH / Celkem po sazbách) a číslo účtenky s datem na dvou řádcích.
Třídy výtisku žijí jen pod `.mgr-tisk` a nesmí se jmenovat jako třídy aplikace: výtisk je vložený do živé stránky a `.list` z `globals.css` mu kreslilo mezi řádky šedé linky (obal se proto jmenuje `.arch`; hlídá sonda).
Výchozí názvy způsobů platby (Hotově, QR Platba…) se na výtisku a v e-mailu překládají do jazyka výtisku; název, který si podnik přepsal, zůstává, jak ho napsal.
Sonda `scripts/sondy/terminal-tisk.mjs` projde tisk účtenky a bonu (80 i 58 mm), e-mail, Vrátit zpět a Historii na tabletu a telefonu 390 a 320; se `SONDY_SNIMKY` uloží i PDF.

**Účtenka** (`uctenkaTelo`): název a údaje podniku (adresa, IČO, DIČ), „Účet byl vrácen“ u vrácené, číslo účtenky a datum s časem **v časové zóně podniku** (`teams.timezone`, pole `pasmo`; neplatné pásmo = pražské), stůl,
položky (množství, název s variantou, příplatky, cena za kus u víc kusů, sleva na položku v %, díl `1/N`), mezisoučet / sleva / zaokrouhlení / dýško (jen když nejsou nulové), celkem,
způsob platby (jeden = název; kombinace = řádky s částkami; vlastní názvy způsobů z nastavení podniku), přijatá a vrácená hotovost, rozpis DPH po sazbách u plátce (jinak „Neplátce DPH“),
**EET jen u potvrzené tržby** (`eet_records.state = 'sent'`: věta, provozovna, pokladna, POK; POK z playgroundu `-ff` = „zkušební režim“; vrácená účtenka EET netiskne) a patička podniku.
Poznámky k položkám se na účtenku netisknou (jména, alergie). Data jsou `GET /api/u/<token>` (rozšířený tvar výš).

- **Terminál, po zaplacení** (`UctenkaObrazovka`): tlačítko „Vytisknout“ (i v náhledu účtenky). Platba, která čeká ve frontě bez internetu, se vytiskne z dat tabletu (`uctenkaZUctu`): bez IČO, adresy a EET a s větou „Číslo účtenky přidělí server“.
- **Historie** (detail účtu): „Vytisknout“ v patičce okna.
- **Stránka `/u/<token>`**: „Vytisknout nebo uložit jako PDF“ tiskne stejný výtisk ve stejné šířce; je připravený od načtení, takže stejně dopadne i tisk z nabídky prohlížeče.

**Bon** (`bonyTelo`): stůl (jinak jméno účtu, jinak `#číslo`) velkým písmem, čas odeslání, stanice a chod, obsluha a datum, položky `2× Název` velkým písmem, příplatky, **poznámka v rámečku**, stornovaná položka přeškrtnutá se slovem STORNO.
Víc bonů najednou (po odeslání na bar i do kuchyně) je jeden pás s čárou k odtržení. Tiskne se ve stejné šířce jako účtenka.

- **Obrazovka stanice**: tlačítko s tiskárnou na každém bonu (fronta i hotové).
- **Po odeslání objednávky** (volitelné): `teams.terminal_bon_print BOOLEAN DEFAULT FALSE`, Nastavení › Pokladna › „Po odeslání objednávky nabídnout tisk bonu“ (`bonPrint` v `settings` i `state.settings`).
  Po „Odeslat“ se nad spodní lištou účtu na 12 s objeví „Odesláno: 1. chod · Vytisknout bon“ (místo běžné hlášky). Bon se skládá z právě odeslaných řádků: po potvrzení serverem jeden na stanici
  (`items[].bon.stationName`), bez internetu jeden společný bez názvu stanice. Nic se netiskne samo.

**Účtenka e-mailem.** `POST /api/terminal/bills/<id|uid>/email` — `{ email, actingAs? }` → `{ sent: true, to: 'j•••@domena.cz' }` (`terminal.prodavat`, tarif Pro; účet musí být zaplacený nebo vrácený a mít odkaz, jinak 409).
E-mail je **v jazyce podniku** (`teams.default_lang`, věty ze slovníku `kiosk`), odesílá `lib/email.ts` (`sendUctenkaEmail`, Resend; odesílatel „Managero — <podnik>“), obsah skládá `lib/terminalEmail.ts`:
poděkování, číslo a čas, položky se součtem a způsobem platby, tlačítko na `/u/<token>` a patička podniku. Pole pro e-mail a „Poslat“ je na obrazovce po zaplacení a v detailu účtu v Historii.

- **Ochrana proti zneužití** (`lib/rateLimit.ts`): nejvýš **3 odeslání na účtenku za 24 h** (`uct-mail:b:<podnik>:<účet>`) a **60 za hodinu na podnik** (`uct-mail:t:<podnik>`); překročení 429 `code: 'limit'`.
- **Bez nastaveného odesílání** (chybí `RESEND_API_KEY`): 503 `code: 'email_off'` s větou „Odesílání e-mailů není nastavené. Ukaž hostovi QR kód účtenky.“ — nikdy „odesláno“; pokus z limitu se nespotřebuje.
  Když odeslání odmítne služba: 502 `code: 'send_failed'`. Bez internetu tablet nic nefrontuje a řekne, že to půjde z Historie.
- **Co se děje s adresou hosta:** přijde v těle požadavku, předá se odesílací službě (Resend) a zahodí se. **K účtu, hostovi ani nikam jinam do databáze se neukládá** a klíče limitů ji neobsahují.
  V auditu (`terminal.uctenka_email`, i neúspěšný pokus) je jen zamaskovaná (`j•••@seznam.cz`). Adresa zůstává v záznamech odesílací služby po dobu, kterou určuje Resend; aplikace ji odtud nečte.
  E-mail to hostovi říká poslední větou. Ukázka (`/demo`) nic neposílá: odpověď nese `demo: true` a obrazovka to napíše.

**Drobnosti kola (nálezy testera).** N42: dlaždice stolu „Chce platit“ má na limetce vždy inkoustový text (`on-accent`), i v tmavém motivu. N53: po potvrzení přesunu, rozdělení a odebrání plocha Terminálu pohltí **jen to jedno klepnutí prstem**, které přijde do 450 ms a do 48 px od místa, kde se okno zavřelo
(`ztlumKlepnuti`, `jeDruheKlepnuti`) — druhé klepnutí z dvojitého klepnutí tedy nepropadne na tlačítko pod oknem, ale rychlé klepnutí jinam (další položka) se neztratí; zavření klávesnicí nepohlcuje nic. N54: odebrání **už odeslané** položky nemá potvrzení navíc.
Storno odejde na server **hned** (stanice ho vidí okamžitě, zavření prohlížeče nic nezmění) a 6 s visí pruh „Odebráno: … · Vrátit zpět“; vrácení pošle `item.update` s `void: false` — server položku obnoví, jen dokud je účet otevřený a storno není starší než 2 minuty
(audit `terminal.storno_zpet`, řádky bonu se vrátí mezi platné), jinak odpoví 409 „Odebrání už nejde vrátit. Přidej položku znovu.“
N55: pás tabletu „Bez internetu — píchnutí se uloží…“ se v Terminálu schová, když žádné píchnutí nečeká; o výpadku tam mluví pruh Terminálu („účty se odešlou po připojení“). D1: v ukázce vede „zpět do aplikace“ i tlačítko zámku zpět do ukázky, ne na `/login`.

### Napojení na zbytek aplikace

- **Zdroj tržeb**: `lib/zdrojTrzeb.ts` (`zdrojTrzeb`, `pripojeniTrzeb`); pro `terminal` se Storyous synchronizace (cron, tick, webhook, ruční) přeskočí, odpis skladu se dožene,
  `mirrorCovers` je vždy pravda. Konzumenti: `/api/pos/{summary,daily,insights,margins}`, digest, uzávěrka, export pro účetní.
- **Uzávěrka (Kasa)**: tržby z Terminálu tečou do uzávěrky samy (`lib/uzaverkaTerminal.ts`, čisté funkce, test `scripts/testy/terminal-uzaverka.ts`).
  - `GET /api/pos/summary?date=` pro `zdroj = terminal` vrací `{ connected: true, source: 'terminal', date, bills, total, cash, card: 0, other, qr, tips, tipsCash, tipsQr, tipsCard, tipsOther: 0, discounts, refundCount, refundTotal, openBills, openTotal, moves: [{ uid, kind: 'in'|'out', amount, note, at, by }], eet: { pending } | null }`.
    `other` = `qr` (QR Platba je „nehotová“ tržba), `tipsCard` = `tipsQr` (spropitné placené QR se v uzávěrce vede jako nehotové), `tipsCash` = zbytek. `openBills` / `openTotal` jsou nezaplacené účty právě teď, `eet` je jen při aktivním EET.
    Pro partnera (Storyous) zůstává odpověď beze změny (bez `source`); `daySummaryFor` je čte ze zrcadla `pos_bills` jako dřív.
  - **Formulář** (`components/employee/CashClosing.tsx`): při načtení se samo vyplní hotově, QR Platba, spropitné (QR spropitné = „Z toho QR Platbou“) a hotovostní pohyby dne přibudou do „Pohybů v kase“ (vklad → vklad do kasy, výběr → odloženo ven, štítek „Z Terminálu“). Pohyb nese `uid` z `terminal_cash_moves` a `src: 'terminal'` (`normalizeMovements` je drží), takže se při znovunačtení, obnově rozepsané uzávěrky ani změně dne nepřidá dvakrát. Když už formulář obsahuje vlastní čísla (rozepsaná nebo obnovená uzávěrka), nepřepíše se: ukáže se banner „Z Terminálu: … — Použít“.
  - Kolonka nehotové tržby se v uzávěrce, souhrnu kroku, nápovědě k rozdílu i ve schvalování (`/api/closings/[id]` vrací `zdroj`, detail uzávěrky v Přehledu) jmenuje **QR Platba**; u partnera zůstává Karta. Při schvalování se QR z `pos_bills` porovná s `card_revenue` uzávěrky (`naQrPorovnani`), aby nevznikl falešný rozdíl.
  - **Varování**: nezaplacené účty (`Na Terminálu jsou 2 nezaplacené účty`, na tabletu s tlačítkem „Otevřít Terminál“) a EET se záznamy čekajícími na odeslání.
  - Tablet: v Pokladně tlačítko „Uzavřít den → Uzávěrka“ přepne na záložku Uzávěrka.
- **Objednávky hostů** (`client_orders`): po potvrzení obsluhou při `terminal` padnou položky (`source: 'guest'`) na otevřený účet stolu (nebo nový). Host velikost ani povinné příplatky nevybírá: bez volby se účtuje cena z menu, kterou viděl; uid řádků jsou odvozená HMAC tajemstvím serveru. Když se na účet dostal aspoň jeden řádek, objednávka je odeslaná (chybějící řádky v poznámce).
- **Odpis skladu** (`runPosSync`) drží pro Terminál zapůjčený zámek po celý běh (`teams.terminal_sync_at`, 120 s, uvolní se na konci).
- **Menu**: `pos_products` se zrcadlí při uložení menu, při změně nastavení a při čtení katalogu (nejvýš 1× za minutu).
- **Demo**: `lib/demo/routy/terminal.ts` odpovídá stejným tvarem na všechny koncové body výše; `/api/pos/summary` vrací terminálový tvar jen ve scéně `terminal` (`demoPosSouhrn`), ostatní scény dál Storyous.
- **EET 2.0**: platba i vrácení se evidují (viz „EET 2.0“); sloupce `terminal_bills.eet_*` se nepoužívají, stav je v `eet_records`.
- **Zatím není**: odpis surovin podle příplatků (příplatek je jen cena); přímý tisk bez dialogu prohlížeče a automatický tisk bonu na tiskárnu stanice (viz „Budoucí kroky“). E-mail s účtenkou a tisk účtenek i bonů jsou hotové (F10).

## Dohánění EET, vratky a více podniků na tabletu

- **Tik EET.** Otevřený Terminál volá `GET /api/eet/tick` (`terminal.prodavat`) nejvýš jednou za 5 minut, jen online a když je EET aktivní a ve frontě čekají tržby (`lib/terminalStore.ts` `eetTik`); cron po 3 hodinách je jen záloha.
- **Vratka evidované tržby** se do fronty EET uloží vždy (s provozovnou a pokladnou původního záznamu), i když se EET mezitím vypnulo nebo se smazal certifikát; odešle se, až to půjde. V Nastavení → Pokladna je při vypnutém EET vidět počet čekajících záznamů.
- **Podnik na tabletu.** Mezipaměť a fronta jsou uložené pod klíčem `managero-terminal-v1:<teamId>`; dávka nese `teamId` a server při neshodě vrátí 409 `team_mismatch`. Cizí fronta se neodešle ani nesmaže, zůstane uložená pod svým podnikem a tablet upozorní.
