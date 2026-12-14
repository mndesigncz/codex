// EET 2.0: načtení certifikátu pokladny (PKCS#12) a podpis zprávy (WS-Security XML-DSig).
//
// Pravidla (popis rozhraní §5.2 + oficiální vzor CZ00000019.eet.v4.req.xml):
//  - podepisuje se přesně jedna reference: <soapenv:Body wsu:Id="id-…"> přes URI="#id-…",
//  - Exclusive C14N, digest SHA-256, podpis RSA-SHA256,
//  - certifikát je v <wsse:BinarySecurityToken> (X509v3, Base64Binary), KeyInfo ho odkazuje
//    přes <wsse:SecurityTokenReference><wsse:Reference URI="#X509-…"/>,
//  - žádný Timestamp, žádné WS-Addressing, žádné další podepsané prvky.
// Struktura (včetně InclusiveNamespaces PrefixList) kopíruje oficiální vzor, aby ji server
// dostal přesně v tom tvaru, který zná.
//
// PKCS#12 se čte v JS (node-forge): soubory z CA EET mají klíč šifrovaný 3DES-CBC
// a OpenSSL 3 v Node je bez „legacy“ providera odmítá. Klíč nikdy neopouští server.

import { createHash, randomBytes } from 'node:crypto';
import forge from 'node-forge';
import { excC14n, parseXml, najdiHluboko, potomci, textPrvku, type XmlEl } from './xml.ts';
import { NS_TRZBA, MAX_ZPRAVA_BAJTU } from './zprava.ts';

export const NS_SOAP = 'http://schemas.xmlsoap.org/soap/envelope/';
const NS_WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const NS_WSU = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const NS_DS = 'http://www.w3.org/2000/09/xmldsig#';
const NS_EC = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const TOKEN_X509 = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3';
const ENC_B64 = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary';

export type KodChybyCertifikatu = 'heslo' | 'soubor' | 'bez_klice' | 'bez_certifikatu';
// Bez „parameter properties“: testy běží přes Node, který TypeScript jen odloupne.
export class ChybaCertifikatu extends Error {
  kod: KodChybyCertifikatu;
  constructor(kod: KodChybyCertifikatu, zprava: string) { super(zprava); this.kod = kod; }
}

export interface NactenyCertifikat {
  /** Klíč v podobě pro node-forge (nikdy neserializovat do logu ani do odpovědi). */
  klic: forge.pki.rsa.PrivateKey;
  /** Certifikát pokladny v DER, Base64 (jde do BinarySecurityToken). */
  certB64: string;
  cn: string;
  /** EIČ z CN certifikátu (CZ + číslice), nebo null, když CN takový tvar nemá. */
  eic: string | null;
  platiOd: Date;
  platiDo: Date;
  vydavatel: string;
  /** Certifikát z playgroundu (vydavatel obsahuje „playground“). */
  playground: boolean;
}

const atr = (a: forge.pki.Certificate['subject'] | forge.pki.Certificate['issuer'], n: string): string =>
  String(a.getField(n)?.value ?? '');

