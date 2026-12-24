'use client';

// Obal hostovské části (Managero client). Přestavba podle auditu C a konceptu B:
//
//  Telefon (přihlášený): žádná horní lišta — obrazovka začíná svým nadpisem (Karta: pozdrav
//  a avatar → Profil). Spodní dok `Karta · Podniky · [U kasy] · Odměny · Aktivita`; prostřední
//  inkoustový kruh pod palcem otevře QR přes celou výšku jedním klepnutím odkudkoli.
//  Proč profil za avatarem, ne v doku (koncept B ho měl v doku místo Podniků): U kasy je hlavní
//  okamžik aplikace a patří doprostřed pod palec; Profil host otevírá párkrát za rok, kdežto
//  Podniky (sken stojánku, hledání) a Aktivita (potvrzení rezervace, +body) jsou týdenní.
//  Pět míst je strop doku — šestou položku by nikdo netrefil.
//  Počítač: horní lišta se stejnými čtyřmi položkami, tlačítko „Ukázat kartu“ a avatar.
//  Nepřihlášený: lišta se značkou, Podniky, kód podniku, jazyk a Přihlásit (beze změny).
//
// Motiv: host jede podle telefonu (světlý výchozí, tmavý večer v baru) — tokeny, žádná
// natvrdo bílá. Barva podniku se u hosta nepoužívá (jen dlaždice loga v inkoustu).
// Povrch jako prodejní stránka (korekce 2026-10-27): kořen `.h-plocha` se skvrnami limetky a krému
// za obsahem (`PozadiHosta`), karty jako sklo (globals.css „Host: sklo…“), dok `.h-dok`, lišta
// `.lg-bar` — nahoře bez pozadí, sklo až po posunu.
// Ukázka bez databáze (/client/demo…) běží v témže obalu s vymyšleným hostem.
//
// Směr A „Peněženka“ (2026-11, Martin: „Směr A je boží“): dok je skleněný (`.lgx-strong`) se čtyřmi
// položkami `Karty · Podniky · Odměny · Aktivita` a limetkovou pilulkou „U kasy“ vpravo (hlavní akce
// aplikace, pod pravým palcem); aktivní položka má tichou inkoustovou pilulku, limetka zůstává jen
// hlavní akci a pokroku. Pod dokem obsah doblední do plátna (`.hp-zaclona`). Avatar je inkoustový
// kruh. Okraj stránky na telefonu 20 px (`--hp-okraj`). Sdílená vrstva: components/client/penezenka,
// styly app/host-penezenka.css.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, createContext, useContext } from 'react';
import { Icon, LogoMark } from '../Icons';
import { Badge } from '../ui';
import { useObal } from '../ObalProvider';
import PravniOdkazy from '../pravni/PravniOdkazy';
import JazykMenu from '../ui/JazykMenu';
import NajitPodnik, { useUmiSkenovat } from './NajitPodnik';
import { useT, useJazyk } from '@/lib/i18n/client';
import { okJson } from '@/lib/api';
import { HostCestyProvider, DEMO_ZAKLAD, naDemo, zDema } from './host/cesty';
import { UKasyProvider, useUKasy } from './host/UKasy';
import { DEMO_HOST } from '@/lib/klient/demo/hostDemo';
import PozadiHosta from './host/PozadiHosta';

export interface ClientUser { id: number; name: string; email: string }

/** Kruh s iniciálami (starší duplikát Avataru; drží ho stránka podniku pro podniky bez loga). */
export function Initials({ name, size = 36 }: { name: string; size?: number }) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  const txt = ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '·';
  return (
    <span className="inline-grid place-items-center rounded-full bg-[#16181A] text-[#C8F542] font-bold shrink-0" style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.38)) }} aria-hidden>
      {txt}
    </span>
  );
}

/** Avatar hosta (inkoustový kruh s iniciálami, v tmavém světlý) — vede na Profil. */
export function AvatarHosta({ name, size = 40 }: { name: string; size?: number }) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  const txt = ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '·';
  return (
    <span className="hp-avatar" style={{ width: size, height: size, fontSize: Math.max(12, Math.round(size * 0.31)) }} aria-hidden>{txt}</span>
  );
}

interface HostShell { me: ClientUser | null; otevriNajit: () => void; skenPopis: string; skenIkona: string; neprecteno: number; setNeprecteno: (n: number) => void }
const HostShellKontext = createContext<HostShell>({ me: null, otevriNajit: () => {}, skenPopis: '', skenIkona: 'search', neprecteno: 0, setNeprecteno: () => {} });
export const useHostShell = () => useContext(HostShellKontext);

