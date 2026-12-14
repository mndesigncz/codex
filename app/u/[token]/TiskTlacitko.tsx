'use client';

import { Button } from '@/components/ui';
import { useT } from '@/lib/i18n/client';

/** Vytisknout nebo uložit jako PDF z prohlížeče hosta. */
export function TiskTlacitko() {
  const t = useT('kiosk');
  return <Button variant="secondary" icon="print" onClick={() => window.print()}>{t('Vytisknout nebo uložit jako PDF')}</Button>;
}
