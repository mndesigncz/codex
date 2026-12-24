'use client';

// Pokladna — zdroj tržeb a nastavení Terminálu (vlastní pokladna Managera, docs/TERMINAL.md).
//
// Nahoře volba zdroje tržeb: Integrovaný terminál (Managero) / Pokladna partnera / Žádná.
// Zdroj je výlučný — tržby se nikdy nepočítají dvakrát — a přepnutí se vždy potvrzuje oknem
// s důsledky. Pod ním podle volby: nastavení Terminálu (QR Platba, DPH, zaokrouhlení, účtenka,
// menu, EET 2.0), nebo napojení pokladny partnera (dnes Storyous; formulář dodává Nastavení
// jako `partner`, ať zůstane na jednom místě a beze změny).
//
// Čtení a zápis: GET/PUT /api/terminal/settings (terminal.nastavit, zápis tarif Pro).
// Bez terminal.nastavit se kreslí jen napojení partnera, jako dřív.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Card, Chip, EmptyState, Field, Input, Select, Skeleton, Textarea, Toast, Well, Modal } from '../ui';
import { SwitchRow } from '../ui/Switch';
import { VolbaRadek, VolbyRadky } from '../ui/Volby';
import { ErrorState } from '../ui/ErrorState';
import { Icon } from '../Icons';
import EetCertifikat from './EetCertifikat';
import StoryousDoplneni from './StoryousDoplneni';
import EetKroky, { EetCekajiciPriVypnuti } from './EetKroky';
import { useOpravneni } from '../role/useOpravneni';
import { useNavigace } from '../widgety/NavigaceKontext';
import { usePrice } from '../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { apiMessage, okJson } from '@/lib/api';
import { zkontrolujUcet, ibanSeMezerami, zkusebniSpayd, ZDROJE, type ZdrojVolba } from '@/lib/terminalNastaveni';

const URL_NASTAVENI = '/api/terminal/settings';

interface NastaveniTerminalu {
  posMode: string; zdroj: ZdrojVolba; partnerConnected: boolean;
  payIban: string | null; payAccountName: string | null; vatPayer: boolean; cashRounding: string;
  receiptFooter: string | null; eetEnabled: boolean; eetProvozovna: string | null; eetPokladna: string | null;
  /** Tisk: šířka papíru účtenek a bonů ('80' | '58' | 'a5' | 'a4') a nabídka tisku bonu po odeslání objednávky. */
  receiptWidth?: string; bonPrint?: boolean;
  terminalBoardId: number | null; effectiveBoard: { id: number; name: string; currency?: string } | null;
  ico: string | null; dic: string | null;
}

