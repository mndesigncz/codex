'use client';

// QR kód kreslený na tabletu (knihovna `qrcode`, žádný požadavek na server) — QR Platba i odkaz na účtenku
// fungují i bez internetu. Tmavé moduly na bílém podkladu v každém motivu: čtečka v telefonu potřebuje kontrast.
import { useMemo } from 'react';
import QRCode from 'qrcode';

const OKRAJ = 3;

export function QrKod({ text, popisek, className = '' }: { text: string; popisek: string; className?: string }) {
  const kod = useMemo(() => {
    try {
      const q = QRCode.create(text, { errorCorrectionLevel: 'M' });
      const n = q.modules.size;
      const data = q.modules.data as unknown as ArrayLike<number>;
      // Souvislé tmavé úseky v řádku jako jeden obdélník: z ~600 modulů vyjde pár stovek znaků cesty.
      let d = '';
      for (let y = 0; y < n; y++) {
        let x = 0;
        while (x < n) {
          if (!data[y * n + x]) { x++; continue; }
          let delka = 1;
          while (x + delka < n && data[y * n + x + delka]) delka++;
          d += `M${x + OKRAJ} ${y + OKRAJ}h${delka}v1h-${delka}z`;
          x += delka;
        }
      }
      return { n, d };
    } catch { return null; }
  }, [text]);
  if (!kod) return null;
  const strana = kod.n + OKRAJ * 2;
  return (
    <svg viewBox={`0 0 ${strana} ${strana}`} role="img" aria-label={popisek} shapeRendering="crispEdges"
      className={`rounded-[var(--r-md)] ${className}`} style={{ background: '#fff' }}>
      <path d={kod.d} fill="#16181A" />
    </svg>
  );
}
