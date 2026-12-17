'use client';

// Úprava stolů (oprávnění stoly.upravit): jednoduchý seznam. Přejmenovat, počet míst, místnost (když jsou), přidat,
// odebrat (stůl se jen vypne, účty na něj odkazují) a posunout nahoru/dolů = ruční pořadí dlaždic. „Seřadit automaticky“
// ruční pořadí smaže (Pódium, čísla, ostatní). Uloží se najednou (PUT /api/terminal/floorplan); půdorys se nemění.
import { useEffect, useState } from 'react';
import { Button, ErrorState, Input, Select, Skeleton } from '../../ui';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import type { terminalStore } from '@/lib/terminalStore';
import { poradiDlazdic, seradPrirozene, maRucniPoradi } from '@/lib/terminalPlanRozlozeni';
import { Stepper } from './Stepper';

type Tvar = 'round' | 'square' | 'rect';
interface EStul { id?: number; key: string; name: string; seats: number; roomId: number | null; form: Tvar; x: number | null; y: number | null; w: number | null; h: number | null; rot: number; active: boolean; tileOrder: number | null }
interface EMistnost { id: number; name: string }

let dalsiKlic = 0;
const klic = () => `n${++dalsiKlic}`;

export default function EditorPlanu({ store, onHotovo }: { store: typeof terminalStore; mistnost?: number | null; onHotovo: () => void }) {
  const t = useT('kiosk');
  const [mistnosti, setMistnosti] = useState<EMistnost[] | null>(null);
  const [stoly, setStoly] = useState<EStul[]>([]);
  const [rucni, setRucni] = useState(false);
  const [chyba, setChyba] = useState('');
  const [ukladam, setUkladam] = useState(false);
  const [zmeneno, setZmeneno] = useState(false);

  const nacti = async () => {
    const r = await store.api<{ rooms: { id: number; name: string; position: number }[]; tables: any[] }>('/api/terminal/floorplan');
    if (!r.ok) { setChyba(r.chyba); return; }
    const ms = [...r.data.rooms].sort((a, b) => a.position - b.position).map(m => ({ id: m.id, name: m.name }));
    const seznam: EStul[] = r.data.tables.filter(s => s.active !== false).map(s => ({
      id: s.id, key: `t${s.id}`, name: s.name, seats: s.seats ?? 2, roomId: s.roomId != null && ms.some(m => m.id === s.roomId) ? s.roomId : null,
      form: (s.form ?? 'rect') as Tvar, x: s.mapX, y: s.mapY, w: s.mapW, h: s.mapH, rot: s.rot ?? 0, active: true, tileOrder: s.tileOrder ?? null,
    }));
    setMistnosti(ms);
    setRucni(maRucniPoradi(seznam.map(s => ({ id: s.id!, name: s.name, tileOrder: s.tileOrder }))));
    setStoly(poradiDlazdic(seznam.map(s => ({ id: s.id!, name: s.name, tileOrder: s.tileOrder, s }))).map(x => x.s));
    setChyba('');
  };
  useEffect(() => { void nacti(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const uprav = (key: string, z: Partial<EStul>) => { setStoly(cur => cur.map(s => (s.key === key ? { ...s, ...z } : s))); setZmeneno(true); };
  const posun = (i: number, d: -1 | 1) => {
    setStoly(cur => { const j = i + d; if (j < 0 || j >= cur.length) return cur; const n = [...cur]; [n[i], n[j]] = [n[j], n[i]]; return n; });
    setRucni(true); setZmeneno(true);
  };
  const seradAuto = () => { setStoly(cur => seradPrirozene(cur.map((s, i) => ({ id: i, name: s.name, s }))).map(x => x.s)); setRucni(false); setZmeneno(true); };
  const pridej = () => {
    const cisla = stoly.map(s => s.name.trim()).filter(n => /^\d+$/.test(n)).map(Number);
    setStoly(cur => [...cur, { key: klic(), name: String((cisla.length ? Math.max(...cisla) : 0) + 1), seats: 4, roomId: mistnosti?.[0]?.id ?? null, form: 'square', x: null, y: null, w: null, h: null, rot: 0, active: true, tileOrder: null }]);
    setZmeneno(true);
  };
  const odeber = (s: EStul) => {
    // Nový (neuložený) stůl se jen zahodí, uložený se vypne.
    setStoly(cur => (s.id == null ? cur.filter(x => x.key !== s.key) : cur.map(x => (x.key === s.key ? { ...x, active: false } : x))));
    setZmeneno(true);
  };

  const uloz = async () => {
    setUkladam(true);
    const videt = stoly.filter(s => s.active);
    const r = await store.api('/api/terminal/floorplan', { method: 'PUT', body: {
      tables: stoly.map(s => ({
        ...(s.id != null ? { id: s.id } : {}), name: s.name.trim() || t('Stůl'), seats: s.seats, roomId: s.roomId, form: s.form,
        x: s.x, y: s.y, w: s.w, h: s.h, rot: s.rot, active: s.active, tileOrder: rucni && s.active ? videt.indexOf(s) : null,
      })),
    } });
    setUkladam(false);
    if (!r.ok) { store.hlaska(r.chyba, 'bad'); return; }
    store.hlaska(t('Stoly jsou uložené.'), 'ok');
    onHotovo();
  };

  if (chyba && !mistnosti) return <ErrorState title={t('Stoly se nenačetly')} hint={chyba} onRetry={() => { void nacti(); }} />;
  if (!mistnosti) return <Skeleton className="h-96" />;
  const videt = stoly.filter(s => s.active);

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <header className="flex items-center gap-2 flex-wrap">
        <Button variant="secondary" icon="chevronLeft" onClick={onHotovo}>{zmeneno ? t('Zrušit') : t('Zpět')}</Button>
        <h2 className="text-[26px] font-bold tracking-tight ml-1 mr-2">{t('Upravit stoly')}</h2>
        <div className="flex-1" />
        <Button variant="secondary" icon="refresh" onClick={seradAuto}>{t('Seřadit automaticky')}</Button>
        <Button variant="accent" size="lg" icon="check" loading={ukladam} onClick={() => { void uloz(); }}>{t('Uložit stoly')}</Button>
      </header>
      <p className="t-meta flex gap-2"><Icon name="info" size={16} className="shrink-0 mt-0.5" />{rucni ? t('Pořadí dlaždic je ruční. Šipkami stoly posuneš, tlačítkem Seřadit automaticky se vrátí výchozí pořadí.') : t('Pořadí dlaždic je automatické: Pódium, čísla, ostatní. Šipkami ho změníš ručně.')}</p>

      <ul className="space-y-2" aria-label={t('Stoly')}>
        {videt.map((s, i) => (
          <li key={s.key} className="card p-3 flex items-center gap-3 flex-wrap">
            <span className="w-8 text-center tabular-nums text-black/60 font-semibold" aria-hidden>{i + 1}</span>
            <Button variant="secondary" iconOnly icon="chevronUp" aria-label={t('Posunout {stul} nahoru', { stul: s.name })} disabled={i === 0} onClick={() => posun(i, -1)} />
            <Button variant="secondary" iconOnly icon="chevron" aria-label={t('Posunout {stul} dolů', { stul: s.name })} disabled={i === videt.length - 1} onClick={() => posun(i, 1)} />
            <Input className="flex-1 min-w-[160px]" aria-label={t('Název stolu')} value={s.name} maxLength={40} onChange={e => uprav(s.key, { name: e.target.value })} />
            <div className="flex items-center gap-2">
              <span className="text-sm text-black/60">{t('Míst')}</span>
              <Stepper value={s.seats} minusLabel={t('Ubrat místo')} plusLabel={t('Přidat místo')} minusVypnuto={s.seats <= 1} plusVypnuto={s.seats >= 40}
                onMinus={() => uprav(s.key, { seats: s.seats - 1 })} onPlus={() => uprav(s.key, { seats: s.seats + 1 })} />
            </div>
            {mistnosti.length > 0 && (
              <Select aria-label={t('Místnost')} className="w-[170px]" value={s.roomId ?? ''} onChange={e => uprav(s.key, { roomId: e.target.value === '' ? null : Number(e.target.value) })}>
                {mistnosti.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            )}
            <Button variant="danger" iconOnly icon="trash" aria-label={t('Odebrat stůl {stul}', { stul: s.name })} onClick={() => odeber(s)} />
          </li>
        ))}
      </ul>
      <div><Button variant="primary" icon="plus" size="lg" onClick={pridej}>{t('Přidat stůl')}</Button></div>
    </div>
  );
}
