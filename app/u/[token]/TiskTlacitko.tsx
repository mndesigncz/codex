'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui';
import { useT, useJazyk } from '@/lib/i18n/client';
import { sirkaTisku, uctenkaDokument, type UctenkaTisk } from '@/lib/terminalTisk';
import { pripravTisk, uklidTisk, vytiskni } from '@/lib/terminalTiskOkno';

/**
 * Vytisknout nebo uložit jako PDF z prohlížeče hosta. Tiskne se stejný výtisk jako z Terminálu, v šířce
 * papíru, kterou má podnik v Nastavení › Pokladna (páska 80 / 58 mm, A5, A4). Výtisk je ve stránce
 * připravený od načtení, takže stejně dopadne i tisk z nabídky prohlížeče (Ctrl+P).
 */
export function TiskTlacitko({ u }: { u: UctenkaTisk }) {
  const t = useT('kiosk');
  const { jazyk } = useJazyk();
  const [nejde, setNejde] = useState(false);
  const dok = useMemo(() => uctenkaDokument(u, { sirka: sirkaTisku(u.tisk?.sirka), t, jazyk }), [u, t, jazyk]);
  useEffect(() => {
    try { pripravTisk(dok); } catch { /* tisk z nabídky prohlížeče pak vytiskne stránku, jak je */ }
    return () => uklidTisk();
  }, [dok]);
  return (
    <div className="text-center space-y-2">
      <Button variant="secondary" icon="print" onClick={() => { void vytiskni(dok).then(r => setNejde(r === 'nejde')); }}>{t('Vytisknout nebo uložit jako PDF')}</Button>
      {nejde && <p role="alert" className="text-sm text-[var(--bad-ink)]">{t('Tisk se nepodařilo spustit. Tenhle prohlížeč nebo zařízení tisknout neumí.')}</p>}
    </div>
  );
}
