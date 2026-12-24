# EET 2.0 (zákon 180/2026 Sb., od 1. 1. 2027)

Odesílání evidovaných tržeb Finanční správě. Kód je v `lib/eet2/`, rozhraní v `app/api/eet/`.
Zdroje: XSD v4.1, WSDL, popis rozhraní v1.2 a oficiální podepsaný vzor požadavku (kopie XSD a vzoru je
v `scripts/testy/data/` a testy proti nim běží). Označení je **EIČ** (ne DIČ).

## Co kde je

| Soubor | Role |
|---|---|
| `lib/eet2/zprava.ts` | Čistě: sestavení `<v4:Trzba>` (atributy doslova z XSD), formát částky a data, kontrola proti vzorům XSD |
| `lib/eet2/podpis.ts` | Načtení `.p12` (node-forge, zvládá 3DES), WS-Security podpis (Exc-C14N, SHA-256, RSA-SHA256, jediná reference na Body), ověření podpisu |
| `lib/eet2/xml.ts` | Malý parser a Exc-C14N bez závislostí (DOCTYPE a cizí entity se odmítají) |
| `lib/eet2/odpoved.ts` | Odpověď → typovaný výsledek (POK, test, varování, chyba, kód 0 = ověřeno, nesrozumitelná) |
| `lib/eet2/klient.ts` | `fetch` na playground / ostrý provoz, timeout, přechodná × trvalá chyba |
| `lib/eet2/planovac.ts` | Čistě: odklady, stav záznamu po pokusu, alarm podle stáří |
| `lib/eet2/fronta.ts` | DB: `zaevidujTrzbu`, `odesliCekajici`, `stavEet`, uložení certifikátu |
| `app/api/eet/certifikat` | GET stav, POST nahrání `.p12` + heslo, DELETE (oprávnění `terminal.nastavit`) |
| `app/api/eet/stav` | Souhrn pro UI (`terminal.nastavit`) |
| `app/api/eet/overeni` | Ověřovací zpráva (`overeni="true"`), nic se neeviduje (`terminal.nastavit`) |
| `app/api/eet/tick` | Doháněcí běh pro otevřené okno Terminálu (`terminal.prodavat`) |
| `app/api/eet/cron` | Doháněcí běh všech podniků (CRON_SECRET) |
| `scripts/eet-playground.mjs` | Ruční zkouška proti playgroundu (ne CI) |

## Pravidla, která kód drží

- **První pokus hned při tržbě** (§16), nikdy se nesbírá do dávek. Timeout online cesty je 2,5 s (zákon: aspoň 2 s).
- **Opakování**: `Data` se ukládají do `eet_records` a při dalším pokusu jsou bajt po bajtu stejná
  (`dat_trzby`, `porad_cis`, částka, EIČ, jednotka, pokladna). Mění se jen `uuid_zpravy`, `dat_odesl`
  a `prvni_zaslani=false`. Server duplicitu pozná a nepočítá dvakrát, takže opakovat je bezpečné i po ztraceném potvrzení.
- **Lhůta 48 h** (§20) se počítá od okamžiku tržby. Alarm: upozornění od 12 h, **poplach nad 40 h** (`alarm.uroven`).
  Záznam se nikdy nevzdává: přechodná chyba se zkouší po 1, 2, 5, 10, 20 a pak po 30 min, trvalá chyba
  (špatný podpis, neplatná data) po 6 h, aby se po opravě certifikátu odeslalo samo.
- **Storno / vratka** = nová zpráva se zápornou `celk_trzba`, **novým** `porad_cis` a časem vratky; s původní tržbou se nespojuje.
- **EET je volitelné** (zatím není povinné). Výchozí stav je vypnuto. Evidence je **aktivní** jen když platí všechno: `eetEnabled` + nahraný certifikát
  + platné ID provozovny + zadané ID pokladny (čistá funkce `eetRozhodnuti` v `lib/terminalPravidla.ts`). Dokud to neplatí, `zaevidujTrzbu` vrátí
  `{ stav: 'nenastaveno' }` a **nic neukládá do fronty**: platby i účtenky jedou jako dřív a tržba z doby před dokončením nastavení se zpětně neposílá
  (odeslání po lhůtě 48 h by bylo špatně). Záznamy, které už ve frontě jsou, se dál doženou.
