'use client';

// Záložka „Terminál" na tabletu: vlastní pokladna Managera (docs/TERMINAL.md, kolo 3 — směr C ve stylu Managera).
//
// Obrazovky: Plán (místnosti a stoly), Účty, Historie, Report, Stanice (bony pro bar a kuchyň) — přepíná je
// inkoustová lišta dole s „Nový účet". Účet, platba, stanice a editor plánu jsou celá obrazovka (hlavička a záložky
// tabletu zmizí). Všechno čte z lib/terminalStore: účty a katalog se drží na tabletu, změny jdou do fronty a na server
// dávkou, takže obsluha pracuje dál i bez internetu a obrazovka nikdy netvrdí „hotovo", když se nic neodeslalo.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, ErrorState, Modal, Skeleton, Toast } from '../../ui';
import { useMistoProListu } from './spolecne';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import { novyUuid, nazevUctu, stavyStolu, otevreneUcty, type StavStolu } from '@/lib/terminalKlient';
import { useKrokZpet } from '@/lib/useModal';
import { useTerminal } from './useTerminal';
import PlanObrazovka from './PlanObrazovka';
import UctyObrazovka from './UctyObrazovka';
import UcetObrazovka from './UcetObrazovka';
import PlatbaObrazovka from './PlatbaObrazovka';
import UctenkaObrazovka from './UctenkaObrazovka';
import HistorieObrazovka from './HistorieObrazovka';
import ReportObrazovka from './ReportObrazovka';
import StaniceObrazovka from './StaniceObrazovka';
import EditorPlanu from './EditorPlanu';
import StavSite from './StavSite';

type Hlavni = 'plan' | 'ucty' | 'historie' | 'report' | 'stanice';
export type PohledTerminalu =
  | { druh: Hlavni }
  | { druh: 'editor' }
  | { druh: 'ucet'; uid: string; tableId: number | null; name: string | null; zpet: Hlavni }
  | { druh: 'platba'; uid: string; zpet: Hlavni }
  | { druh: 'uctenka'; uid: string; zpet: Hlavni };

/** Odkaz do Nastavení → Pokladna (sekce `pos`: zdroj tržeb, Terminál, EET); `tab` čte rozeberAdresu z lib/navigace. */
const ODKAZ_NASTAVENI = '/employer/overview?view=settings&tab=pos';
const CELA: PohledTerminalu['druh'][] = ['ucet', 'platba', 'stanice', 'editor'];

