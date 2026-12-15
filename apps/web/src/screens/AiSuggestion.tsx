import type { AiReviewDetail, ReviewItem } from '@ped/shared';
import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/field';
import { t } from '@/lib/i18n';
import { K } from '@/lib/queries';
import { useSave } from '@/lib/save';

/** Sugestão da IA abaixo do limite de confiança: aceitar (vale para todos do estabelecimento) ou recusar. */
export function AiSuggestionActions({ item }: { item: Pick<ReviewItem, 'id' | 'version' | 'detail'> }) {
  const save = useSave([K.reviews, K.transactions, K.dashboard, K.ai]);
  const d = item.detail as unknown as AiReviewDetail | null;
  if (!d?.categoryId) return null;
  const decide = (accept: boolean) =>
    save.run('POST', `/api/reviews/${item.id}/ai-category`, { version: item.version, accept });
  return (
    <div
      className="flex flex-col gap-2 rounded-xl bg-ai-bg p-2.5"
      role="group"
      aria-label={t('Sugestão da IA')}
    >
      <span className="text-sm">
        {t('A IA sugere')} <strong>{d.categoryName}</strong>{' '}
        <span className="text-xs text-muted">
          ({t('{p}% de confiança', { p: Math.round(d.confidence * 100) })}
          {d.count > 1 ? ` · ${t('vale para os {n} lançamentos deste estabelecimento', { n: d.count })}` : ''}
          )
        </span>
      </span>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={save.pending} onClick={() => decide(true)}>
          {t('Aceitar')}
        </Button>
        <Button disabled={save.pending} onClick={() => decide(false)}>
          {t('Não é isso')}
        </Button>
      </div>
      <FormError message={save.error} />
    </div>
  );
}
