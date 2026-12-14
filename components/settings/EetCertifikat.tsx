'use client';

// EET 2.0: certifikát pokladny v nastavení Pokladny. Nahrání .p12 + hesla (POST /api/eet/certifikat), stav
// (EIČ, platnost, prostředí, fronta) z GET /api/eet/stav a tlačítko „Odeslat ověřovací zprávu“ (POST /api/eet/overeni:
// Finanční správa zprávu zkontroluje, ale nic neeviduje). Soubor ani heslo se nikde neukládají na klientu.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Chip, Field, Input, Well } from '../ui';
import { Icon } from '../Icons';
import { useT, useJazyk } from '@/lib/i18n/client';
import { apiMessage, okJson } from '@/lib/api';
import { fmtDatum } from '@/lib/i18n/format';

interface StavEet {
  certifikat: null | { eic: string | null; platiDo: string; dnuZbyva: number; prosly: boolean; brzyVyprsi: boolean; prostredi: 'playground' | 'production' };
  prostredi: 'playground' | 'production';
  cekajici: number; chybnych: number; nejstarsiHodin: number | null;
  alarm: { uroven: 'ok' | 'upozorneni' | 'poplach'; zbyvaHodin: number | null };
  posledniChyba: string | null;
}
type Overeni = { stav: 'ok' | 'chyba' | 'bez_certifikatu' | 'bez_nastaveni'; duvod?: string; prostredi?: string };

