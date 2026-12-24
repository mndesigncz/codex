'use client';

import React from 'react';
import { Icon } from '../Icons';

// Řádek seznamu Managera 2: vlevo obrázek/ikona, uprostřed titulek a
// meta řádek, vpravo číslo, doplněk a akce. Seznam = <ul className="list">
// se ListRow jako <li>; linky mezi řádky kreslí .list, ne každý řádek zvlášť.
//
// Proč pevné šířky u čísel a akcí: dokud si každý řádek sázel vlastní
// grid s `auto` sloupci, skončila každá číselná hodnota na jiném místě —
// 320 b., 140 b. a 880 b. se vodorovně houpaly o desítky pixelů a seznam
// se nedal přečíst očima po sloupci. `auto` se sází v každém řádku zvlášť;
// jediné, co drží sloupec svisle, je pevná šířka a `tabular-nums`.

export function ListRow({
  lead, title, meta, detail, value, valueMeta, aside, actions, right,
  onClick, href, chevron, className = '', as, akceVRadku = false, telefon, rozbaleno,
}: {
  lead?: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  /** Třetí řádek pod meta, který se zalamuje (ne zkracuje) — třeba kdo je s tebou na směně. */
  detail?: React.ReactNode;
  /** Hlavní číslo řádku — sloupec pevné šířky, zarovnaný doprava, tabulkové číslice. */
  value?: React.ReactNode;
  /** Druhý řádek pod číslem (menší, tišší). */
  valueMeta?: React.ReactNode;
  /** Doplňková informace vpravo; na mobilu se schová, ať řádek nekřičí. */
  aside?: React.ReactNode;
  /** Tlačítka řádku. Nejvýš dvě: jedna hlavní a jedna tichá. */
  actions?: React.ReactNode;
  /** Volný pravý slot (chip, stav) pro řádky bez čísla a bez akcí. */
  right?: React.ReactNode;
  onClick?: () => void;
  href?: string;
  /** Šipka vpravo — jen když řádek někam vede. Doplní se sama u onClick/href. */
  chevron?: boolean;
  className?: string;
  as?: 'li' | 'div';
  /** Na telefonu zůstanou akce v prvním řádku vedle názvu (jen ikonové „···"); chip ze `right` jde pod ně.
   *  Bez toho je u řádku s chipem a menu druhý řádek jen kvůli jedné ikoně. Číslo (`value`) stojí před nimi. */
  akceVRadku?: boolean;
  /** Druhý řádek jen na telefonu (do 640 px) na ose textu — když tam ovládání stojí jinak než na počítači
   *  (Sklad: − 14 ks + a stav vpravo). Číslo s třídou `list-cislo` tam nahradí `value`; na počítači totéž nesou `value`, `detail` a `actions`. */
  telefon?: React.ReactNode;
  /** Řádek, který klepnutím rozbalí ovládání pod sebou (Sklad na telefonu, N68): šipka míří dolů / nahoru
   *  místo doprava a tlačítko nese `aria-expanded`. Bez toho nic nenaznačovalo, že řádek jde otevřít. */
  rozbaleno?: boolean;
}) {
  const interactive = !!(onClick || href);
  const Tag = (as ?? 'li') as any;
  const maCislo = value != null || valueMeta != null;
  // v4 (P15, V4): číslo stojí MIMO ocas — na telefonu tak zůstane v prvním řádku vpravo
  // (zarovnané na R, se šipkou R − 28) a do druhého řádku jdou jen chipy a akce. Dřív se
  // s ocasem odlomilo pod text a sedělo vlevo („4 lidé" jako třetí řádek, částka pod textem).
  // Na počítači je ocas `display: contents`, takže pořadí sloupců (číslo, doplněk, akce) platí dál.
  // S tichým doplňkem (`aside`, na telefonu skrytý) taky: jinak by „···“ stálo samo na druhém řádku (Návody).
  const akceMimoOcas = akceVRadku && !!actions;
  const maOcas = aside != null || !!right || (!!actions && !akceMimoOcas);
  // Ocas jen se skrytým doplňkem (i když akce stojí v prvním řádku): bez toho zbyl pod textem prázdný řádek (Návody).
  const jenDoplnek = aside != null && !right && (!actions || akceMimoOcas);
  const inner = (
    <>
      {/* v4 (V4): úvodní prvek drží nahoře u titulu (vysoký řádek ho nenechá plavat uprostřed textu);
          na telefonu je to první sloupec mřížky řádku a druhý řádek (ocas) začíná na OSE TEXTU, ne pod ním. */}
      {lead && <span className="list-lead shrink-0 flex items-center">{lead}</span>}
      <span className="list-text min-w-0 flex-1">
        {/* v4 (V4): titul smí na dva řádky — s hodnotou v témže řádku by se jinak useknul („Po 19. října · 07:"). */}
        <span className="list-titul block font-medium text-[15px] leading-snug text-[#16181A] line-clamp-2 break-words">{title}</span>
        {meta && <span className="block text-[13px] text-black/55 leading-snug mt-0.5 truncate">{meta}</span>}
        {detail && <span className="block text-[13px] text-black/55 leading-snug mt-0.5 text-pretty">{detail}</span>}
      </span>
      {/* Ocas řádku. Na počítači je `display: contents`, takže číslo, doplněk
          a akce sedí ve svých svislých sloupcích. Na mobilu se z něj stane
          samostatný druhý řádek — jinak by se na 390 px jméno ořezalo na
          „Pet…" a z přehledného seznamu by zbyla drť. */}
      {/* Prázdný ocas nekreslíme vůbec. Na telefonu má `.list-tail` šířku
          celého řádku (flex: 1 1 100 %), takže i prázdný zabral vlastní
          řádek a odlomil šipku pod položku — widgety to obcházely vlastní
          třídou, která prázdný ocas skrývala. Ocas jen s doplňkem dostane
          `list-tail-tichy`: doplněk je pod `lg` skrytý, na telefonu by
          z ocasu zbyl prázdný druhý řádek. */}
      {maCislo && (
        <span className="list-value shrink-0">
          {value != null && <span className="block font-bold text-[15px] leading-snug text-[#16181A]">{value}</span>}
          {valueMeta != null && <span className="block text-[13px] text-black/55 leading-snug mt-0.5">{valueMeta}</span>}
        </span>
      )}
      {maOcas && <span className={`list-tail${jenDoplnek ? ' list-tail-tichy' : ''}${actions && !right && !akceMimoOcas ? ' list-tail-akce' : ''}${right && akceMimoOcas ? ' list-tail-stav' : ''}`}>
        {/* Doplněk se zapíná až od `lg`, ne od `md`.
            Na 768 px se objevil, ale řádek na něj místo neměl: pevné sloupce
            (číslo 7rem + doplněk 8,5rem) plus ikona, akce a šipka vytlačily
            jméno, které je `flex-1`, na nulovou šířku. Na iPadu tak seznam
            zákazníků neukazoval žádná jména — jen iniciály a čísla.
            Naměřeno: 768 px → jméno 0 px, 1024 px → 250 px. */}
        {aside != null && <span className="list-aside shrink-0 hidden lg:block text-[13px] text-black/55">{aside}</span>}
        {/* Bez `shrink-0`: když je obsah širší než řádek (dva chipy v polštině na 320 px), span se smí
            zúžit a vnořený `flex-wrap` chipy zalomí — s `shrink-0` měl šířku obsahu a karta přetékala
            (sonda k84-dochazka V4 v CI, kde písmo vychází o pár px širší). Co se vejde, vypadá stejně. */}
        {right && <span className="min-w-0 max-w-full flex items-center gap-2 text-right">{right}</span>}
        {actions && !akceMimoOcas && <span className="list-actions shrink-0">{actions}</span>}
      </span>}
      {akceMimoOcas && <span className="list-actions list-actions-radek shrink-0">{actions}</span>}
      {telefon && <span className="list-telefon">{telefon}</span>}
      {/* Šipka stojí v DOM za ocasem (na počítači je tak poslední sloupec),
          ale na telefonu ji globals.css posune `order` před ocas — sedí
          vedle názvu a ocas se odlomí až pod ni. */}
      {/* Box 20 končí na R, 8 od hodnoty (V4) — ve všech řádcích tentýž svislý sloupec. */}
      {(chevron ?? interactive) && <span aria-hidden className="list-sipka"><Icon name="chevron" size={16}
        className={rozbaleno === undefined ? '-rotate-90 text-black/30' : `transition-transform text-black/45 ${rozbaleno ? 'rotate-180' : ''}`} /></span>}
    </>
  );
  const cls = `list-row ${interactive ? 'list-row-tap' : ''} ${className}`;
  if (href) return <Tag className="contents"><a href={href} className={cls}>{inner}</a></Tag>;
  // Tlačítku dává odsazení, přesah podkladu a šířku globals.css
  // (`button:where(.list-row-tap)`) — preflight mu je jinak vynuluje.
  // `w-full` sem nepatří: přebil by šířku a řádek by ujel o přesah doleva.
  if (onClick) return <Tag className="contents"><button type="button" onClick={onClick} aria-expanded={rozbaleno} className={`${cls} text-left`}>{inner}</button></Tag>;
  return <Tag className={cls}>{inner}</Tag>;
}

export default ListRow;
