import type { RuleSuggestion } from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/field';
import { api } from '@/lib/api';
import { brl } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K } from '@/lib/queries';
import { useSave } from '@/lib/save';

/**
 * Sugestões de regra aprendidas com as suas trocas de categoria (4.3): o mesmo estabelecimento recebeu a
 * mesma categoria de você 2+ vezes e nenhuma regra o cobre. Criar usa a rota normal de regras (fica na
 * auditoria e pode ser editada/desligada depois); dispensar é lembrado e a sugestão não volta.
 */
function useRuleSuggestions(transactionId?: string, enabled = true) {
  return useQuery({
    queryKey: [...K.rules, 'suggestions', transactionId ?? 'all'],
    queryFn: () =>
      api<RuleSuggestion[]>(
        `/api/rule-suggestions${transactionId ? `?transactionId=${encodeURIComponent(transactionId)}` : ''}`,
      ),
    enabled,
  });
}

function previewText(s: RuleSuggestion): string {
  const base = tn(s.matched, '{n} lançamento de “{name}”', '{n} lançamentos de “{name}”', {
    name: s.merchantName,
  });
  if (s.changed === 0) return `${base} · ${t('todos já nesta categoria')}`;
  return `${base} · ${tn(s.changed, '{n} muda · soma {total}', '{n} mudam · soma {total}', { total: brl(s.totalCents) })}`;
}

function useSuggestionActions(onCreated?: () => void) {
  const create = useSave([K.rules, K.transactions, K.reviews, K.statements, K.dashboard], onCreated);
  const dismiss = useSave([K.rules]);
  return {
    create: (s: RuleSuggestion) => create.run('POST', '/api/rules', s.rule),
    dismiss: (s: RuleSuggestion) =>
      dismiss.run('POST', `/api/rule-suggestions/${encodeURIComponent(s.key)}/dismiss`),
    pending: create.pending || dismiss.pending,
    error: create.error ?? dismiss.error,
  };
}

/** Aviso discreto no detalhe do lançamento, logo depois de você trocar a categoria. */
export function SuggestionNotice({ transactionId }: { transactionId: string }) {
  const q = useRuleSuggestions(transactionId);
  // Depois de criar, a sugestão some da lista: fica a confirmação no lugar dela.
  const [asked, setAsked] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const act = useSuggestionActions(() => setCreated(asked));
  const s = q.data?.[0];
  if (created !== null) return <RuleCreated merchant={created} />;
  if (!s) return <FormError message={act.error} />;
  return (
    <div role="status" className="flex flex-col gap-2 rounded-xl bg-chip p-2.5 text-[13px]">
      <span>
        <strong>{t('Criar regra para {merchant}?', { merchant: s.merchantName })}</strong>{' '}
        {t('Você escolheu “{category}” {n} vezes.', { category: s.categoryName, n: s.corrections })}
      </span>
      <span className="text-xs text-muted">{previewText(s)}</span>
      <div className="flex gap-2">
        <Button
          className="min-h-9 px-3"
          disabled={act.pending}
          onClick={() => {
            setAsked(s.merchantName);
            act.create(s);
          }}
        >
          {t('Criar regra')}
        </Button>
        <Button
          variant="ghost"
          className="min-h-9 px-3"
          disabled={act.pending}
          onClick={() => act.dismiss(s)}
        >
          {t('Dispensar')}
        </Button>
      </div>
      <FormError message={act.error} />
    </div>
  );
}

/** Confirmação de regra criada a partir do lançamento (sugestão ou editor). */
export function RuleCreated({ merchant }: { merchant?: string }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-xl bg-chip p-2.5 text-[13px]">
      <Check className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
      <span>
        <strong>{merchant ? t('Regra criada para {merchant}.', { merchant }) : t('Regra criada.')}</strong>{' '}
        {t('Vale para os próximos lançamentos; para mudar ou desligar, vá em Mais › Regras.')}
      </span>
    </div>
  );
}

/** Lista na tela de regras. */
export function SuggestionList() {
  const q = useRuleSuggestions();
  const act = useSuggestionActions();
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <>
      <h3 className="pt-2 font-display font-bold">{t('Sugestões')}</h3>
      <ul aria-label={t('Sugestões de regra')} className="flex flex-col gap-2">
        {list.map((s) => (
          <li key={s.key} className="flex flex-col gap-2 rounded-2xl border border-dashed border-brand p-3">
            <span className="font-semibold">
              {t('“{merchant}” → {category}', { merchant: s.merchantName, category: s.categoryName })}
            </span>
            <span className="text-xs text-muted">
              {t('Você escolheu “{category}” {n} vezes.', { category: s.categoryName, n: s.corrections })}{' '}
              {previewText(s)}
            </span>
            <div className="flex gap-2">
              <Button
                variant="primary"
                className="min-h-9 px-3"
                disabled={act.pending}
                onClick={() => act.create(s)}
              >
                {t('Criar regra')}
              </Button>
              <Button className="min-h-9 px-3" disabled={act.pending} onClick={() => act.dismiss(s)}>
                {t('Dispensar')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <FormError message={act.error} />
    </>
  );
}
