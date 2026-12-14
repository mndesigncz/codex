'use client';

// EET 2.0: malá značka v hlavičce Terminálu. Ukáže se jen při poplachu fronty nebo když tržba čeká déle než hodinu;
// platbu nikdy neblokuje (docs/TERMINAL.md, API → `eet`). Při vypnutém EET se nekreslí nic.
import { Chip } from '../../ui';
import { useT } from '@/lib/i18n/client';
import { eetZnacka, type TEet } from '@/lib/terminalKlient';

export default function EetZnacka({ eet }: { eet: TEet | null | undefined }) {
  const t = useT('kiosk');
  const z = eetZnacka(eet);
  if (!z || !eet) return null;
  const text = z.pending > 0 ? t('EET: čeká {n}', { n: z.pending }) : t('EET: zásah');
  const napoveda = eet.alarm === 'poplach' && eet.hoursLeft != null
    ? t('Tržby se musí odeslat do zákonné lhůty, zbývá asi {h} h. Vedení to řeší v Nastavení → Pokladna.', { h: Math.max(0, Math.floor(eet.hoursLeft)) })
    : t('Část tržeb čeká na odeslání do EET. Platby to neblokuje.');
  return <span title={napoveda} role="status" className="inline-flex"><Chip tone={z.tone} icon="warning">{text}</Chip></span>;
}
