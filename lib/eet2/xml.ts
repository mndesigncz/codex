// Malý XML parser a Exclusive C14N pro EET 2.0 (bez závislostí).
//
// Proč ne xml-crypto: zpráva EET má pevný tvar, který si skládáme sami, a odpověď
// je malá. Potřebujeme jen elementy, atributy, jmenné prostory a text. Parser
// záměrně odmítá DOCTYPE a entity mimo pět předdefinovaných (ochrana proti XXE
// a "billion laughs": na odpověď od cizího serveru se nesmí spolehnout nic víc).
// Komentáře a PI se přeskočí (v EET zprávách nejsou; C14N bez komentářů je nevypisuje).

export interface XmlAttr { qname: string; prefix: string; local: string; value: string }
export interface XmlEl {
  qname: string; prefix: string; local: string;
  attrs: XmlAttr[];                       // bez xmlns deklarací
  ns: Map<string, string>;                // deklarace na tomto elementu ('' = výchozí)
  nsScope: Map<string, string>;           // vše platné pro tento element
  children: (XmlEl | string)[];
}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(cp) || cp > 0x10ffff) throw new Error('xml: neplatná znaková reference');
      return String.fromCodePoint(cp);
    }
    if (e in ENT) return ENT[e];
    throw new Error('xml: nepovolená entita');
  });
}
const rozdel = (q: string): [string, string] => { const i = q.indexOf(':'); return i < 0 ? ['', q] : [q.slice(0, i), q.slice(i + 1)]; };

