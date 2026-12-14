'use client';

// Záložka „Terminál" na tabletu: vlastní pokladna Managera (docs/TERMINAL.md).
//
// Obrazovky: Stoly (mapa / seznam) a Pokladna, Účet (celá obrazovka, tablet se tváří jako pokladna),
// Účtenka po zaplacení. Všechno čte z lib/terminalStore: účty a katalog se drží na tabletu, změny jdou
// do fronty a na server dávkou, takže obsluha pracuje dál i bez internetu a obrazovka nikdy netvrdí
// „hotovo", když se nic neodeslalo.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, ErrorState, Modal, Skeleton, Toast } from '../../ui';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import { novyUuid, nazevUctu, stavyStolu, type StavStolu } from '@/lib/terminalKlient';
import { useTerminal } from './useTerminal';
import StolyObrazovka from './StolyObrazovka';
import UcetObrazovka from './UcetObrazovka';
import UctenkaObrazovka from './UctenkaObrazovka';
import StavSite from './StavSite';
import SchvaleniOkno from './SchvaleniOkno';

export type PohledTerminalu =
  | { druh: 'stoly' }
  | { druh: 'ucet'; uid: string; tableId: number | null; name: string | null }
  | { druh: 'uctenka'; uid: string };

/** Odkaz do Nastavení → Pokladna (sekce `pos`: zdroj tržeb, Terminál, EET); `tab` čte rozeberAdresu z lib/navigace. */
const ODKAZ_NASTAVENI = '/employer/overview?view=settings&tab=pos';

export default function TerminalTab({ onCelaObrazovka, jdiNaUzaverku }: { onCelaObrazovka: (cela: boolean) => void; jdiNaUzaverku: () => void }) {
  const t = useT('kiosk');
  const { snap, by, store } = useTerminal();
  const [pohled, setPohled] = useState<PohledTerminalu>({ druh: 'stoly' });
  const [vyber, setVyber] = useState<StavStolu | null>(null);

  // Účet se tváří jako celá obrazovka: hlavička a záložky tabletu zmizí a pracovní plocha dostane celou výšku.
  useEffect(() => {
    onCelaObrazovka(pohled.druh === 'ucet');
    return () => onCelaObrazovka(false);
  }, [pohled.druh, onCelaObrazovka]);

  const stoly = useMemo(() => stavyStolu(snap.stav?.tables ?? [], snap.ucty), [snap.stav, snap.ucty]);
  const ke = useCallback((p: PohledTerminalu) => setPohled(p), []);

  const otevriStul = (s: StavStolu) => {
    if (s.ucty.length === 0) ke({ druh: 'ucet', uid: novyUuid(), tableId: s.stul.id, name: null });
    else if (s.ucty.length === 1) ke({ druh: 'ucet', uid: s.ucty[0].uid, tableId: s.stul.id, name: null });
    else setVyber(s);
  };

  // Mezitím zaplacený nebo přesunutý účet: obrazovka účtu se vrátí ke stolům (koncept bez položek zůstává).
  const stavUctu = pohled.druh === 'ucet' ? snap.ucty[pohled.uid] : null;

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

  const hlaska = snap.hlasky[0];
  return (
    <div data-terminal className={`flex flex-col gap-3 ${pohled.druh === 'ucet' ? 'flex-1 min-h-0' : 'flex-1'}`}>
      <StavSite snap={snap} store={store} />
      {pohled.druh === 'stoly' && (
        <StolyObrazovka snap={snap} stoly={stoly} by={by}
          onStul={otevriStul}
          onRychly={() => ke({ druh: 'ucet', uid: novyUuid(), tableId: null, name: null })}
          onUcet={uid => ke({ druh: 'ucet', uid, tableId: snap.ucty[uid]?.tableId ?? null, name: null })}
          jdiNaUzaverku={jdiNaUzaverku} />
      )}
      {pohled.druh === 'ucet' && (
        <UcetObrazovka snap={snap} by={by} store={store} uid={pohled.uid} tableId={pohled.tableId} name={pohled.name} ucetExistuje={!!stavUctu}
          onZpet={() => ke({ druh: 'stoly' })}
          onZaplaceno={uid => ke({ druh: 'uctenka', uid })}
          onJinyUcet={(uid) => ke({ druh: 'ucet', uid, tableId: snap.ucty[uid]?.tableId ?? null, name: null })} />
      )}
      {pohled.druh === 'uctenka' && (
        <UctenkaObrazovka snap={snap} uid={pohled.uid} onKeStolum={() => ke({ druh: 'stoly' })}
          onNovy={() => ke({ druh: 'ucet', uid: novyUuid(), tableId: null, name: null })} />
      )}

      {/* Stůl s víc účty: obsluha vybere, který otevřít, nebo založí další. */}
      <Modal open={!!vyber} onClose={() => setVyber(null)} className="terminal-okno" size="sm" title={vyber ? t('{stul}: který účet?', { stul: vyber.stul.name }) : ''}>
        <div className="space-y-2">
          {vyber?.ucty.map(b => (
            <Button key={b.uid} variant="secondary" className="w-full !justify-between !h-14" onClick={() => { ke({ druh: 'ucet', uid: b.uid, tableId: b.tableId, name: null }); setVyber(null); }}>
              <span className="truncate">{nazevUctu(b, vyber.stul.name)}</span>
            </Button>
          ))}
          <Button variant="primary" icon="plus" className="w-full !h-14" onClick={() => { if (vyber) ke({ druh: 'ucet', uid: novyUuid(), tableId: vyber.stul.id, name: null }); setVyber(null); }}>{t('Další účet u stolu')}</Button>
        </div>
      </Modal>

      <SchvaleniOkno pozadavek={snap.schvaleni} store={store} />
      <Toast message={hlaska?.text ?? null} tone={hlaska?.tone ?? 'ok'} id={hlaska?.id} onClose={() => { if (hlaska) store.zavriHlasku(hlaska.id); }} />
    </div>
  );
}