/** `mobile`: vlastní telefon — gesto Zpět vrací o obrazovku místo odchodu ze stránky (tablet historii nepoužívá). */
export default function TerminalTab({ mobile = false, onCelaObrazovka, jdiNaUzaverku }: { mobile?: boolean; onCelaObrazovka: (cela: boolean) => void; jdiNaUzaverku: () => void }) {
  const t = useT('kiosk');
  const { snap, by, store } = useTerminal();
  const [pohled, setPohled] = useState<PohledTerminalu>({ druh: 'plan' });
  const [vyber, setVyber] = useState<StavStolu | null>(null);
  // Na telefonu je účet samostatný pohled přes nabídku (vedle sebe se nevejdou); od `sm` jsou vidět oba.
  const [ucetOtevren, setUcetOtevren] = useState(false);

  // Účet, platba, stanice a editor jsou celá obrazovka: hlavička a záložky tabletu zmizí a plocha dostane celou výšku.
  const cela = CELA.includes(pohled.druh);
  // Spodní navigace (plán, účty, historie…): hláška patří nad ni. Účet a platba si místo hlídají samy.
  // 96, ne 88: když se plán vejde na obrazovku (nižší dlaždice stolů, kolo 2), navigace nestojí přilepená 12 px
  // nad hranou, ale na konci obsahu nad okrajem stránky — o 8 px výš.
  useMistoProListu(cela || pohled.druh === 'uctenka' ? null : 96);
  useEffect(() => {
    onCelaObrazovka(cela);
    return () => onCelaObrazovka(false);
  }, [cela, onCelaObrazovka]);

  // Telefon posouvá celou stránku: jiná obrazovka začíná nahoře a návrat na plán u stolu, od kterého se odešlo.
  const posunPlanu = useRef(0);
  useEffect(() => {
    if (!mobile || pohled.druh !== 'plan') return;
    const zapis = () => { posunPlanu.current = window.scrollY; };
    window.addEventListener('scroll', zapis, { passive: true });
    return () => window.removeEventListener('scroll', zapis);
  }, [mobile, pohled.druh]);
  useLayoutEffect(() => {
    if (mobile) window.scrollTo(0, pohled.druh === 'plan' ? posunPlanu.current : 0);
  }, [mobile, pohled.druh]);

  const stoly = useMemo(() => stavyStolu(snap.stav?.tables ?? [], snap.ucty, snap.preducet), [snap.stav, snap.ucty, snap.preducet]);
  const ke = useCallback((p: PohledTerminalu) => { setPohled(p); setUcetOtevren(false); }, []);
  const hlavni: Hlavni = pohled.druh === 'ucet' || pohled.druh === 'platba' || pohled.druh === 'uctenka' ? pohled.zpet : pohled.druh === 'editor' ? 'plan' : pohled.druh;
  const otevriUcet = (uid: string, tableId: number | null = null, name: string | null = null) => ke({ druh: 'ucet', uid, tableId: snap.ucty[uid]?.tableId ?? tableId, name, zpet: hlavni });

  useKrokZpet(mobile && pohled.druh !== 'plan', () => {
    if (pohled.druh === 'ucet' && ucetOtevren) { setUcetOtevren(false); return true; }
    if (pohled.druh === 'platba') { ke({ druh: 'ucet', uid: pohled.uid, tableId: snap.ucty[pohled.uid]?.tableId ?? null, name: null, zpet: pohled.zpet }); return true; }
    const cil: Hlavni = pohled.druh === 'ucet' || pohled.druh === 'uctenka' ? pohled.zpet : 'plan';
    ke({ druh: cil });
    return cil !== 'plan';
  });

  const otevriStul = (s: StavStolu) => {
    if (s.ucty.length === 0) otevriUcet(novyUuid(), s.stul.id);
    else if (s.ucty.length === 1) otevriUcet(s.ucty[0].uid, s.stul.id);
    else setVyber(s);
  };

  if (snap.stav && !snap.stav.enabled) {
    return (
      <div className="flex-1 flex items-start justify-center pt-8">
        <div className="card w-full max-w-lg p-8 text-center space-y-3">
          <div className="mx-auto h-16 w-16 rounded-full bg-black/[0.05] text-black/50 grid place-items-center"><Icon name="coins" size={30} /></div>
          <h2 className="t-page">{t('Terminál není zapnutý')}</h2>
          <p className="text-black/60 text-pretty">{t('Tržby se teď berou z jiného zdroje (pokladna partnera, nebo žádná). Terminál se zapíná v nastavení podniku; do té doby se tu neprodává, aby se tržby nepočítaly dvakrát.')}</p>
          <div className="pt-2">
            <a href={ODKAZ_NASTAVENI} className="btn btn-secondary h-11 px-5 text-sm inline-flex items-center justify-center rounded-full font-semibold">{t('Otevřít nastavení')}</a>
          </div>
          {!snap.stav.can.settings && <p className="t-meta">{t('Zapnout ho smí jen vedení.')}</p>}
        </div>
      </div>
    );
  }

  if (!snap.nacteno) {
    if (snap.chyba) return <ErrorState title={t('Terminál se nepodařilo načíst')} hint={snap.chyba} onRetry={() => { void store.obnov(true); }} />;
    return <div className="space-y-3" aria-busy="true"><Skeleton className="h-14" /><Skeleton className="h-96" /></div>;
  }

  const can = snap.stav!.can;
  const hlaska = snap.hlasky[0];
  const pocetUctu = otevreneUcty(snap.ucty).length;
  const lista = !cela && pohled.druh !== 'uctenka';
  const polozky: { id: Hlavni; text: string; ikona: string; pocet?: number; zobraz: boolean }[] = [
    { id: 'plan', text: t('Plán', undefined, 'stoly'), ikona: 'grid', zobraz: true },
    { id: 'ucty', text: t('Účty'), ikona: 'receipt', pocet: pocetUctu, zobraz: true },
    { id: 'historie', text: t('Historie'), ikona: 'clock', zobraz: true },
    { id: 'report', text: t('Report'), ikona: 'chart', zobraz: can.cash },
    { id: 'stanice', text: t('Stanice'), ikona: 'cup', zobraz: can.station === true && (snap.stav?.stations?.length ?? 0) > 0 },
  ];
  // N75: německé a polské popisky jsou o čtvrtinu delší a na telefonu se slepily („Rechnungen Verlauf“) — menší písmo a na 320 px širší lišta jim vrátí mezery.
  const dlouhe = polozky.filter(p => p.zobraz).reduce((n, p) => n + p.text.length, 0) > 32;

  return (
    <div data-terminal className={`flex flex-col gap-3 ${cela ? 'flex-1 min-h-0' : 'flex-1'}`}>
      {/* N55: pás tabletu „Bez internetu — píchnutí se uloží…“ v Terminálu mluví o něčem jiném než o účtech. Když žádné
          píchnutí nečeká, Terminál ho schová a o výpadku mluví jen jeho vlastní pruh (StavSite: účty se odešlou po připojení). */}
      <style>{'[data-offline-pas][data-ceka="0"]{display:none!important}'}</style>
      <StavSite snap={snap} store={store} />
      {pohled.druh === 'plan' && (
        <PlanObrazovka snap={snap} stoly={stoly}
          onStul={otevriStul} onUcet={uid => otevriUcet(uid)} onEditor={() => ke({ druh: 'editor' })} />
      )}
      {pohled.druh === 'ucty' && <UctyObrazovka snap={snap} onUcet={uid => otevriUcet(uid)} />}
      {pohled.druh === 'historie' && <HistorieObrazovka snap={snap} store={store} onOtevrenUcet={uid => { void store.pozadujObnovu().then(() => otevriUcet(uid)); }} />}
      {pohled.druh === 'report' && <ReportObrazovka snap={snap} store={store} by={by} jdiNaUzaverku={jdiNaUzaverku} />}
      {pohled.druh === 'stanice' && <StaniceObrazovka snap={snap} store={store} onZpet={() => ke({ druh: 'plan' })} />}
      {pohled.druh === 'editor' && <EditorPlanu store={store} onHotovo={() => { void store.pozadujObnovu(); ke({ druh: 'plan' }); }} />}
      {pohled.druh === 'ucet' && (
        <UcetObrazovka snap={snap} by={by} store={store} uid={pohled.uid} tableId={pohled.tableId} name={pohled.name} ucetExistuje={!!snap.ucty[pohled.uid]}
          ucetOtevren={ucetOtevren} onUcetOtevren={setUcetOtevren}
          onZpet={() => ke({ druh: pohled.zpet })}
          onPlatba={() => ke({ druh: 'platba', uid: pohled.uid, zpet: pohled.zpet })}
          onJinyUcet={uid => ke({ druh: 'ucet', uid, tableId: snap.ucty[uid]?.tableId ?? null, name: null, zpet: pohled.zpet })} />
      )}
      {pohled.druh === 'platba' && (
        <PlatbaObrazovka snap={snap} by={by} store={store} uid={pohled.uid}
          onZpet={() => ke({ druh: 'ucet', uid: pohled.uid, tableId: snap.ucty[pohled.uid]?.tableId ?? null, name: null, zpet: pohled.zpet })}
          onZaplaceno={uid => ke({ druh: 'uctenka', uid, zpet: pohled.zpet })} />
      )}
      {pohled.druh === 'uctenka' && (
        <UctenkaObrazovka snap={snap} store={store} uid={pohled.uid} onKeStolum={() => ke({ druh: pohled.zpet })}
          onNovy={() => ke({ druh: 'ucet', uid: novyUuid(), tableId: null, name: null, zpet: pohled.zpet })} />
      )}

      {lista && (
        <nav aria-label={t('Terminál')} className="sticky bottom-3 max-sm:bottom-[max(0.75rem,env(safe-area-inset-bottom))] max-sm:pb-px z-30 mt-auto flex justify-center pointer-events-none max-[359px]:-mx-2.5">
          {/* Telefon: všechny obrazovky vedle sebe s ikonou a štítkem, „Nový účet“ jako kruh u palce — nic se neposouvá do strany. */}
          <div className="chrom-inkoust pointer-events-auto rounded-full max-sm:rounded-[28px] max-sm:w-full p-1.5 max-[359px]:px-1 flex items-center gap-1 max-sm:gap-0 max-w-full overflow-x-auto scrollbar-none">
            {polozky.filter(p => p.zobraz).map(p => (
              <button key={p.id} type="button" aria-current={hlavni === p.id ? 'page' : undefined} onClick={() => ke({ druh: p.id })}
                className={`relative h-[52px] shrink-0 rounded-full px-4 inline-flex items-center gap-2 text-base font-semibold transition active:scale-[0.97] max-sm:flex-auto max-sm:min-w-[44px] max-sm:justify-center max-sm:rounded-[22px] max-sm:px-0.5 max-sm:flex-col max-sm:gap-0.5 ${dlouhe ? 'max-sm:text-[11.5px] max-[359px]:text-[10.5px]' : 'max-sm:text-[12.5px] max-[359px]:text-[10.5px]'} max-sm:leading-none max-[359px]:tracking-tighter max-[359px]:px-0 ${hlavni === p.id ? 'bg-white text-[#16181A]' : 'text-white/85 hover:bg-white/10'}`}>
                <Icon name={p.ikona} size={20} className="shrink-0" />
                <span className={hlavni === p.id ? '' : 'sm:max-[1000px]:sr-only'}>{p.text}</span>
                {p.pocet ? <span className={`min-w-6 h-6 px-1.5 rounded-full text-sm font-bold grid place-items-center tabular-nums max-sm:absolute max-sm:top-0.5 max-sm:left-1/2 max-sm:ml-1 max-sm:min-w-5 max-sm:h-5 max-sm:px-1 max-sm:!text-[12px] ${hlavni === p.id ? 'bg-[#16181A] text-[#C8F542]' : 'bg-white/15 max-sm:bg-[#3A3D42] text-white'}`}>{p.pocet}</span> : null}
              </button>
            ))}
            {can.sell && (
              <button type="button" onClick={() => otevriUcet(novyUuid())}
                className="h-[52px] shrink-0 ml-1 max-[359px]:ml-0.5 rounded-full px-5 max-sm:w-[52px] max-[359px]:!w-[46px] max-[359px]:!h-[46px] max-[359px]:self-center max-sm:px-0 max-sm:justify-center inline-flex items-center gap-2 text-base font-semibold bg-[#C8F542] on-accent transition active:scale-[0.97] hover:brightness-105">
                <Icon name="plus" size={20} className="shrink-0" /><span className="max-sm:sr-only">{t('Nový účet')}</span>
              </button>
            )}
          </div>
        </nav>
      )}

      {/* Stůl s víc účty: obsluha vybere, který otevřít, nebo založí další. */}
      <Modal open={!!vyber} onClose={() => setVyber(null)} className="terminal-okno" size="sm" title={vyber ? t('{stul}: který účet?', { stul: vyber.stul.name }) : ''}>
        <div className="space-y-2">
          {vyber?.ucty.map(b => (
            <Button key={b.uid} variant="secondary" className="w-full !justify-between !h-14" onClick={() => { otevriUcet(b.uid, b.tableId); setVyber(null); }}>
              <span className="truncate">{nazevUctu(b, vyber.stul.name)}</span>
            </Button>
          ))}
          <Button variant="primary" icon="plus" className="w-full !h-14" onClick={() => { if (vyber) otevriUcet(novyUuid(), vyber.stul.id); setVyber(null); }}>{t('Další účet u stolu')}</Button>
        </div>
      </Modal>

      <Toast message={hlaska?.text ?? null} tone={hlaska?.tone ?? 'ok'} id={hlaska?.id} onClose={() => { if (hlaska) store.zavriHlasku(hlaska.id); }} />
    </div>
  );
}