export default function EetCertifikat({ hlas, onZmena }: { hlas: (text: string, tone?: 'ok' | 'bad') => void; onZmena?: () => void }) {
  const t = useT('sprava');
  const { jazyk } = useJazyk();
  const [stav, setStav] = useState<StavEet | null>(null);
  const [selhalo, setSelhalo] = useState(false);
  const [soubor, setSoubor] = useState<File | null>(null);
  const [heslo, setHeslo] = useState('');
  const [nahravam, setNahravam] = useState(false);
  const [overuji, setOveruji] = useState(false);
  const [overeni, setOvereni] = useState<Overeni | null>(null);
  const vstup = useRef<HTMLInputElement>(null);

  const nacti = useCallback(() => {
    fetch('/api/eet/stav').then(okJson).then(d => { setStav(d as StavEet); setSelhalo(false); }).catch(() => setSelhalo(true));
  }, []);
  useEffect(() => { nacti(); }, [nacti]);

  const nahraj = async () => {
    if (!soubor || !heslo) return;
    setNahravam(true);
    try {
      const f = new FormData();
      f.append('file', soubor);
      f.append('password', heslo);
      await fetch('/api/eet/certifikat', { method: 'POST', body: f }).then(okJson);
      setSoubor(null); setHeslo(''); setOvereni(null);
      if (vstup.current) vstup.current.value = '';
      hlas(t('Certifikát je nahraný.'));
      nacti(); onZmena?.();
    } catch (e) {
      hlas(apiMessage(e, t('Certifikát se nepodařilo nahrát.')), 'bad');
    } finally { setNahravam(false); }
  };

  const over = async () => {
    setOveruji(true); setOvereni(null);
    try { setOvereni(await fetch('/api/eet/overeni', { method: 'POST' }).then(okJson) as Overeni); }
    catch (e) { hlas(apiMessage(e, t('Ověřovací zprávu se nepodařilo odeslat.')), 'bad'); }
    finally { setOveruji(false); }
  };

  const c = stav?.certifikat ?? null;
  const prostredi = (p: string) => p === 'production' ? t('ostrý provoz') : t('playground (zkouška)');
  const vysledek = overeni && (
    overeni.stav === 'ok' ? { tone: 'ok' as const, text: t('Ověřovací zpráva prošla ({prostredi}). Nic se neevidovalo.', { prostredi: prostredi(overeni.prostredi ?? '') }) }
    : overeni.stav === 'bez_certifikatu' ? { tone: 'wait' as const, text: t('Nejdřív nahraj certifikát pokladny.') }
    : overeni.stav === 'bez_nastaveni' ? { tone: 'wait' as const, text: t('Vyplň číslo evidenční jednotky (ID provozovny) a ulož ho.') }
    : { tone: 'bad' as const, text: t('Finanční správa zprávu nepřijala ({duvod}). Zkontroluj certifikát a číslo evidenční jednotky.', { duvod: overeni.duvod ?? '' }) }
  );

  return (
    <Well className="mt-4 space-y-4" data-eet-certifikat>
      <div className="flex flex-wrap items-center gap-3">
        <Icon name="lock" size={18} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{t('Certifikát pokladny')}</p>
          <p className="t-meta text-pretty">{t('Certifikát si vygeneruješ v DIS+ (MOJE daně) → Evidence tržeb → certifikát pokladny. Stáhneš soubor .p12 a zvolíš k němu heslo. Tady ho nahraješ i s heslem; ukládá se zašifrovaně a vidí ho jen server.')}</p>
        </div>
      </div>

      {selhalo ? <p className="t-meta text-pretty" role="status">{t('Stav certifikátu se nepodařilo načíst.')}</p>
        : !stav ? <p className="t-meta" role="status">{t('Zjišťuju stav…')}</p>
        : (
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-eet-stav>
            <div><dt className="t-meta">{t('Certifikát')}</dt>
              <dd className="mt-0.5">{!c ? <Chip size="sm" tone="wait">{t('Zatím nenahraný')}</Chip> : c.prosly ? <Chip size="sm" tone="bad">{t('Prošlý')}</Chip> : c.brzyVyprsi ? <Chip size="sm" tone="wait">{t('Brzy vyprší')}</Chip> : <Chip size="sm" tone="ok">{t('Nahraný')}</Chip>}</dd></div>
            <div><dt className="t-meta">{t('EIČ')}</dt><dd className="mt-0.5 font-medium">{c?.eic ?? '—'}</dd></div>
            <div><dt className="t-meta">{t('Platí do')}</dt><dd className="mt-0.5 font-medium">{c ? fmtDatum(c.platiDo, { jazyk, styl: 'kratce' }) : '—'}</dd></div>
            <div><dt className="t-meta">{t('Prostředí')}</dt><dd className="mt-0.5 font-medium">{c ? prostredi(c.prostredi) : '—'}</dd></div>
            <div className="sm:col-span-2"><dt className="t-meta">{t('Fronta odesílání')}</dt>
              <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                {stav.cekajici === 0 ? <Chip size="sm" tone="ok">{t('Vše odesláno')}</Chip>
                  : <Chip size="sm" tone={stav.alarm.uroven === 'poplach' ? 'bad' : 'wait'}>{t('Čeká na odeslání: {n}', { n: stav.cekajici })}</Chip>}
                {stav.nejstarsiHodin != null && stav.cekajici > 0 && <span className="t-meta">{t('nejstarší {h} h (zákonná lhůta je 48 h)', { h: Math.floor(stav.nejstarsiHodin) })}</span>}
              </dd>
              {stav.posledniChyba && stav.cekajici > 0 && <p className="t-meta mt-1 text-pretty">{t('Poslední chyba: {chyba}', { chyba: stav.posledniChyba })}</p>}
            </div>
          </dl>
        )}

      {c?.prostredi === 'playground' && <p className="t-meta text-pretty">{t('Je nahraný zkušební certifikát (playground): tržby se tím neevidují ostře. Pro ostrý provoz nahraj certifikát z DIS+.')}</p>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field id="eet-soubor" label={c ? t('Nový soubor certifikátu (.p12)') : t('Soubor certifikátu (.p12)')} hint={soubor?.name ?? t('Soubor má kolem 6 kB.')}>
          <input id="eet-soubor" ref={vstup} type="file" accept=".p12,.pfx,application/x-pkcs12" className="field" onChange={e => setSoubor(e.target.files?.[0] ?? null)} />
        </Field>
        <Field id="eet-heslo" label={t('Heslo k certifikátu')} hint={t('To, které jsi zvolil při stažení v DIS+.')}>
          <Input id="eet-heslo" type="password" autoComplete="off" value={heslo} onChange={e => setHeslo(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="secondary" className="w-full sm:w-auto" loading={nahravam} disabled={!soubor || !heslo} onClick={() => void nahraj()}>{c ? t('Nahradit certifikát') : t('Nahrát certifikát')}</Button>
        <Button variant="secondary" className="w-full sm:w-auto" loading={overuji} disabled={!c || c.prosly} onClick={() => void over()}>{t('Odeslat ověřovací zprávu')}</Button>
      </div>
      <p className="t-meta text-pretty">{t('Ověřovací zpráva jen zkontroluje, že Finanční správa přijme podpis certifikátu a číslo evidenční jednotky. Žádná tržba se při tom neeviduje.')}</p>
      {vysledek && <p role="status" className="flex items-start gap-2 text-sm text-pretty" data-eet-overeni><Chip size="sm" tone={vysledek.tone}>{vysledek.tone === 'ok' ? t('V pořádku') : vysledek.tone === 'bad' ? t('Chyba') : t('Pozor')}</Chip><span className="min-w-0">{vysledek.text}</span></p>}
    </Well>
  );
}