- `zaevidujTrzbu` nikdy nevyhazuje: placení se kvůli EET nesmí zablokovat.
- Soukromý klíč jen na serveru; `.p12` i heslo jsou v DB zašifrované přes `lib/secretBox` (AES-256-GCM).
  Bez šifrovacího klíče se certifikát neuloží.
- Prostředí: podle certifikátu (vydavatel obsahuje „playground“ → playground, jinak ostrý provoz). `EET_PROSTREDI=playground|production` to přepíše.
  POK z playgroundu končí `-ff` a není platný (`test: true`).

## Nastavení podniku

V nastavení Terminálu (`/api/terminal/settings`): `eetEnabled`, `eetProvozovna` (= číslo evidenční jednotky z DIS+,
1 až 9 číslic, nezačíná nulou), `eetPokladna` (= `id_pokl`, 1 až 20 znaků `0-9a-zA-Z.,:;/#-_ `). Certifikát se nahrává přes `/api/eet/certifikat`
(soubor `.p12` z CA EET, heslo má 8 znaků). Certifikát platí 366 dní, obnova 2 až 3 týdny předem (`brzyVyprsi` od 21 dnů).

## Cron

`vercel.json` pouští `/api/eet/cron` každé 3 hodiny (`50 1-22/3 * * *`, tarif Vercel Pro). Je to pojistka: první pokus jde
hned při tržbě a otevřený Terminál dohání přes `GET /api/eet/tick` nejvýš jednou za 5 minut. Častější cron (třeba po 10 minutách)
by celý den držel databázi Neon vzhůru a čerpal její výpočetní limit, i když žádný podnik EET nepoužívá.

## Integrace

### Co musí udělat platba v Terminálu (hotovo: `lib/terminalEet.ts`, rozhodnutí o částce v `docs/TERMINAL.md` „EET 2.0“)

Po úspěšném zaplacení účtu (až po zápisu platby do DB) zavolat:

```ts
import { after } from 'next/server';
import { zaevidujTrzbu } from '@/lib/eet2/fronta';

after(async () => {
  const r = await zaevidujTrzbu(teamId, {
    billRef: `pay:${bill.uid}`,                 // stabilní, podle něj je zápis idempotentní
    porad_cis: `${register}/${number}`.slice(0, 25), // ASCII, 1 až 25 znaků z [0-9a-zA-Z.,:;/#-_ ]
    castka: totalPaid,                          // Kč včetně DPH, co host skutečně zaplatil (po zaokrouhlení hotovosti)
    cas: paidAt,                                // okamžik přijetí platby (u offline účtu čas z tabletu, ne čas doručení)
  });
  // r.stav: 'vypnuto' | 'nenastaveno' | 'sent' | 'pending' | 'error'; nic dalšího se s tím dělat nemusí
});
```

- `after()` (Next 15) nezdržuje odpověď tabletu; funkce se přesto nezabije dřív, než je záznam uložený.
- Funkce je **idempotentní** podle `billRef`: opakované volání (znovu doručená offline dávka, opakovaný požadavek) nic neduplikuje.
- Provozovna a pokladna se berou z nastavení Terminálu; jde je přepsat polem `provozovna` / `pokladna`.
- Co se do EET **nehlásí**: neplacené účty, storno položky před zaplacením, bezhotovostní platby na dálku mimo kasu.
  Hlásí se platba přijatá u kasy (hotovost, karta, QR u stolu). Spropitné se do tržby **nepočítá** (dobrovolný dar, ne protiplnění); Terminál posílá `bill.total` (po zaokrouhlení hotovosti, bez spropitného).
- **Vrácení zaplaceného účtu / storno po zaplacení**: zavolat znovu se **zápornou** částkou,
  `billRef: `refund:${bill.uid}``, **novým** `porad_cis` (např. `S${number}`) a časem vratky. Částečná vratka je stejná věc s menší částkou.
- Změna platby (storno + nový účet) jsou dvě oddělené tržby, každá s vlastním `billRef` a `porad_cis`.
- Offline tablet: účet doručený později se zaeviduje s původním časem platby; zákonná lhůta běží od něj, ne od doručení.

