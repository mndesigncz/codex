// EET 2.0 (lib/eet2): sestavení zprávy proti pravidlům XSD, podpis WS-Security (struktura i platnost
// oficiálního vzoru), zpracování odpovědi, klasifikace chyb a plánování fronty. Bez sítě a bez databáze.
import { readFileSync } from 'node:fs';
import forge from 'node-forge';
import type { Testy } from './_testy.ts';
import { parseXml, najdiHluboko, potomci, excC14n } from '../../lib/eet2/xml.ts';
import {
  castkaEet, datumEet, sestavData, trzbaXml, hlavickaPokusu, zkontrolujData, ChybaZpravy, RE_UUID, MAX_ZPRAVA_BAJTU,
} from '../../lib/eet2/zprava.ts';
import { nactiP12, podepisZpravu, overPodpis, ChybaCertifikatu } from '../../lib/eet2/podpis.ts';
import { zpracujOdpoved, jeChybaPrechodna, jePokZPlaygroundu } from '../../lib/eet2/odpoved.ts';
import { vyhodnot, odesliZpravu, zvolProstredi, ADRESY } from '../../lib/eet2/klient.ts';
import { odkladMin, poOdeslani, alarmFronty, dnuDoKonceCertifikatu, ODKLAD_TRVALA_MIN } from '../../lib/eet2/planovac.ts';

const data = (n: string) => readFileSync(new URL(`./data/${n}`, import.meta.url), 'utf8');
const XSD = data('eet2.xsd');
const VZOR = data('eet2-vzor-pozadavek.xml');
const NS = 'xmlns:tns="http://fs.gov.cz/eet/schema/v4"';

/** Z XSD vytáhne atributy typu a jejich use + vzor (pattern) z pojmenovaného simpleType. */
function atributyXsd(typ: string): { nazev: string; typ: string; povinny: boolean }[] {
  const t = new RegExp(`<xs:complexType name="${typ}">([\\s\\S]*?)</xs:complexType>`).exec(XSD)![1];
  return [...t.matchAll(/<xs:attribute\s+name="([^"]+)"\s+type="([^"]+)"\s+use="([^"]+)"/g)]
    .map(m => ({ nazev: m[1], typ: m[2], povinny: m[3] === 'required' }));
}
function vzorXsd(simple: string): RegExp {
  const t = new RegExp(`<xs:simpleType name="${simple}">([\\s\\S]*?)</xs:simpleType>`).exec(XSD)![1];
  return new RegExp(`^(?:${/<xs:pattern value="([^"]+)"/.exec(t)![1]})$`);
}
const TYP_NA_VZOR: Record<string, string> = {
  'tns:UUIDType': 'UUIDType', 'tns:dateTime': 'dateTime', 'tns:CZEICType': 'CZEICType', 'tns:IdEvidJednotkyType': 'IdEvidJednotkyType',
  'tns:string20': 'string20', 'tns:string25': 'string25', 'tns:CastkaType': 'CastkaType',
};