export default function ClientShell({ me: meServer, children }: { me: ClientUser | null; children: React.ReactNode }) {
  const t = useT('klient-host');
  const jazykPravni = useJazyk().jazyk === 'cs' ? 'cs' : 'en';
  const path = usePathname() ?? '/client';
  const demo = path === DEMO_ZAKLAD || path.startsWith(DEMO_ZAKLAD + '/');
  const me = demo ? DEMO_HOST : meServer;
  const { jeObal } = useObal();
  // „Naskenovat“ (QR podniku nebo stolu) a „Zadat kód podniku“: jedno okno, NajitPodnik.tsx.
  const sken = useUmiSkenovat(jeObal);
  const [najit, setNajit] = useState<{ open: boolean; hned: boolean }>({ open: false, hned: false });
  const skenPopis = sken.umi ? t('Naskenovat') : t('Zadat kód');
  const skenIkona = sken.umi ? 'camera' : 'search';
  // Nepřečtené v Aktivitě (odznak v doku): zjistí se při změně obrazovky; Aktivita ho sama vynuluje.
  const [neprecteno, setNeprecteno] = useState(0);
  useEffect(() => {
    if (!me) return;
    let zivy = true;
    fetch('/api/client/me/aktivita?pocet=1', { cache: 'no-store' }).then(okJson).then(x => { if (zivy) setNeprecteno(Math.max(0, Number(x?.neprecteno) || 0)); }).catch(() => {});
    return () => { zivy = false; };
  }, [me, path]);
  const kontext = useMemo<HostShell>(() => ({ me, otevriNajit: () => setNajit({ open: true, hned: true }), skenPopis, skenIkona, neprecteno, setNeprecteno }), [me, skenPopis, skenIkona, neprecteno]);
  // Lišta dostane sklo, až pod ní začne projíždět obsah: hlídka na začátku stránky (bez posluchače scrollu).
  const hlidka = useRef<HTMLDivElement>(null);
  const [posunuto, setPosunuto] = useState(false);
  useEffect(() => {
    const el = hlidka.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([z]) => setPosunuto(!z.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const realna = zDema(path);
  const c = (x: string) => (demo ? naDemo(x) : x);
  const naStrance = (x: string) => realna === x;
  const jeKarta = naStrance('/client/me');
  const jePodnik = !!me && /^\/client\/(?!me(\/|$)|login|register|odhlasit|zapomenute-heslo|nove-heslo|demo)[^/]+/.test(realna);
  const polozky: readonly Polozka[] = [
    { href: '/client/me', label: t('Karty'), icon: 'card', on: jeKarta },
    { href: '/client', label: t('Podniky'), icon: 'location', on: naStrance('/client') || jePodnik },
    { href: '/client/me/odmeny', label: t('Odměny'), icon: 'gift', on: naStrance('/client/me/odmeny') },
    { href: '/client/me/aktivita', label: t('Aktivita'), icon: 'bell', on: naStrance('/client/me/aktivita'), badge: neprecteno },
  ];

  return (
    <HostCestyProvider demo={demo}>
      <HostShellKontext.Provider value={kontext}>
        <UKasyProvider prihlasen={!!me}>
          <div className="h-plocha min-h-[100dvh] flex flex-col">
            <PozadiHosta />
            <div ref={hlidka} className="h-px -mb-px pointer-events-none" aria-hidden />
            {demo && <DemoPruh />}
            {me ? <ListaPrihlaseny me={me} polozky={polozky} c={c} posunuto={posunuto} /> : <ListaHost posunuto={posunuto} />}
            <main className={`flex-1 w-full mx-auto max-w-5xl ${me ? 'px-[var(--hp-okraj)] sm:px-6 pt-[max(env(safe-area-inset-top),20px)] md:pt-10 pb-36 md:pb-12' : 'px-4 min-[360px]:px-5 sm:px-6 pt-6 sm:pt-10 pb-6 sm:pb-10'}`}>{children}</main>
            <footer className={`mx-auto max-w-5xl w-full px-4 min-[360px]:px-5 sm:px-6 pt-8 pb-8 text-xs text-black/55 flex-wrap items-center gap-x-4 gap-y-1 ${me ? 'hidden md:flex' : 'flex'}`}>
              <span>Managero client</span>
              <span>{t('Rezervace, věrnost a objednávky pro podniky, kam chodíš.')}</span>
              {jeObal
                ? <span className="sm:ml-auto">{t('Provozujete podnik? Používejte aplikaci Managero pro podniky.')}</span>
                : <Link href="/" className="tap-target sm:ml-auto inline-flex items-center hover:text-black">{t('Jsem podnik')}</Link>}
              <PravniOdkazy jazyk={jazykPravni} jen={['soukromi', 'podminky', 'podpora']} className="basis-full" vysoke />
            </footer>
            <NajitPodnik open={najit.open} skenovatHned={najit.hned} jeObal={jeObal} onClose={() => setNajit({ open: false, hned: false })} />
            {me && <DokHosta polozky={polozky} c={c} />}
          </div>
        </UKasyProvider>
      </HostShellKontext.Provider>
    </HostCestyProvider>
  );
}

type Polozka = { href: string; label: string; icon: string; on: boolean; badge?: number };

/** Lišta nepřihlášeného: značka, Podniky, kód podniku, jazyk, Přihlásit. */
function ListaHost({ posunuto }: { posunuto: boolean }) {
  const t = useT('klient-host');
  const path = usePathname();
  const { otevriNajit, skenPopis, skenIkona } = useHostShell();
  const sken = skenIkona === 'camera';
  const naUctu = /^\/client\/(login|register|zapomenute-heslo|nove-heslo)(\/|$)/.test(path ?? '');
  return (
    <header className="sticky top-0 z-30">
      <div className={`lg-bar !border-x-0 !border-t-0 ${posunuto ? 'posunuto' : ''}`}>
        <div className="mx-auto max-w-5xl px-4 min-[360px]:px-5 sm:px-6 h-16 flex items-center gap-2 sm:gap-3 min-w-0">
          <Link href="/client" className="tap-target flex items-center gap-2 shrink-0" aria-label="Managero client">
            <LogoMark size={32} />
            <span className="hidden min-[440px]:inline font-bold tracking-tight leading-none">Managero <span className="hidden sm:inline text-black/45 font-semibold">client</span></span>
          </Link>
          <nav className="ml-auto flex items-center gap-0.5 sm:gap-1.5 min-w-0" aria-label={t('Zákaznická navigace')}>
            <Link href="/client" aria-current={path === '/client' ? 'page' : undefined}
              className={`inline-flex tap-target items-center h-10 rounded-full px-3 sm:px-3.5 text-sm font-medium transition ${path === '/client' ? 'bg-black/[0.06] text-[#16181A]' : 'seg-off'}`}>{t('Podniky')}</Link>
            <button type="button" onClick={otevriNajit} aria-label={sken ? t('Naskenovat QR kód nebo zadat kód podniku') : t('Zadat kód podniku')}
              className="tap-target inline-flex items-center justify-center gap-1.5 rounded-full h-10 min-w-10 px-2.5 sm:px-3.5 text-sm font-medium h-tlacitko-sklo transition">
              <Icon name={skenIkona} size={17} aria-hidden />
              <span className="hidden sm:inline">{skenPopis}</span>
            </button>
            {/* Jazyk jako pilulka (ne kruh: „CS“ by z kruhu 44 přetékalo), text barvou motivu. */}
            <JazykMenu className="ml-0.5 sm:ml-1" tlacitkoClassName="lgx hp-btn-sklo h-11 min-w-[64px] px-3 rounded-full justify-center text-sm text-[color:var(--hp-fg)]" />
            {/* Na přihlášení, registraci a obnově hesla už host je: „Přihlásit“ by vedlo samo na sebe. */}
            {!naUctu && <Link href="/client/login" className="tap-target ml-0.5 sm:ml-1 btn btn-primary btn-sm !h-10 !px-3 sm:!px-4 text-sm">{t('Přihlásit')}</Link>}
          </nav>
        </div>
      </div>
    </header>
  );
}

/** Lišta přihlášeného — jen od md (na telefonu nadpis obrazovky a dok). */
function ListaPrihlaseny({ me, polozky, c, posunuto }: { me: ClientUser; polozky: readonly Polozka[]; c: (x: string) => string; posunuto: boolean }) {
  const t = useT('klient-host');
  const { otevri } = useUKasy();
  return (
    <header className="hidden md:block sticky top-0 z-30">
      <div className={`lg-bar !border-x-0 !border-t-0 ${posunuto ? 'posunuto' : ''}`}>
        <div className="mx-auto max-w-5xl px-6 h-16 flex items-center gap-3 min-w-0">
          <Link href={c('/client/me')} className="tap-target flex items-center gap-2 shrink-0" aria-label="Managero client">
            <LogoMark size={32} />
            <span className="font-bold tracking-tight leading-none">Managero <span className="text-black/45 font-semibold">client</span></span>
          </Link>
          <nav className="ml-4 flex items-center gap-1 min-w-0" aria-label={t('Zákaznická navigace')}>
            {polozky.map(p => (
              <Link key={p.href} href={c(p.href)} aria-current={p.on ? 'page' : undefined}
                className={`relative inline-flex tap-target items-center h-10 rounded-full px-3.5 text-sm font-medium transition ${p.on ? 'bg-black/[0.06] text-[#16181A]' : 'seg-off'}`}>
                {p.label}
                {!!p.badge && !p.on && <Badge count={p.badge} label={t('{n, plural, one {# nová zpráva} few {# nové zprávy} other {# nových zpráv}}', { n: p.badge })} className="ml-1.5 !static" />}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={() => otevri()} className="hp-btn hp-btn-limetka tap-target !h-10 !px-4 !text-sm"><Icon name="qr" size={16} /> {t('U kasy')}</button>
            <Link href={c('/client/me/profil')} className="tap-target rounded-full" aria-label={t('Moje')} title={me.name}><AvatarHosta name={me.name} size={40} /></Link>
          </div>
        </div>
      </div>
    </header>
  );
}

/** Spodní dok hosta (telefon, směr A): skleněný, `Karty · Podniky · Odměny · Aktivita` a vpravo
 *  limetková pilulka „U kasy“ (QR karty přes celou výšku jedním klepnutím odkudkoli). Pod 360 px
 *  pilulka jen s ikonou (popisek zůstává odečítači). */
function DokHosta({ polozky, c }: { polozky: readonly Polozka[]; c: (x: string) => string }) {
  const t = useT('klient-host');
  const { otevri } = useUKasy();
  const nav = useRef<HTMLElement>(null);
  // Jako components/ui/Dock: `--dok-vyska` pro toast nad dokem.
  useEffect(() => {
    const el = nav.current; if (!el) return;
    const root = document.documentElement;
    const zapis = () => { const r = el.getBoundingClientRect(); if (r.height === 0) root.style.removeProperty('--dok-vyska'); else root.style.setProperty('--dok-vyska', `${Math.round(window.innerHeight - r.top + 8)}px`); };
    zapis(); window.addEventListener('resize', zapis);
    return () => { window.removeEventListener('resize', zapis); root.style.removeProperty('--dok-vyska'); };
  }, []);
  return (
    <div className="md:hidden">
      <div className="hp-zaclona" aria-hidden />
      <div className="hp-dok-obal">
        <nav ref={nav} className="lgx-strong hp-dok" aria-label={t('Spodní navigace')}>
          {polozky.map(p => (
            <Link key={p.href} href={c(p.href)} aria-current={p.on ? 'page' : undefined} className="hp-dok-tab">
              <span className="hp-dok-pil">
                <Icon key={p.on ? 'on' : 'off'} name={p.icon} size={22} strokeWidth={p.on ? 1.9 : 1.6} motion={p.on ? 'pop' : undefined} />
              </span>
              <span className="hp-mikro">{p.label}</span>
              {!!p.badge && !p.on && (
                <span className="hp-dok-odznak">
                  <span aria-hidden>{p.badge > 99 ? '99+' : p.badge}</span>
                  <span className="sr-only">{t('{n, plural, one {# nová zpráva} few {# nové zprávy} other {# nových zpráv}}', { n: p.badge })}</span>
                </span>
              )}
            </Link>
          ))}
          <button type="button" onClick={() => otevri()} title={t('U kasy')} aria-label={t('U kasy: ukázat kartu')} className="hp-dok-kasa">
            <Icon name="qr" size={20} strokeWidth={1.7} />
            <span>{t('U kasy', undefined, 'dok')}</span>
          </button>
        </nav>
      </div>
    </div>
  );
}

/** Ukázka bez účtu: poctivě řečeno nahoře, že data jsou vymyšlená. */
function DemoPruh() {
  const t = useT('klient-host');
  return (
    <div className="bg-[#16181A] text-white text-[13px]">
      <div className="mx-auto max-w-5xl px-4 min-[360px]:px-5 sm:px-6 min-h-9 py-1.5 flex items-center gap-3">
        <span className="h-2 w-2 rounded-full bg-[#C8F542] shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 leading-snug text-pretty">{t('Ukázka Managero client · vymyšlený host a podniky')}</span>
        <Link href="/client/register" className="shrink-0 font-semibold underline underline-offset-2 tap-target">{t('Založit účet')}</Link>
      </div>
    </div>
  );
}
