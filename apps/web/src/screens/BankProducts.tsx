import type { Account, LatestBankPosition } from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/field';
import { api } from '@/lib/api';
import { brl, dayMonth } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K, useAccounts } from '@/lib/queries';
import { useSave } from '@/lib/save';

export const LATEST_POSITION_KEY = ['automation', 'investments', 'latest'];

export const useLatestPosition = () =>
  useQuery({
    queryKey: LATEST_POSITION_KEY,
    queryFn: () => api<LatestBankPosition | null>('/api/automation/investments/latest'),
    // Sem leitura ainda (ou resposta inesperada): nada a mostrar.
    select: (d) => (d && Array.isArray(d.positions) ? d : null),
  });

/**
 * Aplicações do banco que formam o saldo desta conta de investimento (marco 3.4). A lista vem da última
 * leitura do robô; uma aplicação já ligada a outra conta aparece desabilitada (contaria duas vezes).
 */
export function BankProductsPicker({ account }: { account: Account }) {
  const latest = useLatestPosition().data;
  const accounts = useAccounts().data;
  const [picked, setPicked] = useState<string[] | null>(null);
  const save = useSave([K.accounts, LATEST_POSITION_KEY, K.dashboard], () => setPicked(null));
  if (account.kind !== 'investment' || (!latest && (account.bankProducts ?? []).length === 0)) return null;

  const selected = picked ?? account.bankProducts ?? [];
  const items = [
    ...(latest?.positions ?? []),
    // Ligada antes e ausente da última leitura (resgatada ou renomeada): continua na lista para desmarcar.
    ...(account.bankProducts ?? [])
      .filter((p) => !latest?.positions.some((x) => x.product === p))
      .map((product) => ({
        group: t('Fora da última leitura'),
        product,
        cents: null,
        accountId: account.id,
      })),
  ];
  const groups = [...new Set(items.map((i) => i.group))];
  const ownerName = (id: string | null) => accounts?.find((a) => a.id === id)?.name;
  const toggle = (product: string, on: boolean) =>
    setPicked(on ? [...selected, product] : selected.filter((p) => p !== product));
  const sum = (latest?.positions ?? [])
    .filter((p) => selected.includes(p.product))
    .reduce((s, p) => s + p.cents, 0);

  return (
    <div className="flex flex-col gap-1.5" aria-label={t('Produtos no Itaú')}>
      <span className="text-[13px] font-semibold">
        {t('Produtos no Itaú')}
        {latest && (
          <span className="font-normal text-muted">
            {' '}
            · {t('leitura de {d}', { d: dayMonth(latest.asOfDate) })}
          </span>
        )}
      </span>
      <span className="text-xs text-muted">
        {t(
          'O saldo desta conta passa a ser a soma dos produtos marcados, a cada leitura do robô. Não confunda com as aplicações e resgates do extrato: esses são transferências entre contas.',
        )}
      </span>
      {groups.map((g) => (
        <fieldset key={g} className="flex flex-col">
          <legend className="text-xs text-muted">{g}</legend>
          {items
            .filter((i) => i.group === g)
            .map((i) => {
              const other = i.accountId && i.accountId !== account.id ? ownerName(i.accountId) : null;
              return (
                <label key={i.product} className="flex min-h-11 items-center gap-2 text-[14px]">
                  <input
                    type="checkbox"
                    checked={selected.includes(i.product)}
                    disabled={!!other}
                    onChange={(e) => toggle(i.product, e.target.checked)}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{i.product}</span>
                    {other && <span className="text-xs text-muted">{t('em {conta}', { conta: other })}</span>}
                  </span>
                  {i.cents != null && <span className="num text-[13px]">{brl(i.cents)}</span>}
                </label>
              );
            })}
        </fieldset>
      ))}
      {picked && (
        <>
          <span className="text-xs text-muted">{t('Soma marcada: {v}', { v: brl(sum) })}</span>
          <FormError message={save.error} />
          <Button
            variant="primary"
            disabled={save.pending}
            onClick={() =>
              save.run('PATCH', `/api/accounts/${account.id}`, {
                bankProducts: selected,
                version: account.version,
              })
            }
          >
            {t('Salvar produtos')}
          </Button>
        </>
      )}
    </div>
  );
}

/** Resumo da última leitura dos investimentos (tela da Automação). */
export function PositionSummary() {
  const latest = useLatestPosition().data;
  if (!latest) return null;
  const unlinked = latest.positions.filter((p) => !p.accountId).length;
  return (
    <p className="text-sm">
      {t('Investimentos: leitura de {d}, total {v}.', {
        d: dayMonth(latest.asOfDate),
        v: brl(latest.totalCents),
      })}{' '}
      {unlinked > 0 && (
        <span className="text-muted">
          {tn(
            unlinked,
            '{n} produto ainda sem conta: ligue em Contas, na conta de investimento.',
            '{n} produtos ainda sem conta: ligue em Contas, na conta de investimento.',
          )}
        </span>
      )}
    </p>
  );
}