/** Načte .p12 z bajtů a hesla. Vyhazuje ChybaCertifikatu s kódem, který API přeloží na větu pro člověka. */
export function nactiP12(p12: Uint8Array | Buffer, heslo: string): NactenyCertifikat {
  let p12Asn1: forge.asn1.Asn1;
  try { p12Asn1 = forge.asn1.fromDer(forge.util.createBuffer(Buffer.from(p12).toString('binary'))); }
  catch { throw new ChybaCertifikatu('soubor', 'Soubor není platný PKCS#12.'); }
  let p: forge.pkcs12.Pkcs12Pfx;
  try { p = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, heslo); }
  catch (e) {
    const m = String((e as Error)?.message ?? e);
    if (/password|mac|decrypt|Invalid/i.test(m)) throw new ChybaCertifikatu('heslo', 'Heslo k certifikátu nesedí.');
    throw new ChybaCertifikatu('soubor', 'Soubor není platný PKCS#12.');
  }
  const klice = [
    ...(p.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ];
  const klic = klice.map(b => b.key).find(k => k) as forge.pki.rsa.PrivateKey | undefined;
  if (!klic || !('n' in klic)) throw new ChybaCertifikatu('bez_klice', 'V souboru chybí soukromý klíč RSA.');
  const certy = (p.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map(b => b.cert).filter((c): c is forge.pki.Certificate => !!c);
  // Certifikát pokladny je ten, jehož veřejný klíč patří k soukromému (v souboru bývá i řetěz CA).
  const cert = certy.find(c => (c.publicKey as forge.pki.rsa.PublicKey).n.compareTo(klic.n) === 0);
  if (!cert) throw new ChybaCertifikatu('bez_certifikatu', 'V souboru chybí certifikát k soukromému klíči.');
  const cn = atr(cert.subject, 'CN');
  const vydavatel = atr(cert.issuer, 'CN');
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  return {
    klic, certB64: forge.util.encode64(der), cn, eic: /^CZ[0-9]{8,10}$/.test(cn) ? cn : null,
    platiOd: cert.validity.notBefore, platiDo: cert.validity.notAfter, vydavatel,
    playground: /playground/i.test(vydavatel),
  };
}

const hexId = () => randomBytes(16).toString('hex').toUpperCase();

/** Kolik elementů <v4:Trzba> musí být podepsáno: celá obálka s podpisem, sestavená z hotového <v4:Trzba>. */
export function podepisZpravu(trzba: string, cert: Pick<NactenyCertifikat, 'klic' | 'certB64'>): string {
  const sid = hexId();
  const idBst = `X509-${sid}`, idSig = `SIG-${hexId()}`, idKi = `KI-${sid}`, idStr = `STR-${sid}`, idBody = `id-${hexId()}`;
  const podpisPlaceholder = '@@SIGNATURE_VALUE@@', digestPlaceholder = '@@DIGEST@@';

  const signedInfo = (digest: string) =>
    `<ds:SignedInfo><ds:CanonicalizationMethod Algorithm="${NS_EC}"><ec:InclusiveNamespaces PrefixList="soapenv v4" xmlns:ec="${NS_EC}"/></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>` +
    `<ds:Reference URI="#${idBody}"><ds:Transforms><ds:Transform Algorithm="${NS_EC}"><ec:InclusiveNamespaces PrefixList="v4" xmlns:ec="${NS_EC}"/></ds:Transform></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;

  const obalka = (digest: string, sig: string) =>
    `<soapenv:Envelope xmlns:soapenv="${NS_SOAP}" xmlns:v4="${NS_TRZBA}"><soapenv:Header>` +
    `<wsse:Security xmlns:wsse="${NS_WSSE}" xmlns:wsu="${NS_WSU}">` +
    `<wsse:BinarySecurityToken EncodingType="${ENC_B64}" ValueType="${TOKEN_X509}" wsu:Id="${idBst}">${cert.certB64}</wsse:BinarySecurityToken>` +
    `<ds:Signature Id="${idSig}" xmlns:ds="${NS_DS}">${signedInfo(digest)}<ds:SignatureValue>${sig}</ds:SignatureValue>` +
    `<ds:KeyInfo Id="${idKi}"><wsse:SecurityTokenReference wsu:Id="${idStr}"><wsse:Reference URI="#${idBst}" ValueType="${TOKEN_X509}"/></wsse:SecurityTokenReference></ds:KeyInfo></ds:Signature>` +
    `</wsse:Security></soapenv:Header>` +
    `<soapenv:Body wsu:Id="${idBody}" xmlns:wsu="${NS_WSU}">${trzba}</soapenv:Body></soapenv:Envelope>`;

  // 1) Digest těla tak, jak ho uvidí server: znovu naparsované a zkanonizované.
  const predbezna = parseXml(obalka(digestPlaceholder, podpisPlaceholder));
  const digest = createHash('sha256').update(excC14n(najdiHluboko(predbezna, 'Body')!, ['v4']), 'utf8').digest('base64');
  // 2) Podpis zkanonizovaného SignedInfo.
  const sPodpisem = parseXml(obalka(digest, podpisPlaceholder));
  const kan = excC14n(najdiHluboko(sPodpisem, 'SignedInfo')!, ['soapenv', 'v4']);
  const md = forge.md.sha256.create(); md.update(kan, 'utf8');
  const sig = forge.util.encode64(cert.klic.sign(md));
  const hotova = obalka(digest, sig);
  if (Buffer.byteLength(hotova, 'utf8') > MAX_ZPRAVA_BAJTU) throw new Error('Zpráva EET je větší než 12 kB.');
  return hotova;
}

export interface VysledekOvereni { platny: boolean; digestSedi: boolean; podpisSedi: boolean; referencovanoJenTelo: boolean; duvod?: string }

const prefixy = (e: XmlEl | null): string[] =>
  (e && najdiHluboko(e, 'InclusiveNamespaces')?.attrs.find(a => a.local === 'PrefixList')?.value.split(/\s+/).filter(Boolean)) || [];
const textB64 = (e: XmlEl): string => textPrvku(e).replace(/\s/g, '');

/**
 * Ověří podpis hotové obálky jejím vlastním certifikátem (pro testy a diagnostiku; důvěru
 * v certifikát řeší server přes řetěz CA). Kontroluje i to, že se podepisuje právě jedna reference: Body.
 */
export function overPodpis(xml: string): VysledekOvereni {
  const r = parseXml(xml);
  const si = najdiHluboko(r, 'SignedInfo'), sv = najdiHluboko(r, 'SignatureValue'), bst = najdiHluboko(r, 'BinarySecurityToken');
  const telo = najdiHluboko(r, 'Body');
  if (!si || !sv || !bst || !telo) return { platny: false, digestSedi: false, podpisSedi: false, referencovanoJenTelo: false, duvod: 'chybí část podpisu' };
  const refs = potomci(si).filter(c => c.local === 'Reference');
  const ref = refs[0];
  const idTela = telo.attrs.find(a => a.local === 'Id')?.value;
  const jenTelo = refs.length === 1 && ref.attrs.find(a => a.local === 'URI')?.value === `#${idTela}`;
  const digestVyp = createHash('sha256').update(excC14n(telo, prefixy(najdiHluboko(ref ?? si, 'Transform'))), 'utf8').digest('base64');
  const digestZ = ref ? textPrvku(najdiHluboko(ref, 'DigestValue') ?? ref).trim() : '';
  const kan = excC14n(si, prefixy(najdiHluboko(si, 'CanonicalizationMethod')));
  const crt = forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.decode64(textB64(bst))));
  const md = forge.md.sha256.create(); md.update(kan, 'utf8');
  let podpisSedi = false;
  try { podpisSedi = (crt.publicKey as forge.pki.rsa.PublicKey).verify(md.digest().getBytes(), forge.util.decode64(textB64(sv))); } catch { podpisSedi = false; }
  const digestSedi = digestVyp === digestZ;
  return { platny: digestSedi && podpisSedi && jenTelo, digestSedi, podpisSedi, referencovanoJenTelo: jenTelo };
}
