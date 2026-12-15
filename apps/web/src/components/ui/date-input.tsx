import { CalendarDays } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/lib/i18n';
import { Input } from './input';

/**
 * Campo de data sempre em dd/mm/aaaa (ou mm/aaaa com `month`). O `<input type="date">` nativo segue o
 * idioma do navegador, não o da página: num Chrome em inglês mostrava mês/dia. O valor trocado com o resto
 * do app continua ISO (AAAA-MM-DD ou AAAA-MM); o botão de calendário abre o seletor nativo.
 */
export function DateInput({
  id,
  value,
  onChange,
  min,
  max,
  month = false,
  'aria-label': ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (iso: string) => void;
  min?: string;
  max?: string;
  month?: boolean;
  'aria-label'?: string;
}) {
  const [text, setText] = useState(() => toText(value, month));
  const picker = useRef<HTMLInputElement>(null);
  // Valor mudado de fora (preset, limpar): reflete no texto.
  useEffect(() => {
    setText((t) => (toIso(t, month) === value ? t : toText(value, month)));
  }, [value, month]);

  const iso = toIso(text, month);
  const outOfRange = !!iso && ((!!min && iso < min) || (!!max && iso > max));
  const invalid = (text.length > 0 && !iso) || outOfRange;

  const change = (raw: string) => {
    const t = mask(raw, month);
    setText(t);
    const v = toIso(t, month);
    if (!t) onChange('');
    else if (v && !(min && v < min) && !(max && v > max)) onChange(v);
  };

  return (
    <div className="relative">
      <Input
        id={id}
        aria-label={ariaLabel}
        inputMode="numeric"
        placeholder={month ? t('mm/aaaa') : t('dd/mm/aaaa')}
        aria-invalid={invalid || undefined}
        className={cn('pr-11', invalid && 'border-desp focus:border-desp')}
        value={text}
        onChange={(e) => change(e.target.value)}
      />
      <button
        type="button"
        aria-label={t('Abrir calendário')}
        tabIndex={-1}
        className="absolute top-0 right-0 flex min-h-11 w-11 items-center justify-center text-muted"
        onClick={() => {
          const el = picker.current;
          if (!el) return;
          try {
            el.showPicker();
          } catch {
            el.focus();
          }
        }}
      >
        <CalendarDays size={18} />
      </button>
      <input
        ref={picker}
        type={month ? 'month' : 'date'}
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bottom-0 h-0 w-0 opacity-0"
        value={value}
        min={min}
        max={max}
        onChange={(e) => {
          setText(toText(e.target.value, month));
          onChange(e.target.value);
        }}
      />
    </div>
  );
}

/** AAAA-MM-DD → dd/mm/aaaa (AAAA-MM → mm/aaaa). */
export function toText(iso: string, month = false): string {
  if (month) {
    const m = /^(\d{4})-(\d{2})$/.exec(iso);
    return m ? `${m[2]}/${m[1]}` : '';
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** Texto completo e válido → ISO; senão ''. Aceita também ISO colado. */
export function toIso(text: string, month = false): string {
  const t = text.trim();
  if (month) {
    if (/^\d{4}-\d{2}$/.test(t)) return validMonth(t) ? t : '';
    const m = /^(\d{2})\/(\d{4})$/.exec(t);
    const iso = m ? `${m[2]}-${m[1]}` : '';
    return iso && validMonth(iso) ? iso : '';
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return validDay(t) ? t : '';
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  const iso = m ? `${m[3]}-${m[2]}-${m[1]}` : '';
  return iso && validDay(iso) ? iso : '';
}

const validMonth = (ym: string) => {
  const mm = Number(ym.slice(5, 7));
  return mm >= 1 && mm <= 12;
};
const validDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

/** Digitação: só números, barras inseridas sozinhas; ISO colado passa direto. */
function mask(raw: string, month: boolean): string {
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(raw.trim())) return toText(raw.trim(), month) || raw.trim();
  const d = raw.replace(/\D/g, '').slice(0, month ? 6 : 8);
  if (month) return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
  if (d.length > 4) return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
  if (d.length > 2) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return d;
}
