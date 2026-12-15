'use client';

// Editor plánu stolů (oprávnění stoly.upravit): místnosti (přidat, přejmenovat, odebrat) a stoly (přidat, posunout
// tažením nebo šipkami, velikost, otočení, tvar, počet míst, jméno). Každá úprava má viditelné tlačítko; tažení je
// jen rychlejší cesta. Uloží se najednou (PUT /api/terminal/floorplan); stoly se nemažou, jen vypínají.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, ErrorState, Field, Input, Skeleton } from '../../ui';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import type { terminalStore } from '@/lib/terminalStore';
import { Stepper } from './Stepper';
import { Volba } from './spolecne';
import { velikostStolu } from './PlanObrazovka';

type Tvar = 'round' | 'square' | 'rect';
interface EStul { id?: number; key: string; name: string; seats: number; roomKey: string | null; form: Tvar; x: number | null; y: number | null; w: number | null; h: number | null; rot: number; active: boolean }
interface EMistnost { id?: number; key: string; name: string }

const omez = (v: number, a: number, b: number) => Math.max(a, Math.min(b, Math.round(v * 10) / 10));
let dalsiKlic = 0;
const klic = () => `n${++dalsiKlic}`;

export default function EditorPlanu({ store, mistnost, onHotovo }: { store: typeof terminalStore; mistnost: number | null; onHotovo: () => void }) {
  const t = useT('kiosk');
  const [mistnosti, setMistnosti] = useState<EMistnost[] | null>(null);
  const [stoly, setStoly] = useState<EStul[]>([]);
  const [aktivni, setAktivni] = useState<string | null>(null);
  const [vybrany, setVybrany] = useState<string | null>(null);
  const [chyba, setChyba] = useState('');
  const [ukladam, setUkladam] = useState(false);
  const [zmeneno, setZmeneno] = useState(false);
  const plocha = useRef<HTMLDivElement>(null);
  const tah = useRef<{ key: string; dx: number; dy: number; pohnul: boolean } | null>(null);

  const nacti = async () => {
    const r = await store.api<{ rooms: { id: number; name: string; position: number }[]; tables: any[] }>('/api/terminal/floorplan');
    if (!r.ok) { setChyba(r.chyba); return; }
    const ms = [...r.data.rooms].sort((a, b) => a.position - b.position).map(m => ({ id: m.id, key: `r${m.id}`, name: m.name }));
    const seznam = ms.length ? ms : [{ key: klic(), name: t('Hlavní sál') }];
    setMistnosti(seznam);
    setStoly(r.data.tables.map(s => ({
      id: s.id, key: `t${s.id}`, name: s.name, seats: s.seats ?? 2, roomKey: s.roomId != null && ms.some(m => m.id === s.roomId) ? `r${s.roomId}` : seznam[0].key,
      form: (s.form ?? 'rect') as Tvar, x: s.mapX, y: s.mapY, w: s.mapW, h: s.mapH, rot: s.rot ?? 0, active: s.active !== false,
    })));
    setAktivni(mistnost != null && ms.some(m => m.id === mistnost) ? `r${mistnost}` : seznam[0].key);
    setChyba('');
  };
  useEffect(() => { void nacti(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const vMistnosti = useMemo(() => stoly.filter(s => s.active && s.roomKey === aktivni), [stoly, aktivni]);
  const sel = stoly.find(s => s.key === vybrany) ?? null;
  const mist = mistnosti?.find(m => m.key === aktivni) ?? null;
  const uprav = (key: string, z: Partial<EStul>) => { setStoly(cur => cur.map(s => (s.key === key ? { ...s, ...z } : s))); setZmeneno(true); };

  const pridejStul = () => {
    if (!aktivni) return;
    const cislo = stoly.length + 1;
    const key = klic();
    setStoly(cur => [...cur, { key, name: t('Stůl {n}', { n: cislo }), seats: 4, roomKey: aktivni, form: 'square', x: 50, y: 50, w: 14, h: 21, rot: 0, active: true }]);
    setVybrany(key); setZmeneno(true);
  };
  const pridejMistnost = () => {
    const key = klic();
    setMistnosti(cur => [...(cur ?? []), { key, name: t('Místnost {n}', { n: (cur?.length ?? 0) + 1 }) }]);
    setAktivni(key); setVybrany(null); setZmeneno(true);
  };
  const odeberMistnost = () => {
    if (!mistnosti || mistnosti.length < 2 || !aktivni) return;
    const zbyle = mistnosti.filter(m => m.key !== aktivni);
    setStoly(cur => cur.map(s => (s.roomKey === aktivni ? { ...s, roomKey: zbyle[0].key } : s)));
    setMistnosti(zbyle); setAktivni(zbyle[0].key); setVybrany(null); setZmeneno(true);
  };

  const uloz = async () => {
    if (!mistnosti) return;
    setUkladam(true);
    const r = await store.api('/api/terminal/floorplan', { method: 'PUT', body: {
      rooms: mistnosti.map(m => ({ ...(m.id ? { id: m.id } : {}), key: m.key, name: m.name.trim() || t('Místnost') })),
      tables: stoly.map(s => {
        const v = velikostStolu({ mapW: s.w, mapH: s.h, form: s.form, shape: null });
        const mm = mistnosti.find(m => m.key === s.roomKey);
        return { ...(s.id ? { id: s.id } : {}), name: s.name.trim() || t('Stůl'), seats: s.seats, ...(mm?.id ? { roomId: mm.id } : { roomKey: s.roomKey }), form: s.form, x: s.x, y: s.y, w: v.w, h: v.h, rot: s.rot, active: s.active };
      }),
    } });
    setUkladam(false);
    if (!r.ok) { store.hlaska(r.chyba, 'bad'); return; }
    store.hlaska(t('Plán je uložený.'), 'ok');
    onHotovo();
  };

  // Tažení: pozice v % plochy podle ukazatele (střed stolu se drží pod prstem s odstupem, kde se chytil).
  const procenta = (e: React.PointerEvent) => {
    const r = plocha.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 };
  };

  if (chyba && !mistnosti) return <ErrorState title={t('Plán se nenačetl')} hint={chyba} onRetry={() => { void nacti(); }} />;
  if (!mistnosti) return <Skeleton className="h-96" />;
  const mimo = vMistnosti.filter(s => s.x == null || s.y == null);

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <header className="flex items-center gap-2 flex-wrap">
        <Button variant="secondary" icon="chevronLeft" onClick={onHotovo}>{zmeneno ? t('Zrušit') : t('Zpět')}</Button>
        <h2 className="text-[26px] font-bold tracking-tight ml-1 mr-2">{t('Úprava plánu')}</h2>
        <div role="tablist" aria-label={t('Místnosti')} className="flex gap-2 overflow-x-auto scrollbar-none min-w-0">
          {mistnosti.map(m => (
            <button key={m.key} type="button" role="tab" aria-selected={m.key === aktivni} onClick={() => { setAktivni(m.key); setVybrany(null); }}
              className={`min-h-[52px] shrink-0 rounded-full px-5 font-semibold transition ${m.key === aktivni ? 'seg-on' : 'bg-[var(--surface)] border border-[var(--surface-line)] hover:bg-black/[0.03]'}`}>{m.name || t('Místnost')}</button>
          ))}
          <Button variant="secondary" icon="plus" onClick={pridejMistnost}>{t('Místnost')}</Button>
        </div>
        <div className="flex-1" />
        <Button variant="accent" size="lg" icon="check" loading={ukladam} onClick={() => { void uloz(); }}>{t('Uložit plán')}</Button>
      </header>

      <div className="flex-1 min-h-0 flex gap-3">
        <div className="flex-1 min-w-0 min-h-0 flex flex-col items-center">
          <div ref={plocha} role="group" aria-label={t('Plán stolů')}
            className="relative w-full max-h-full rounded-[var(--r-lg)] border border-[var(--surface-line)] bg-[var(--surface)] touch-none select-none"
            style={{ aspectRatio: '3 / 2', backgroundImage: 'radial-gradient(rgba(22,24,26,0.1) 1px, transparent 1px)', backgroundSize: '24px 24px', maxWidth: 'calc((100dvh - 220px) * 1.5)' }}
            onPointerMove={e => {
              const d = tah.current; if (!d) return;
              const p = procenta(e);
              d.pohnul = true;
              uprav(d.key, { x: omez(p.x - d.dx, 2, 98), y: omez(p.y - d.dy, 2, 98) });
            }}
            onPointerUp={() => { tah.current = null; }} onPointerCancel={() => { tah.current = null; }}
            onClick={e => { if (e.target === plocha.current) setVybrany(null); }}>
            {vMistnosti.filter(s => s.x != null && s.y != null).map(s => {
              const v = velikostStolu({ mapW: s.w, mapH: s.h, form: s.form, shape: null });
              const je = s.key === vybrany;
              return (
                <button key={s.key} type="button" aria-pressed={je} aria-label={`${s.name}, ${t('{n, plural, one {# místo} few {# místa} other {# míst}}', { n: s.seats })}`}
                  onPointerDown={e => { const p = procenta(e); tah.current = { key: s.key, dx: p.x - (s.x ?? 50), dy: p.y - (s.y ?? 50), pohnul: false }; setVybrany(s.key); (e.target as HTMLElement).setPointerCapture?.(e.pointerId); }}
                  onPointerMove={e => {
                    const d = tah.current; if (!d || d.key !== s.key) return;
                    const p = procenta(e); d.pohnul = true;
                    uprav(s.key, { x: omez(p.x - d.dx, 2, 98), y: omez(p.y - d.dy, 2, 98) });
                  }}
                  onPointerUp={() => { tah.current = null; }}
                  className="absolute grid place-items-center cursor-grab"
                  style={{ left: `${s.x}%`, top: `${s.y}%`, width: `${v.w}%`, height: `${v.h}%`, minWidth: 56, minHeight: 56, transform: 'translate(-50%, -50%)' }}>
                  <span aria-hidden className={`absolute inset-0 border-2 ${s.form === 'round' ? 'rounded-full' : 'rounded-[var(--r-md)]'} ${je ? 'bg-[#16181A] border-[#16181A]' : 'bg-[var(--surface)] border-[#16181A]/60'}`} style={{ transform: s.rot ? `rotate(${s.rot}deg)` : undefined }} />
                  <span className={`relative text-center leading-tight px-1 ${je ? 'text-white' : ''}`}>
                    <span className="block font-semibold truncate">{s.name}</span>
                    <span className={`${v.w < 9 ? 'sr-only' : 'block'} text-sm tabular-nums ${je ? 'text-white/70' : 'text-black/55'}`}>{t('{n, plural, one {# místo} few {# místa} other {# míst}}', { n: s.seats })}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {mimo.length > 0 && (
            <div className="w-full mt-3 flex items-center gap-2 flex-wrap">
              <p className="t-label mr-1">{t('Stoly mimo plán')}</p>
              {mimo.map(s => <Button key={s.key} variant="secondary" icon="plus" onClick={() => { uprav(s.key, { x: 50, y: 50 }); setVybrany(s.key); }}>{s.name}</Button>)}
            </div>
          )}
        </div>

        <aside className="card w-[320px] shrink-0 p-4 overflow-y-auto space-y-4" aria-label={sel ? t('Stůl') : t('Místnost')}>
          {sel ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <h3 className="t-section">{t('Stůl')}</h3>
                <Button variant="secondary" onClick={() => setVybrany(null)}>{t('Hotovo')}</Button>
              </div>
              <Field label={t('Název stolu')} id="ed-jmeno"><Input id="ed-jmeno" value={sel.name} maxLength={40} onChange={e => uprav(sel.key, { name: e.target.value })} /></Field>
              <div className="flex items-center justify-between gap-2">
                <p className="field-label">{t('Míst')}</p>
                <Stepper value={sel.seats} minusLabel={t('Ubrat místo')} plusLabel={t('Přidat místo')} minusVypnuto={sel.seats <= 1} plusVypnuto={sel.seats >= 40}
                  onMinus={() => uprav(sel.key, { seats: sel.seats - 1 })} onPlus={() => uprav(sel.key, { seats: sel.seats + 1 })} />
              </div>
              <div>
                <p className="field-label mb-1.5">{t('Tvar')}</p>
                <div className="grid grid-cols-3 gap-2">
                  {(['round', 'square', 'rect'] as const).map(f => (
                    <Volba key={f} vybrano={sel.form === f} className="!px-2" onClick={() => {
                      const z = f === 'round' ? { w: 12, h: 18 } : f === 'square' ? { w: 14, h: 21 } : { w: 22, h: 16 };
                      uprav(sel.key, { form: f, ...z });
                    }}>{f === 'round' ? t('Kulatý') : f === 'square' ? t('Čtverec') : t('Obdélník')}</Volba>
                  ))}
                </div>
              </div>
              {(() => { const v = velikostStolu({ mapW: sel.w, mapH: sel.h, form: sel.form, shape: null }); return (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <p className="field-label">{t('Šířka')}</p>
                    <Stepper value={v.w} minusLabel={t('Užší')} plusLabel={t('Širší')} minusVypnuto={v.w <= 4} plusVypnuto={v.w >= 60}
                      onMinus={() => uprav(sel.key, { w: omez(v.w - 2, 4, 60), h: sel.form === 'rect' ? v.h : omez((v.w - 2) * 1.5, 4, 60) })}
                      onPlus={() => uprav(sel.key, { w: omez(v.w + 2, 4, 60), h: sel.form === 'rect' ? v.h : omez((v.w + 2) * 1.5, 4, 60) })} />
                  </div>
                  {sel.form === 'rect' && (
                    <div className="flex items-center justify-between gap-2">
                      <p className="field-label">{t('Výška')}</p>
                      <Stepper value={v.h} minusLabel={t('Nižší')} plusLabel={t('Vyšší')} minusVypnuto={v.h <= 4} plusVypnuto={v.h >= 60}
                        onMinus={() => uprav(sel.key, { h: omez(v.h - 2, 4, 60) })} onPlus={() => uprav(sel.key, { h: omez(v.h + 2, 4, 60) })} />
                    </div>
                  )}
                </>
              ); })()}
              <div className="flex items-center justify-between gap-2">
                <p className="field-label">{t('Otočení')}</p>
                <div className="flex items-center gap-1">
                  <Button variant="secondary" iconOnly icon="undo" aria-label={t('Otočit doleva')} onClick={() => uprav(sel.key, { rot: (sel.rot + 345) % 360 })} />
                  <span className="w-12 text-center tabular-nums font-semibold">{sel.rot}°</span>
                  <Button variant="secondary" iconOnly icon="refresh" aria-label={t('Otočit doprava')} onClick={() => uprav(sel.key, { rot: (sel.rot + 15) % 360 })} />
                </div>
              </div>
              <div>
                <p className="field-label mb-1.5">{t('Posunout')}</p>
                <div className="grid grid-cols-3 gap-2 w-[156px] mx-auto">
                  <span /><Button variant="secondary" iconOnly icon="chevronUp" aria-label={t('Nahoru')} onClick={() => uprav(sel.key, { y: omez((sel.y ?? 50) - 2, 2, 98) })} /><span />
                  <Button variant="secondary" iconOnly icon="chevronLeft" aria-label={t('Doleva')} onClick={() => uprav(sel.key, { x: omez((sel.x ?? 50) - 2, 2, 98) })} />
                  <span />
                  <Button variant="secondary" iconOnly icon="chevronRight" aria-label={t('Doprava')} onClick={() => uprav(sel.key, { x: omez((sel.x ?? 50) + 2, 2, 98) })} />
                  <span /><Button variant="secondary" iconOnly icon="chevron" aria-label={t('Dolů')} onClick={() => uprav(sel.key, { y: omez((sel.y ?? 50) + 2, 2, 98) })} /><span />
                </div>
              </div>
              <Button variant="danger" icon="trash" className="w-full" onClick={() => { uprav(sel.key, { active: false }); setVybrany(null); }}>{t('Odebrat stůl')}</Button>
            </>
          ) : mist && (
            <>
              <h3 className="t-section">{t('Místnost')}</h3>
              <Field label={t('Název místnosti')} id="ed-mistnost">
                <Input id="ed-mistnost" value={mist.name} maxLength={40} onChange={e => { const v = e.target.value; setMistnosti(cur => (cur ?? []).map(m => (m.key === mist.key ? { ...m, name: v } : m))); setZmeneno(true); }} />
              </Field>
              <Button variant="primary" icon="plus" size="lg" className="w-full" onClick={pridejStul}>{t('Přidat stůl')}</Button>
              <p className="t-meta flex gap-2"><Icon name="info" size={16} className="shrink-0 mt-0.5" />{t('Klepni na stůl a uprav ho vpravo. Tažením ho přesuneš rychleji.')}</p>
              <p className="t-meta tabular-nums">{t('Stolů v místnosti: {n}', { n: vMistnosti.length })}</p>
              {mistnosti.length > 1 && <Button variant="danger" icon="trash" className="w-full" onClick={odeberMistnost}>{t('Odebrat místnost')}</Button>}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