/** Náhled QR Platby: knihovna se načte až při zobrazení. */
function QrNahled({ spayd, popisek }: { spayd: string; popisek: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let zije = true;
    import('qrcode').then(m => m.default.toString(spayd, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#16181A', light: '#FFFFFF' } }))
      .then(x => { if (zije) setSvg(x); }).catch(() => { if (zije) setSvg(null); });
    return () => { zije = false; };
  }, [spayd]);
  // eslint-disable-next-line react/no-danger -- SVG vyrobila knihovna qrcode z našeho řetězce SPAYD, žádný text od uživatele
  return <div role="img" aria-label={popisek} data-qr-nahled className="h-40 w-40 shrink-0 rounded-2xl bg-white p-3 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={svg ? { __html: svg } : undefined} />;
}

export default function SekcePokladna({ partner }: { partner: ReactNode }) {
  const t = useT('sprava');
  const price = usePrice();
  const { ma } = useOpravneni();
  const nav = useNavigace();
  const smi = ma('terminal.nastavit');

  const [data, setData] = useState<NastaveniTerminalu | null>(null);
  const [chyba, setChyba] = useState<string | null>(null);
  const [menuDesky, setMenuDesky] = useState<{ id: number; name: string }[]>([]);
  const [ukladam, setUkladam] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'bad'; id: number } | null>(null);
  const [cil, setCil] = useState<ZdrojVolba | null>(null);
  // Rozepsané texty (ukládají se tlačítkem), klíč = pole, hodnota = text; chybí = beze změny.
  const [ucet, setUcet] = useState<string | null>(null);
  const [jmeno, setJmeno] = useState<string | null>(null);
  const [paticka, setPaticka] = useState<string | null>(null);
  const [eetProv, setEetProv] = useState<string | null>(null);
  const [eetPok, setEetPok] = useState<string | null>(null);
  const [eetVerze, setEetVerze] = useState(0);

  const hlas = (text: string, tone: 'ok' | 'bad' = 'ok') => setToast({ text, tone, id: Date.now() });

  const nacti = useCallback(() => {
    setChyba(null);
    fetch(URL_NASTAVENI).then(okJson).then(d => setData(d.settings as NastaveniTerminalu))
      .catch(e => setChyba(apiMessage(e, t('Nastavení pokladny se nepodařilo načíst.'))));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (smi) nacti(); }, [smi, nacti]);

  useEffect(() => {
    if (!smi) return;
    fetch('/api/menu').then(okJson).then(d => setMenuDesky((Array.isArray(d?.boards) ? d.boards : []).map((b: any) => ({ id: Number(b.id), name: String(b.name) })))).catch(() => {});
  }, [smi]);

  /** PUT části nastavení; hotovo říká až odpověď serveru. */
  const uloz = async (telo: Record<string, unknown>, hotovo: string): Promise<boolean> => {
    setUkladam(true);
    try {
      const r = await fetch(URL_NASTAVENI, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(telo) }).then(okJson);
      setData(r.settings as NastaveniTerminalu);
      hlas(hotovo);
      if (typeof r.warning === 'string' && r.warning) hlas(r.warning, 'bad');
      return true;
    } catch (e) {
      hlas(apiMessage(e, t('Nastavení se nepodařilo uložit.')), 'bad');
      return false;
    } finally { setUkladam(false); }
  };

  const kontrola = useMemo(() => zkontrolujUcet(ucet ?? data?.payIban ?? ''), [ucet, data?.payIban]);
  const jmenoUctu = jmeno ?? data?.payAccountName ?? '';
  const spayd = kontrola.stav === 'ok' ? zkusebniSpayd(kontrola.iban, jmenoUctu || data?.effectiveBoard?.name) : null;

  if (!smi) return <>{partner}</>;
  if (chyba) return <Card as="section"><ErrorState compact title={t('Nastavení pokladny se nepodařilo načíst')} detail={chyba} onRetry={nacti} /></Card>;
  if (!data) return <Skeleton className="h-72 rounded-3xl" />;

  const zdroj = data.zdroj;
  const popisZdroje: Record<ZdrojVolba, { titul: string; popis: string }> = {
    terminal: { titul: t('Integrovaný terminál (Managero)'), popis: t('Prodáváš přímo v aplikaci na tabletu. Tržby se počítají z Terminálu.') },
    partner: { titul: t('Pokladna partnera'), popis: t('Máš vlastní pokladnu (dnes Storyous) a appka z ní čte tržby.') },
    none: { titul: t('Žádná'), popis: t('Tržby se nikde nenačítají. Přehledy a marže zůstanou bez dat z pokladny.') },
  };
  const dusledky: Record<ZdrojVolba, string[]> = {
    terminal: [
      t('Tržby se budou brát z Terminálu na tabletu: platba hotově nebo QR Platbou.'),
      t('Synchronizace pokladny partnera se zastaví, ať se tržby nepočítají dvakrát. Připojení zůstane uložené.'),
      t('Menu se zrcadlí do produktů pokladny, receptury a marže fungují dál.'),
    ],
    partner: [
      t('Prodej v Terminálu na tabletu se zastaví. Otevřené účty zůstanou, ale nepůjde na ně platit.'),
      t('Tržby se budou brát z pokladny partnera (potřebuje připojení).'),
      t('Účty zaplacené v Terminálu zůstanou v historii.'),
    ],
    none: [
      t('Prodej v Terminálu na tabletu se zastaví.'),
      t('Tržby se nebudou odnikud načítat: uzávěrky, přehledy a marže zůstanou bez dat z pokladny.'),
      t('Už načtené účty zůstanou v historii.'),
    ],
  };

  const dokoncitPrepnuti = async () => {
    const z = cil; setCil(null);
    if (!z) return;
    await uloz({ posMode: z }, z === 'terminal' ? t('Tržby teď počítá Terminál.') : z === 'partner' ? t('Tržby teď počítá pokladna partnera.') : t('Zdroj tržeb je vypnutý.'));
  };

  const ucetUlozen = !!data.payIban;
  const kroky = [
    { hotovo: zdroj === 'terminal', text: t('Přepni zdroj tržeb na Integrovaný terminál.') },
    { hotovo: ucetUlozen, text: t('Zadej účet pro QR Platbu.') },
    { hotovo: false, text: t('Zkontroluj menu: ceny, velikosti a příplatky.'), akce: nav.smiPohled('menu') ? { label: t('Otevřít menu'), jdi: () => nav.onNavigate('menu') } : null },
    { hotovo: false, text: t('Otevři tablet a na záložce Terminál začni prodávat.') },
  ];
  const zacatek = zdroj !== 'terminal' || !ucetUlozen;

  const rozepsanyUcet = ucet != null && ucet.trim() !== (data.payIban ?? '');
  const rozepsanyJmeno = jmeno != null && jmeno.trim() !== (data.payAccountName ?? '');

  return (
    <div className="space-y-6" data-pokladna>
      {zacatek && (
        <Card as="section" aria-labelledby="pok-start-t">
          <h2 id="pok-start-t" className="t-card">{t('Jak začít s Terminálem')}</h2>
          <p className="t-meta mt-1">{t('Čtyři kroky, než poprvé zaúčtuješ hosta.')}</p>
          <ol className="mt-4 space-y-3">
            {kroky.map((k, i) => (
              <li key={i} className="flex items-start gap-3">
                <span aria-hidden="true" className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${k.hotovo ? 'bg-[var(--ok-bg)] text-[var(--ok-ink)]' : 'bg-[var(--muted-bg)] text-[var(--muted-ink)]'}`}>
                  {k.hotovo ? <Icon name="check" size={14} /> : i + 1}
                </span>
                <span className="min-w-0 flex-1 text-sm text-pretty">
                  <span className="sr-only">{k.hotovo ? t('Hotovo') : t('Zbývá')}: </span>{k.text}
                  {k.akce && <> <button type="button" className="font-semibold underline underline-offset-2" onClick={k.akce.jdi}>{k.akce.label}</button></>}
                </span>
              </li>
            ))}
          </ol>
        </Card>
      )}

      <Card as="section" aria-labelledby="pok-zdroj-t">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="pok-zdroj-t" className="t-card">{t('Zdroj tržeb')}</h2>
            <p className="t-meta mt-1 text-pretty">{t('Tržby může počítat jen jeden zdroj, jinak by se každý účet započítal dvakrát. Vyber, odkud je appka bere.')}</p>
          </div>
        </div>
        <VolbyRadky ariaLabel={t('Zdroj tržeb')} className="mt-4">
          {ZDROJE.map(z => (
            <VolbaRadek key={z} vybrano={zdroj === z} disabled={ukladam}
              onClick={() => { if (zdroj !== z) setCil(z); }}
              titul={<><span className="block">{popisZdroje[z].titul}</span><span className="block text-[0.8125rem] font-normal leading-snug opacity-75">{popisZdroje[z].popis}</span></>} />
          ))}
        </VolbyRadky>

        {zdroj === 'partner' && (
          <div className="mt-4">
            <Field id="pok-partner" label={t('Partner')} hint={t('Další pokladny přibudou. Dnes umíme Storyous.')}>
              <Select id="pok-partner" value="storyous" onChange={() => {}}>
                <option value="storyous">Storyous</option>
              </Select>
            </Field>
          </div>
        )}
        {zdroj === 'none' && <p className="note note-info mt-4 px-4 py-3 text-sm" role="status">{t('Bez zdroje tržeb zůstávají uzávěrky a přehledy bez dat z pokladny. Kdykoli to můžeš změnit.')}</p>}
      </Card>

      {zdroj === 'partner' && partner}

      {zdroj === 'terminal' && (
        <>
          <StoryousDoplneni smiDoplnit={ma('menu.upravit')} jdiDoMenu={nav.smiPohled('menu') ? () => nav.onNavigate('menu') : undefined} />
          <Card as="section" aria-labelledby="pok-qr-t">
            <h2 id="pok-qr-t" className="t-card">{t('QR Platba')}</h2>
            <p className="t-meta mt-1 text-pretty">{t('Host zaplatí QR kódem v bankovní aplikaci. Peníze jdou rovnou na tvůj účet; obsluha jen potvrdí „Zaplaceno“.')}</p>
            <form className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2"
              onSubmit={e => { e.preventDefault(); if (kontrola.stav === 'chyba') return; void uloz({ payIban: (ucet ?? data.payIban ?? '').trim(), payAccountName: jmenoUctu.trim() }, t('Účet pro QR Platbu je uložený.')).then(() => { setUcet(null); setJmeno(null); }); }}>
              <Field id="pok-ucet" label={t('Číslo účtu nebo IBAN')}
                hint={kontrola.stav === 'prazdny' ? t('Třeba 19-2000145399/0800 nebo CZ65 0800 0000 1920 0014 5399.') : undefined}
                error={kontrola.stav === 'chyba' ? t('Tohle není platné číslo účtu ani IBAN. Zkus tvar 19-2000145399/0800.') : undefined}>
                <Input id="pok-ucet" value={ucet ?? data.payIban ?? ''} inputMode="text" autoComplete="off" spellCheck={false} className="font-mono"
                  aria-invalid={kontrola.stav === 'chyba' ? true : undefined} onChange={e => setUcet(e.target.value)} />
              </Field>
              <Field id="pok-jmeno" label={t('Jméno majitele účtu')} hint={t('Ukáže se hostovi v bance. Bez diakritiky, nejvýš 35 znaků.')}>
                <Input id="pok-jmeno" value={jmenoUctu} maxLength={35} autoComplete="off" onChange={e => setJmeno(e.target.value)} />
              </Field>
              {kontrola.stav === 'ok' && (
                <div className="sm:col-span-2 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
                  {spayd && <QrNahled spayd={spayd} popisek={t('Náhledový QR kód pro zkušební platbu {castka}', { castka: price(1) })} />}
                  <div className="min-w-0 space-y-1.5">
                    <p className="note note-ok flex items-start gap-2 px-4 py-2.5 text-sm" role="status">
                      <Icon name="check" size={16} className="mt-0.5 shrink-0" />
                      <span className="min-w-0">{kontrola.zCislaUctu ? t('Platný účet. IBAN:') : t('Platný IBAN:')} <span className="font-mono [overflow-wrap:anywhere]" data-iban>{ibanSeMezerami(kontrola.iban)}</span></span>
                    </p>
                    <p className="t-meta text-pretty">{t('Zkušební platba {castka}: naskenuj ji v bankovní aplikaci a zkontroluj příjemce. Nic se neodešle, dokud platbu sám nepotvrdíš.', { castka: price(1) })}</p>
                  </div>
                </div>
              )}
              <div className="sm:col-span-2">
                <Button type="submit" variant="accent" className="w-full sm:w-auto" loading={ukladam} disabled={kontrola.stav === 'chyba' || (!rozepsanyUcet && !rozepsanyJmeno)}>{t('Uložit účet')}</Button>
              </div>
            </form>
          </Card>

          <Card as="section" aria-labelledby="pok-pokl-t">
            <h2 id="pok-pokl-t" className="t-card">{t('Pokladna a účtenka')}</h2>
            <ul className="list mt-2">
              <SwitchRow title={t('Jsem plátce DPH')} checked={data.vatPayer} disabled={ukladam}
                hint={t('Neplátce DPH sazby v menu nevyplňuje a účtenka DPH neuvádí. Zapni to jen jako plátce, u položek menu pak půjde zvolit sazba.')}
                onChange={v => void uloz({ vatPayer: v }, v ? t('Terminál počítá s DPH.') : t('Terminál počítá bez DPH.'))} />
              <SwitchRow title={t('Po odeslání objednávky nabídnout tisk bonu')} checked={data.bonPrint === true} disabled={ukladam}
                hint={t('Pro bar nebo kuchyň bez obrazovky stanice. Po „Odeslat“ se na účtu objeví tlačítko Vytisknout bon; z obrazovky stanice jde bon vytisknout vždy.')}
                onChange={v => void uloz({ bonPrint: v }, v ? t('Po odeslání se nabídne tisk bonu.') : t('Tisk bonu se po odeslání nenabízí.'))} />
            </ul>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="pok-zaokr" label={t('Zaokrouhlení hotovosti')} hint={t('Zaokrouhluje se jen platba hotově; QR Platba a spropitné ne.')}>
                <Select id="pok-zaokr" value={data.cashRounding} disabled={ukladam}
                  onChange={e => void uloz({ cashRounding: e.target.value }, t('Zaokrouhlení je uložené.'))}>
                  <option value="nearest">{t('Na nejbližší celé číslo')}</option>
                  <option value="up">{t('Vždy nahoru')}</option>
                  <option value="down">{t('Vždy dolů')}</option>
                  <option value="none">{t('Bez zaokrouhlení')}</option>
                </Select>
              </Field>
              <Field id="pok-papir" label={t('Papír pro tisk účtenek a bonů')} hint={t('Tiskne se přes prohlížeč na tiskárnu připojenou k tabletu nebo počítači. Účtenka i bon se přizpůsobí šířce papíru.')}>
                <Select id="pok-papir" value={data.receiptWidth ?? '80'} disabled={ukladam}
                  onChange={e => void uloz({ receiptWidth: e.target.value }, t('Papír pro tisk je uložený.'))}>
                  <option value="80">{t('Páska 80 mm (výchozí)')}</option>
                  <option value="58">{t('Páska 58 mm')}</option>
                  <option value="a5">{t('List A5')}</option>
                  <option value="a4">{t('List A4')}</option>
                </Select>
              </Field>
              <Field id="pok-menu" label={t('Menu, které se prodává')} hint={t('Výchozí je menu z klientské sekce. Položky se na dlaždice berou odtud.')}>
                <Select id="pok-menu" value={data.terminalBoardId == null ? '' : String(data.terminalBoardId)} disabled={ukladam}
                  onChange={e => void uloz({ terminalBoardId: e.target.value === '' ? null : Number(e.target.value) }, t('Menu Terminálu je uložené.'))}>
                  <option value="">{t('Menu klientské sekce (výchozí)')}{data.terminalBoardId == null && data.effectiveBoard ? ` — ${data.effectiveBoard.name}` : ''}</option>
                  {menuDesky.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </Field>
              <Field id="pok-paticka" label={t('Patička účtenky')} hint={t('Krátký text pod účtenkou, třeba poděkování nebo Wi-Fi.')} className="sm:col-span-2">
                <Textarea id="pok-paticka" rows={2} maxLength={300} value={paticka ?? data.receiptFooter ?? ''} onChange={e => setPaticka(e.target.value)} />
              </Field>
            </div>
            <div className="mt-3">
              <Button variant="secondary" className="w-full sm:w-auto" loading={ukladam} disabled={paticka == null || paticka.trim() === (data.receiptFooter ?? '')}
                onClick={() => void uloz({ receiptFooter: (paticka ?? '').trim() }, t('Patička účtenky je uložená.')).then(ok => { if (ok) setPaticka(null); })}>{t('Uložit patičku')}</Button>
            </div>
          </Card>

          <Card as="section" aria-labelledby="pok-eet-t">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="pok-eet-t" className="t-card">{t('EET 2.0 (volitelné)')}</h2>
              <Chip size="sm" tone="muted">{t('Zatím nepovinné')}</Chip>
            </div>
            <p className="t-meta mt-1 text-pretty">{t('Evidence tržeb podle zákona č. 180/2026 Sb. Terminál funguje naplno i bez ní. Zapni ji, až budeš chtít tržby evidovat; nastavení vede kontrolní seznam níž.')}</p>
            <ul className="list mt-2">
              <SwitchRow title={t('Chci evidovat tržby (EET)')} checked={data.eetEnabled} disabled={ukladam}
                onChange={v => void uloz({ eetEnabled: v }, v ? t('Evidence tržeb je zapnutá.') : t('Evidence tržeb je vypnutá.')).then(() => setEetVerze(x => x + 1))} />
            </ul>
            {!data.eetEnabled && <EetCekajiciPriVypnuti verze={eetVerze} />}
            {data.eetEnabled && (
              <>
                <EetKroky verze={eetVerze} />
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field id="pok-eet-prov" label={t('ID provozovny')}>
                    <Input id="pok-eet-prov" value={eetProv ?? data.eetProvozovna ?? ''} maxLength={20} inputMode="numeric" autoComplete="off" onChange={e => setEetProv(e.target.value)} />
                  </Field>
                  <Field id="pok-eet-pok" label={t('ID pokladny')}>
                    <Input id="pok-eet-pok" value={eetPok ?? data.eetPokladna ?? ''} maxLength={20} autoComplete="off" onChange={e => setEetPok(e.target.value)} />
                  </Field>
                </div>
                <div className="mt-3">
                  <Button variant="secondary" className="w-full sm:w-auto" loading={ukladam}
                    disabled={(eetProv == null || eetProv.trim() === (data.eetProvozovna ?? '')) && (eetPok == null || eetPok.trim() === (data.eetPokladna ?? ''))}
                    onClick={() => void uloz({ eetProvozovna: (eetProv ?? data.eetProvozovna ?? '').trim(), eetPokladna: (eetPok ?? data.eetPokladna ?? '').trim() }, t('Údaje pro EET jsou uložené.')).then(ok => { if (ok) { setEetProv(null); setEetPok(null); setEetVerze(x => x + 1); } })}>{t('Uložit údaje pro EET')}</Button>
                </div>
                <EetCertifikat hlas={hlas} onZmena={() => setEetVerze(x => x + 1)} />
              </>
            )}
          </Card>
        </>
      )}

      {zdroj === 'none' && (
        <EmptyState icon="receipt" title={t('Zdroj tržeb je vypnutý')} hint={t('Vyber Integrovaný terminál, nebo pokladnu partnera, a tržby se začnou načítat.')} />
      )}

      <Modal open={cil != null} onClose={() => setCil(null)} size="sm"
        title={cil ? t('Přepnout zdroj tržeb na „{zdroj}“?', { zdroj: popisZdroje[cil].titul }) : ''}
        footer={<>
          <Button variant="secondary" onClick={() => setCil(null)}>{t('Zrušit')}</Button>
          <Button variant="primary" onClick={() => void dokoncitPrepnuti()}>{t('Přepnout zdroj')}</Button>
        </>}>
        {cil && (
          <div className="space-y-3">
            <p className="t-meta text-pretty">{t('Tržby počítá vždy jen jeden zdroj. Co se přepnutím změní:')}</p>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-pretty">
              {dusledky[cil].map(d => <li key={d}>{d}</li>)}
            </ul>
          </div>
        )}
      </Modal>
      {toast && <Toast key={toast.id} id={toast.id} message={toast.text} tone={toast.tone === 'bad' ? 'bad' : undefined} onClose={() => setToast(null)} />}
    </div>
  );
}