export default async function ({ eq, ok }: Testy) {
  void NS;
  // ---------------------------------------------------------------- částky a data
  eq('eet2 částka: celé Kč dostanou dvě místa', castkaEet(87988), '87988.00');
  eq('eet2 částka: záporná (storno)', castkaEet(-24), '-24.00');
  eq('eet2 částka: 0.1 + 0.2 se zaokrouhlí na haléře', castkaEet(0.1 + 0.2), '0.30');
  eq('eet2 částka: -0.00 se nikdy nepíše', castkaEet(-0.001), '0.00');
  eq('eet2 částka: nejmenší záporná', castkaEet(-0.01), '-0.01');
  eq('eet2 částka: bez vedoucích nul a bez tisícových oddělovačů', castkaEet(1234567.5), '1234567.50');
  eq('eet2 částka: horní mez', castkaEet(99999999.99), '99999999.99');
  let spadlo = false; try { castkaEet(100_000_000); } catch { spadlo = true; }
  ok('eet2 částka: 100 000 000 je mimo rozsah', spadlo);
  spadlo = false; try { castkaEet(Number.NaN); } catch { spadlo = true; }
  ok('eet2 částka: NaN nejde', spadlo);

  eq('eet2 čas: letní čas +02:00', datumEet(new Date('2027-07-01T10:00:00Z')), '2027-07-01T12:00:00+02:00');
  eq('eet2 čas: zimní čas +01:00', datumEet(new Date('2027-01-07T21:01:00Z')), '2027-01-07T22:01:00+01:00');
  eq('eet2 čas: přechod na letní čas 2027-03-28 (01:00 UTC)', datumEet(new Date('2027-03-28T01:00:00Z')), '2027-03-28T03:00:00+02:00');
  eq('eet2 čas: zlomky sekund se zahodí', datumEet(new Date('2027-01-07T21:01:00.987Z')), '2027-01-07T22:01:00+01:00');

  // ---------------------------------------------------------------- zpráva proti XSD
  const dat = sestavData({ eic: 'CZ8551015704', idJednotky: 181, pokladna: '00/2535/CN58', poradCis: '0/2482/IE25', cas: new Date('2027-01-07T21:01:00Z'), castka: 87988 });
  const hl = { uuid_zpravy: 'e23e5a5a-08d7-4a08-844d-2b6c6b60621d', dat_odesl: '2027-01-08T21:19:40+01:00', prvni_zaslani: true };
  const x = trzbaXml(hl, dat);
  eq('eet2 zpráva: přesně jako ukázka v popisu rozhraní (atributy podle abecedy)', x,
    '<v4:Trzba><v4:Hlavicka dat_odesl="2027-01-08T21:19:40+01:00" prvni_zaslani="true" uuid_zpravy="e23e5a5a-08d7-4a08-844d-2b6c6b60621d"/>' +
    '<v4:Data celk_trzba="87988.00" dat_trzby="2027-01-07T22:01:00+01:00" eic_popl="CZ8551015704" id_jednotky="181" id_pokl="00/2535/CN58" porad_cis="0/2482/IE25"/></v4:Trzba>');

  // Atributy podle XSD: žádný vymyšlený, všechny povinné přítomné, hodnoty splňují vzory z XSD.
  const dokument = parseXml(`<soapenv:Envelope xmlns:soapenv="x" xmlns:v4="http://fs.gov.cz/eet/schema/v4">${trzbaXml({ ...hl, overeni: false }, dat)}</soapenv:Envelope>`);
  for (const [prvek, typ] of [['Hlavicka', 'TrzbaHlavickaType'], ['Data', 'TrzbaDataType']] as const) {
    const el = najdiHluboko(dokument, prvek)!;
    const povolene = atributyXsd(typ);
    ok(`eet2 XSD: ${prvek} nemá atribut mimo XSD`, el.attrs.every(a => povolene.some(p => p.nazev === a.qname)));
    ok(`eet2 XSD: ${prvek} má všechny povinné atributy`, povolene.filter(p => p.povinny).every(p => el.attrs.some(a => a.qname === p.nazev)));
    ok(`eet2 XSD: ${prvek} nemá prázdný atribut`, el.attrs.every(a => a.value !== ''));
    for (const a of el.attrs) {
      const typXsd = povolene.find(p => p.nazev === a.qname)!.typ;
      if (typXsd === 'xs:boolean') ok(`eet2 XSD: ${a.qname} je boolean`, a.value === 'true' || a.value === 'false');
      else ok(`eet2 XSD: ${prvek}@${a.qname} odpovídá vzoru ${typXsd}`, vzorXsd(TYP_NA_VZOR[typXsd]).test(a.value));
    }
  }
  eq('eet2 XSD: Trzba má Hlavicka a pak Data (xs:sequence)', potomci(najdiHluboko(dokument, 'Trzba')!).map(e => e.local), ['Hlavicka', 'Data']);
  ok('eet2 zpráva: overeni je volitelné a chybí, když není zadané', !trzbaXml(hl, dat).includes('overeni'));
  ok('eet2 zpráva: overeni="true" se zapíše', trzbaXml({ ...hl, overeni: true }, dat).includes('overeni="true"'));

  // Zakázané hodnoty se odmítnou dřív, než jdou na síť.
  const spatne = (cast: Partial<Parameters<typeof sestavData>[0]>): string[] => {
    try { sestavData({ eic: 'CZ00000019', idJednotky: 303, pokladna: 'P1', poradCis: '1', cas: new Date(), castka: 10, ...cast }); return []; }
    catch (e) { return e instanceof ChybaZpravy ? e.pole : ['jiná chyba']; }
  };
  eq('eet2 pole: diakritika v porad_cis je zakázaná (jen ASCII)', spatne({ poradCis: 'Účtenka 1' }), ['porad_cis']);
  eq('eet2 pole: porad_cis nejvýš 25 znaků', spatne({ poradCis: 'A'.repeat(26) }), ['porad_cis']);
  eq('eet2 pole: porad_cis 25 znaků projde', spatne({ poradCis: 'A'.repeat(25) }), []);
  eq('eet2 pole: id_pokl nejvýš 20 znaků', spatne({ pokladna: 'B'.repeat(21) }), ['id_pokl']);
  eq('eet2 pole: id_jednotky nesmí začínat nulou', spatne({ idJednotky: '0123' }), ['id_jednotky']);
  eq('eet2 pole: id_jednotky nejvýš 9 číslic', spatne({ idJednotky: '1234567890' }), ['id_jednotky']);
  eq('eet2 pole: EIČ musí být CZ + 8 až 10 číslic', spatne({ eic: 'CZ123' }), ['eic_popl']);
  eq('eet2 pole: prázdná pokladna je zakázaná', spatne({ pokladna: '' }), ['id_pokl']);
  eq('eet2 pole: zkontrolujData najde víc chyb najednou', zkontrolujData({ eic_popl: 'x', id_jednotky: 'y', id_pokl: 'z', porad_cis: 'p', dat_trzby: 'zítra', celk_trzba: '1,5' }), ['eic_popl', 'id_jednotky', 'dat_trzby', 'celk_trzba']);
  eq('eet2 pole: čárka jako desetinný oddělovač neprojde', spatne({ castka: 10 }), []);

  // Opakování: Data beze změny, nový UUID, prvni_zaslani=false.
  const h1 = hlavickaPokusu(1), h2 = hlavickaPokusu(2);
  ok('eet2 opakování: UUID je platné podle XSD', RE_UUID.test(h1.uuid_zpravy) && /^.{14}4/.test(h1.uuid_zpravy));
  ok('eet2 opakování: každý pokus má nový UUID', h1.uuid_zpravy !== h2.uuid_zpravy);
  eq('eet2 opakování: první pokus má prvni_zaslani=true, další false', [h1.prvni_zaslani, h2.prvni_zaslani], [true, false]);
  eq('eet2 opakování: Data se mezi pokusy nemění', trzbaXml(h1, dat).split('<v4:Data')[1], trzbaXml(h2, dat).split('<v4:Data')[1]);

  // Storno = záporná částka s novým pořadovým číslem (žádný odkaz na původní tržbu).
  const storno = sestavData({ eic: 'CZ00000019', idJednotky: 303, pokladna: 'P1', poradCis: '2027/2-S', cas: new Date('2027-02-01T10:00:00Z'), castka: -24 });
  eq('eet2 storno: záporná částka', storno.celk_trzba, '-24.00');
  ok('eet2 storno: v Data není nic o původní tržbě', !trzbaXml(h1, storno).includes('orig') && trzbaXml(h1, storno).includes('porad_cis="2027/2-S"'));

  // ---------------------------------------------------------------- oficiální vzor
  const vzor = overPodpis(VZOR);
  ok('eet2 vzor: C14N reprodukuje digest oficiálního vzoru', vzor.digestSedi);
  ok('eet2 vzor: podpis oficiálního vzoru platí s jeho vlastním certifikátem', vzor.podpisSedi);
  ok('eet2 vzor: podepisuje se jediná reference na Body', vzor.referencovanoJenTelo);
  const podvrh = overPodpis(VZOR.replace('celk_trzba="188580.00"', 'celk_trzba="188580.01"'));
  ok('eet2 vzor: změna částky rozbije digest', !podvrh.digestSedi && !podvrh.platny);
  const podvrhSig = overPodpis(VZOR.replace('<ds:SignatureValue>d', '<ds:SignatureValue>e'));
  ok('eet2 vzor: změna podpisu rozbije podpis', !podvrhSig.podpisSedi);

  // ---------------------------------------------------------------- vlastní podpis (certifikát sestavený v testu, PKCS#12 s 3DES)
  const { p12, heslo } = zkusebniP12();
  const cert = nactiP12(p12, heslo);
  eq('eet2 p12: EIČ z CN', cert.eic, 'CZ00000019');
  ok('eet2 p12: platnost se přečte', cert.platiDo.getTime() > Date.now());
  ok('eet2 p12: vydavatel bez „playground“ = ostrý provoz', !cert.playground);
  let kod = '';
  try { nactiP12(p12, 'spatne-heslo'); } catch (e) { kod = e instanceof ChybaCertifikatu ? e.kod : 'jiná'; }
  eq('eet2 p12: špatné heslo', kod, 'heslo');
  kod = ''; try { nactiP12(Buffer.from('nejsem p12'), heslo); } catch (e) { kod = e instanceof ChybaCertifikatu ? e.kod : 'jiná'; }
  eq('eet2 p12: nesmysl místo souboru', kod, 'soubor');

  const obalka = podepisZpravu(trzbaXml(hlavickaPokusu(1, true), dat), cert);
  const o = parseXml(obalka);
  const v = overPodpis(obalka);
  ok('eet2 podpis: digest, RSA-SHA256 podpis i jediná reference sedí', v.platny);
  ok('eet2 podpis: velikost pod 12 kB', Buffer.byteLength(obalka) < MAX_ZPRAVA_BAJTU);
  for (const [co, re] of [
    ['Exc-C14N v SignedInfo', /CanonicalizationMethod Algorithm="http:\/\/www\.w3\.org\/2001\/10\/xml-exc-c14n#"/],
    ['RSA-SHA256', /SignatureMethod Algorithm="http:\/\/www\.w3\.org\/2001\/04\/xmldsig-more#rsa-sha256"/],
    ['digest SHA-256', /DigestMethod Algorithm="http:\/\/www\.w3\.org\/2001\/04\/xmlenc#sha256"/],
    ['BinarySecurityToken X509v3 Base64', /BinarySecurityToken EncodingType="[^"]+#Base64Binary" ValueType="[^"]+#X509v3"/],
    ['odkaz KeyInfo na token', /SecurityTokenReference[^>]*><wsse:Reference URI="#X509-[0-9A-F]+"/],
  ] as const) ok(`eet2 podpis: ${co}`, re.test(obalka));
  ok('eet2 podpis: bez Timestamp a WS-Addressing', !/Timestamp|addressing/i.test(obalka));
  const tel = najdiHluboko(o, 'Body')!;
  const idTela = tel.attrs.find(a => a.local === 'Id')!.value;
  ok('eet2 podpis: URI reference míří na wsu:Id těla', obalka.includes(`<ds:Reference URI="#${idTela}">`) && (obalka.match(/<ds:Reference /g) ?? []).length === 1);
  eq('eet2 podpis: Body obsahuje jen Trzba', potomci(tel).map(e => e.local), ['Trzba']);
  // Stejná struktura jako oficiální vzor (názvy a pořadí elementů v hlavičce).
  const kostra = (xml: string) => [...xml.matchAll(/<(\/?)([A-Za-z]+:[A-Za-z]+)/g)].filter(m => !m[1]).map(m => m[2]).join(' ');
  eq('eet2 podpis: pořadí elementů je jako v oficiálním vzoru', kostra(obalka), kostra(VZOR));
  const upravena = obalka.replace('celk_trzba="123.50"', 'celk_trzba="1.00"').replace(/celk_trzba="[^"]+"/, 'celk_trzba="1.00"');
  ok('eet2 podpis: úprava částky po podpisu je zjištěna', !overPodpis(upravena).platny);
  ok('eet2 podpis: dva podpisy téhož mají jiné UUID a jiný podpis', obalka !== podepisZpravu(trzbaXml(hlavickaPokusu(1, true), dat), cert));
  eq('eet2 C14N: atributy a jmenné prostory v kanonickém pořadí', excC14n(parseXml('<a:r xmlns:b="B" xmlns:a="A" z="1" y="2"><a:c b:q="3"/></a:r>')), '<a:r xmlns:a="A" y="2" z="1"><a:c xmlns:b="B" b:q="3"></a:c></a:r>');

  // ---------------------------------------------------------------- odpověď
  const odp = (vnitrek: string) => `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><tns:Odpoved xmlns:tns="http://fs.gov.cz/eet/schema/v4">${vnitrek}</tns:Odpoved></soapenv:Body></soapenv:Envelope>`;
  const POK = '6f2f8f2b-0c6e-4a54-9d0c-5bb0f3a8b1d1-3c';
  const uspech = zpracujOdpoved(odp(`<tns:Hlavicka uuid_zpravy="e23e5a5a-08d7-4a08-844d-2b6c6b60621d" dat_prij="2027-01-08T21:19:41+01:00"/><tns:Potvrzeni pok="${POK}"/>`));
  eq('eet2 odpověď: potvrzení', uspech, { druh: 'potvrzeno', pok: POK, test: false, uuid: 'e23e5a5a-08d7-4a08-844d-2b6c6b60621d', datPrij: '2027-01-08T21:19:41+01:00', varovani: [] });
  const sVarovanim = zpracujOdpoved(odp(`<tns:Hlavicka/><tns:Potvrzeni pok="${POK}" test="true"/><tns:Varovani kod_varov="5">Tržba je příliš stará.</tns:Varovani><tns:Varovani kod_varov="1">EIČ nesouhlasí.</tns:Varovani>`));
  ok('eet2 odpověď: varování se přečtou i s textem', sVarovanim.druh === 'potvrzeno' && sVarovanim.test && sVarovanim.varovani.length === 2 && sVarovanim.varovani[0].kod === 5 && sVarovanim.varovani[0].text === 'Tržba je příliš stará.');
  eq('eet2 odpověď: chyba bez POK', zpracujOdpoved(odp('<tns:Hlavicka/><tns:Chyba kod="4">Neplatný podpis</tns:Chyba>')), { druh: 'chyba', kod: 4, text: 'Neplatný podpis', uuid: null, varovani: [] });
  eq('eet2 odpověď: kód 0 je úspěšné ověření, ne chyba', zpracujOdpoved(odp('<tns:Hlavicka/><tns:Chyba kod="0" test="true"/>')).druh, 'overeno');
  eq('eet2 odpověď: záporný kód -1', (zpracujOdpoved(odp('<tns:Hlavicka/><tns:Chyba kod="-1">dočasně</tns:Chyba>')) as { kod: number }).kod, -1);
  eq('eet2 odpověď: SOAP Fault', zpracujOdpoved('<s:Envelope xmlns:s="x"><s:Body><s:Fault><faultstring>Boom</faultstring></s:Fault></s:Body></s:Envelope>').druh, 'nesrozumitelna');
  eq('eet2 odpověď: HTML místo XML', zpracujOdpoved('<html><body>502 Bad Gateway').druh, 'nesrozumitelna');
  eq('eet2 odpověď: prázdné tělo', zpracujOdpoved('').druh, 'nesrozumitelna');
  eq('eet2 odpověď: POK ve špatném tvaru se nepřijme', zpracujOdpoved(odp('<tns:Hlavicka/><tns:Potvrzeni pok="neco"/>')).druh, 'nesrozumitelna');
  eq('eet2 odpověď: DOCTYPE (XXE) se odmítne', zpracujOdpoved('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + odp('<tns:Hlavicka/><tns:Chyba kod="3">&x;</tns:Chyba>')).druh, 'nesrozumitelna');
  eq('eet2 odpověď: cizí jmenný prostor se nepřijme', zpracujOdpoved('<Odpoved xmlns="http://example.com/"><Hlavicka/><Potvrzeni pok="' + POK + '"/></Odpoved>').druh, 'nesrozumitelna');
  ok('eet2 odpověď: POK z playgroundu (-ff) se pozná', jePokZPlaygroundu('34e11215-9d09-4d39-91e0-986a62bc7480-ff') && !jePokZPlaygroundu(POK));
  eq('eet2 chyby: -1 a 8 jsou přechodné, 2/3/4/6/7 trvalé', [-1, 8, 2, 3, 4, 6, 7].map(jeChybaPrechodna), [true, true, false, false, false, false, false]);

  // ---------------------------------------------------------------- klient
  const potvrz = odp(`<tns:Hlavicka/><tns:Potvrzeni pok="${POK}"/>`);
  eq('eet2 klient: potvrzení', vyhodnot(200, potvrz, 'T1'), { ok: true, pok: POK, test: false, varovani: [], trace: 'T1' });
  eq('eet2 klient: chyba 4 je trvalá', (vyhodnot(200, odp('<tns:Hlavicka/><tns:Chyba kod="4">x</tns:Chyba>')) as { prechodna: boolean }).prechodna, false);
  eq('eet2 klient: chyba -1 je přechodná', (vyhodnot(200, odp('<tns:Hlavicka/><tns:Chyba kod="-1">x</tns:Chyba>')) as { prechodna: boolean }).prechodna, true);
  eq('eet2 klient: HTTP 503 bez těla je přechodné', (vyhodnot(503, '') as { prechodna: boolean }).prechodna, true);
  eq('eet2 klient: HTTP 404 bez těla je trvalé', (vyhodnot(404, '<html>nenalezeno</html>') as { prechodna: boolean }).prechodna, false);
  eq('eet2 klient: prostředí podle certifikátu, env má přednost', [zvolProstredi('production', undefined), zvolProstredi(null, undefined), zvolProstredi('production', 'playground')], ['production', 'playground', 'playground']);
  ok('eet2 klient: adresy z dokumentace', ADRESY.production === 'https://trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4' && ADRESY.playground === 'https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4');

  let hlavicky: Record<string, string> = {};
  const fOk = (async (_u: string, init: RequestInit) => { hlavicky = init.headers as Record<string, string>; return new Response(potvrz, { status: 200, headers: { 'X-Global-Transaction-Id': 'abc' } }); }) as unknown as typeof fetch;
  const r1 = await odesliZpravu(obalka, { prostredi: 'playground', fetchImpl: fOk });
  ok('eet2 klient: odeslání vrátí POK a trace', r1.ok && 'pok' in r1 && r1.pok === POK && r1.trace === 'abc');
  eq('eet2 klient: hlavičky SOAP 1.1', [hlavicky['Content-Type'], hlavicky.SOAPAction], ['text/xml; charset=utf-8', '"http://fs.gov.cz/eet/OdeslaniTrzby"']);
  const fCekej = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('abort'), { name: 'AbortError' }))); })) as unknown as typeof fetch;
  const t0 = Date.now();
  const r2 = await odesliZpravu(obalka, { prostredi: 'playground', timeoutMs: 40, fetchImpl: fCekej });
  ok('eet2 klient: timeout je přechodná chyba a vrátí se včas', !r2.ok && r2.prechodna && r2.duvod === 'timeout' && Date.now() - t0 < 1000);
  const fSit = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  const r3 = await odesliZpravu(obalka, { prostredi: 'playground', fetchImpl: fSit });
  ok('eet2 klient: výpadek sítě je přechodná chyba', !r3.ok && r3.prechodna && r3.duvod === 'sit');

  // ---------------------------------------------------------------- fronta: odklady, stavy, alarm
  eq('eet2 fronta: odklady 1,2,5,10,20,30,30 min', [1, 2, 3, 4, 5, 6, 9].map(n => odkladMin(n, true)), [1, 2, 5, 10, 20, 30, 30]);
  eq('eet2 fronta: trvalá chyba čeká 6 h', odkladMin(1, false), ODKLAD_TRVALA_MIN);
  const ted = new Date('2027-01-10T12:00:00Z');
  const uspesne = poOdeslani(0, { ok: true, pok: POK, test: false, varovani: [], trace: null }, ted);
  eq('eet2 fronta: potvrzení → sent, pokus 1, konec plánování', [uspesne.state, uspesne.tries, uspesne.nextTryAt, uspesne.pok, uspesne.potvrzeno], ['sent', 1, null, POK, true]);
  const timeout = poOdeslani(2, { ok: false, prechodna: true, duvod: 'timeout', kod: null, http: null, trace: null }, ted);
  eq('eet2 fronta: timeout → pending, 3. pokus za 5 min', [timeout.state, timeout.tries, timeout.nextTryAt!.getTime() - ted.getTime()], ['pending', 3, 5 * 60_000]);
  const trvala = poOdeslani(0, { ok: false, prechodna: false, duvod: 'chyba 4', kod: 4, http: 200, trace: null }, ted);
  eq('eet2 fronta: trvalá chyba → error, další pokus za 6 h (nevzdává se)', [trvala.state, trvala.nextTryAt!.getTime() - ted.getTime()], ['error', 6 * 3_600_000]);
  eq('eet2 alarm: prázdná fronta je ok', alarmFronty(null, ted), { uroven: 'ok', hodin: null, zbyvaHodin: null });
  const pred = (h: number) => new Date(ted.getTime() - h * 3_600_000);
  eq('eet2 alarm: 11 h ok, 12 h upozornění, 40 h ještě ne poplach, 40,1 h poplach', [11, 12, 40, 40.1].map(h => alarmFronty(pred(h), ted).uroven), ['ok', 'upozorneni', 'upozorneni', 'poplach']);
  eq('eet2 alarm: zbývá do 48 h', alarmFronty(pred(41), ted).zbyvaHodin, 7);
  eq('eet2 certifikát: dny do konce platnosti', [dnuDoKonceCertifikatu(new Date('2027-01-31T12:00:00Z'), ted), dnuDoKonceCertifikatu(new Date('2027-01-09T12:00:00Z'), ted)], [21, -1]);
}

/** Vlastnoručně podepsaný certifikát v PKCS#12 se šifrováním 3DES (jako soubory z CA EET). */
function zkusebniP12(): { p12: Buffer; heslo: string } {
  const klice = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const c = forge.pki.createCertificate();
  c.publicKey = klice.publicKey; c.serialNumber = '01';
  c.validity.notBefore = new Date(Date.now() - 86_400_000); c.validity.notAfter = new Date(Date.now() + 300 * 86_400_000);
  const jmeno = [{ name: 'commonName', value: 'CZ00000019' }, { name: 'countryName', value: 'CZ' }];
  c.setSubject(jmeno); c.setIssuer([{ name: 'commonName', value: 'Zkusebni CA' }]);
  c.sign(klice.privateKey, forge.md.sha256.create());
  const heslo = 'Heslo123';
  const asn1 = forge.pkcs12.toPkcs12Asn1(klice.privateKey, [c], heslo, { algorithm: '3des' });
  return { p12: Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary'), heslo };
}
