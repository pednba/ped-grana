import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { t } from '@/lib/i18n';

/** Folha inferior (DESIGN.md): raio 20 px, fecha com Esc, toque no fundo ou X. */
export function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    panel.current?.querySelector<HTMLElement>('input, select, button:not([data-sheet-close])')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90dvh] w-full max-w-xl flex-col rounded-t-[20px] bg-panel pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-2">
          <h2 id={titleId} className="font-display text-lg font-bold">
            {title}
          </h2>
          <button
            aria-label={t('Fechar')}
            data-sheet-close
            onClick={onClose}
            className="flex min-h-11 w-11 items-center justify-center text-muted"
          >
            <X size={20} />
          </button>
        </div>
        <div className="flex flex-col gap-3 overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}
