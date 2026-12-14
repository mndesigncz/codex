'use client';

// Pruh nahoře: bez internetu, čeká na odeslání, server dávku nevzal. Nikdy tichá fronta — obsluha vidí, kolik toho čeká.
import { Button, Chip } from '../../ui';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import type { TerminalSnap, terminalStore } from '@/lib/terminalStore';

export default function StavSite({ snap, store }: { snap: TerminalSnap; store: typeof terminalStore }) {
  const t = useT('kiosk');
  const pocet = snap.fronta.length;
  const kontrola = snap.kontrola.length ? (
    <div role="alert" className="space-y-2">
      {snap.kontrola.map(k => (
        <div key={k.op.opId} className="note note-danger flex items-center gap-3 flex-wrap">
          <Icon name="warning" size={20} className="shrink-0" />
          <span className="flex-1 min-w-[200px]"><b>{t('Platba vyžaduje kontrolu')}</b> — {k.text} {t('Peníze od hosta zkontroluj a rozhodni.')}</span>
          <Button variant="primary" size="md" onClick={() => { void store.kontrolaZopakuj(k.op.opId); }}>{t('Zaplatit podle nové částky')}</Button>
          <Button variant="secondary" size="md" onClick={() => store.kontrolaZrus(k.op.opId)}>{t('Zrušit platbu, účet zůstane otevřený')}</Button>
        </div>
      ))}
    </div>
  ) : null;
  if (!snap.offline && !pocet && !snap.blokovano) return kontrola;
  if (snap.blokovano) {
    return (<>{kontrola}
      <div role="alert" className="note note-danger flex items-center gap-3 flex-wrap">
        <Icon name="warning" size={20} className="shrink-0" />
        <span className="flex-1 min-w-[200px]"><b>{t('Změny se neodeslaly')}</b> — {snap.blokovano} {t('Zůstávají uložené na tabletu.')}</span>
        <Chip tone="wait">{t('Čeká na odeslání: {n}', { n: pocet })}</Chip>
        <Button variant="secondary" size="md" icon="refresh" onClick={() => { void store.odesli(); }}>{t('Zkusit znovu')}</Button>
      </div>
    </>);
  }
  return (<>{kontrola}
    <div role="status" className={`note ${snap.offline ? 'note-wait' : 'note-info'} flex items-center gap-3 flex-wrap`}>
      <Icon name={snap.offline ? 'warning' : 'refresh'} size={20} className="shrink-0" />
      <span className="flex-1 min-w-[200px]">
        {snap.offline
          ? <><b>{t('Bez internetu')}</b> — {t('pracuješ dál, účty se odešlou po připojení.')}</>
          : <>{t('Odesílám změny na server…')}</>}
      </span>
      {pocet > 0 && <Chip tone="wait">{t('Čeká na odeslání: {n}', { n: pocet })}</Chip>}
      {snap.offline && pocet > 0 && <Button variant="secondary" size="md" icon="refresh" onClick={() => { void store.odesli(); }}>{t('Zkusit znovu')}</Button>}
    </div>
  </>);
}
