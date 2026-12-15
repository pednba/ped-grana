import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const TONES = {
  rec: 'border-rec text-rec',
  desp: 'border-desp text-desp',
  warn: 'border-warn text-warn',
  crit: 'border-crit text-crit',
  exc: 'border-exc text-exc',
  brand: 'border-brand text-brand',
  pers: 'border-pers text-pers',
  dep: 'border-dep text-dep',
  ai: 'border-ai bg-ai-bg text-ai',
} as const;

/** Selo (DESIGN.md): raio 9 px, Inter 11/600, borda e texto na cor do significado. */
export function Badge({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-[9px] border px-1.5 py-px text-[11px] font-semibold whitespace-nowrap',
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}