### Co ukázat v rozhraní

1. **Nastavení → Pokladna → EET 2.0 (volitelné)**: přepínač „Chci evidovat tržby (EET)“ (výchozí vypnuto); po zapnutí kontrolní seznam ① certifikát ② ID provozovny ③ ID pokladny ④ ověřovací zpráva (nepovinné) se stavem hotovo / chybí a poznámkou „Evidence zatím neběží — dokonči nastavení“ (data: `aktivni` a `nastaveni: { certifikat, provozovna, pokladna }` z `GET /api/eet/stav`). Zapnutí jde uložit i s neúplným nastavením. Evidenční jednotka a pokladna, nahrání certifikátu (`POST /api/eet/certifikat`, pole `file` a `password`), EIČ a platnost z `GET /api/eet/certifikat`.
   Chybové věty z API jsou česky a jsou přeložené (klíče v `locales/*/api.json`).
2. **Pruh stavu v Terminálu** podle `GET /api/eet/stav`:
   - `prostredi === 'playground'`: trvalý štítek „Testovací režim EET, tržby se neevidují ostře“.
   - Značku v Terminálu ukazuj jen při `aktivni === true`; při vypnutém nebo nedokončeném EET na tabletu nic (nedokončené vidí vedení v nastavení).
   - `certifikat === null` při `zapnuto`: výzva nahrát certifikát (evidence do té doby neběží a nic se neukládá).
   - `cekajici > 0`: „EET: N tržeb čeká na odeslání“ (nejstarší `nejstarsiHodin`), klidně jen malý odznak.
   - `alarm.uroven === 'upozorneni'` (nad 12 h): výrazné upozornění; `'poplach'` (nad 40 h, zbývá `alarm.zbyvaHodin`): červená výstraha, kontaktovat podporu / zkontrolovat připojení a certifikát.
   - `chybnych > 0` s `posledniChyba`: „odeslání vázne, zkontroluj certifikát a číslo evidenční jednotky“.
   - `certifikat.brzyVyprsi` (do 21 dnů) a `certifikat.prosly`: upozornění na obnovu certifikátu v CA EET.
3. Otevřené okno Terminálu má co dvě minuty zavolat `GET /api/eet/tick` (dožene čekající tržby; řeší to i omezení denního cronu na Hobby).
4. **Účtenka**: EET 2.0 netiskne povinně nic. Volitelně lze uložit/ukázat POK (`eet_records.pok`) jako doklad o evidenci; z playgroundu končí `-ff`, tedy neplatný.
   Hotovo v Terminálu (docs/TERMINAL.md, F10): u tržby, kterou Finanční správa potvrdila, tiskne účtenka větu o evidenci, provozovnu, pokladnu a POK; POK z playgroundu je označený jako zkušební režim. Tržba, která ve frontě teprve čeká, na účtence nic nemá.

### Neověřeno a rizika

- Ostrý provoz se zatím nezkoušel (jen playground). Leden 2027 je podle FS pilotní provoz.
- Online timeout 2,5 s je krátký pro studené spojení: první volání z playgroundu trvalo ~2 s (TLS, DNS). Při překročení tržba jen počká ve frontě a odešle se při příštím ticku.
- Podpis odpovědi serveru se neověřuje (v dokumentaci to není povinnost klienta).
- Pro `.p12` z ostré CA (3DES) ověřeno na vzorových souborech z playgroundu a na vlastním souboru s 3DES; ostrý soubor z CA EET zatím není.
- Automatická obnova certifikátu přes API CA EET (JWT) není implementovaná; obnova je ruční a nahrání nového `.p12`.

### Ověřovací zpráva

`POST /api/eet/overeni` (`terminal.nastavit`, tarif Pro) pošle zprávu s `overeni="true"` a nulovou tržbou (`porad_cis: OVERENI`): Finanční správa zkontroluje podpis, EIČ a evidenční jednotku, ale nic neeviduje a nevrací POK
(kód 0 = v pořádku). Do fronty se nic neukládá. Odpověď `{ stav: 'ok' | 'chyba' | 'bez_certifikatu' | 'bez_nastaveni', varovani?, duvod?, prostredi? }`. V nastavení Pokladny je to tlačítko „Odeslat ověřovací zprávu“.