export function parseXml(src: string): XmlEl {
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) throw new Error('xml: DOCTYPE není povolen');
  let i = 0;
  const n = src.length;
  const stack: XmlEl[] = [];
  let root: XmlEl | null = null;
  while (i < n) {
    if (src[i] !== '<') {
      const j = src.indexOf('<', i); const end = j < 0 ? n : j;
      const text = src.slice(i, end);
      if (stack.length) stack[stack.length - 1].children.push(decode(text));
      else if (text.trim()) throw new Error('xml: text mimo kořen');
      i = end; continue;
    }
    if (src.startsWith('<?', i)) { const j = src.indexOf('?>', i); if (j < 0) throw new Error('xml: nedokončená PI'); i = j + 2; continue; }
    if (src.startsWith('<!--', i)) { const j = src.indexOf('-->', i); if (j < 0) throw new Error('xml: nedokončený komentář'); i = j + 3; continue; }
    if (src.startsWith('<![CDATA[', i)) {
      const j = src.indexOf(']]>', i); if (j < 0 || !stack.length) throw new Error('xml: CDATA');
      stack[stack.length - 1].children.push(src.slice(i + 9, j)); i = j + 3; continue;
    }
    if (src.startsWith('</', i)) {
      const j = src.indexOf('>', i); if (j < 0) throw new Error('xml: nedokončená koncová značka');
      const q = src.slice(i + 2, j).trim(); const top = stack.pop();
      if (!top || top.qname !== q) throw new Error('xml: nespárovaná značka');
      i = j + 1; continue;
    }
    // Počáteční značka: najdi konec s ohledem na uvozovky v atributech.
    let j = i + 1; let q: string | null = null;
    for (; j < n; j++) { const c = src[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    if (j >= n) throw new Error('xml: nedokončená značka');
    let body = src.slice(i + 1, j); const prazdny = body.endsWith('/'); if (prazdny) body = body.slice(0, -1);
    const m = /^([^\s/>]+)/.exec(body); if (!m) throw new Error('xml: prázdný název');
    const qname = m[1]; let rest = body.slice(m[0].length);
    const rawAttrs: [string, string][] = [];
    const re = /\s+([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/y;
    let pos = 0;
    for (;;) {
      re.lastIndex = pos;
      const a = re.exec(rest); if (!a) break;
      rawAttrs.push([a[1], decode(a[3] ?? a[4] ?? '')]); pos = a.index + a[0].length;
    }
    if (rest.slice(pos).trim()) throw new Error('xml: neplatné atributy');
    const ns = new Map<string, string>(); const attrs: XmlAttr[] = [];
    for (const [k, v] of rawAttrs) {
      if (k === 'xmlns') ns.set('', v);
      else if (k.startsWith('xmlns:')) ns.set(k.slice(6), v);
      else { const [p, l] = rozdel(k); attrs.push({ qname: k, prefix: p, local: l, value: v }); }
    }
    const parent = stack[stack.length - 1];
    const nsScope = new Map(parent?.nsScope ?? []);
    for (const [k, v] of ns) nsScope.set(k, v);
    const [prefix, local] = rozdel(qname);
    const el: XmlEl = { qname, prefix, local, attrs, ns, nsScope, children: [] };
    if (parent) parent.children.push(el); else if (root) throw new Error('xml: víc kořenů'); else root = el;
    if (!prazdny) stack.push(el);
    i = j + 1;
  }
  if (stack.length || !root) throw new Error('xml: neúplný dokument');
  return root;
}

export const uriPrvku = (e: XmlEl): string => e.nsScope.get(e.prefix) ?? '';
export function potomci(e: XmlEl): XmlEl[] { return e.children.filter((c): c is XmlEl => typeof c !== 'string'); }
export function najdi(e: XmlEl, uri: string | null, local: string): XmlEl | null {
  return potomci(e).find(c => c.local === local && (uri === null || uriPrvku(c) === uri)) ?? null;
}
export function najdiHluboko(e: XmlEl, local: string): XmlEl | null {
  if (e.local === local) return e;
  for (const c of potomci(e)) { const r = najdiHluboko(c, local); if (r) return r; }
  return null;
}
export const textPrvku = (e: XmlEl): string => e.children.map(c => (typeof c === 'string' ? c : textPrvku(c))).join('');
export const atribut = (e: XmlEl, local: string): string | null => e.attrs.find(a => a.local === local && !a.prefix)?.value ?? null;
export const atributPodleNazvu = (e: XmlEl, qname: string): string | null => e.attrs.find(a => a.qname === qname)?.value ?? null;

export const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
export const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');

/**
 * Exclusive XML Canonicalization (http://www.w3.org/2001/10/xml-exc-c14n#, bez komentářů)
 * podstromu `el`. `inclusive` je InclusiveNamespaces PrefixList; prefix `#default` = výchozí.
 * Kontext předků se bere z `el.nsScope` (jde o podstrom ve svém dokumentu).
 */
export function excC14n(el: XmlEl, inclusive: string[] = []): string {
  const incl = inclusive.map(p => (p === '#default' ? '' : p));
  const vypis = (e: XmlEl, rendered: Map<string, string>, apex: boolean): string => {
    const potreba = new Set<string>([e.prefix]);
    for (const a of e.attrs) if (a.prefix) potreba.add(a.prefix);
    if (apex || incl.length) for (const p of incl) if (e.nsScope.has(p)) potreba.add(p);
    const decl: [string, string][] = [];
    const nove = new Map(rendered);
    for (const p of potreba) {
      const uri = e.nsScope.get(p);
      if (uri === undefined) continue;
      if (p === '' && uri === '' && !nove.has('')) continue;
      if (nove.get(p) !== uri) { decl.push([p, uri]); nove.set(p, uri); }
    }
    decl.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const atrs = e.attrs.map(a => ({ a, uri: a.prefix ? e.nsScope.get(a.prefix) ?? '' : '' }));
    atrs.sort((x, y) => (x.uri < y.uri ? -1 : x.uri > y.uri ? 1 : x.a.local < y.a.local ? -1 : x.a.local > y.a.local ? 1 : 0));
    let s = `<${e.qname}`;
    for (const [p, u] of decl) s += p ? ` xmlns:${p}="${escAttr(u)}"` : ` xmlns="${escAttr(u)}"`;
    for (const { a } of atrs) s += ` ${a.qname}="${escAttr(a.value)}"`;
    s += '>';
    for (const c of e.children) s += typeof c === 'string' ? escText(c) : vypis(c, nove, false);
    return s + `</${e.qname}>`;
  };
  return vypis(el, new Map(), true);
}
