import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useBackLayer } from '@/lib/back';
import { cn } from '@/lib/cn';
import { t } from '@/lib/i18n';

/**
 * Folha inferior (DESIGN.md): raio 20 px, fecha com Esc, toque no fundo, X ou o voltar do Android.
 * `covered`: outra folha abriu por cima (ex.: o lançamento a partir da Revisão). Esta continua montada,
 * só invisível, para manter a rolagem e o que estava preenchido ao voltar.
 */
export function Sheet({
  title,
  onClose,
  children,
  covered = false,
  header,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  covered?: boolean;
  /** Fica fixo logo abaixo do título, fora da rolagem (ex.: a busca da Revisão). */
  header?: ReactNode;
  /** Fica fixo embaixo, fora da rolagem (ex.: a barra de ação em massa da Revisão). */
  footer?: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  useBackLayer(true, onClose);
  useEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>('input, select, button:not([data-sheet-close])')
      ?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (covered) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, covered]);
  return (
    <div
      className={cn(
        'fixed inset-0 z-50 flex items-end justify-center bg-black/40',
        covered && 'pointer-events-none invisible',
      )}
      aria-hidden={covered || undefined}
      onClick={onClose}
    >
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
        {header && <div className="flex flex-col gap-2 border-b border-line px-4 py-2">{header}</div>}
        <div className="flex flex-col gap-3 overflow-y-auto p-4">{children}</div>
        {footer && <div className="border-t border-line px-4 py-2">{footer}</div>}
      </div>
    </div>
  );
}
