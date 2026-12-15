/**
 * Mais › Categorização por IA (marco 1.8): opcional e desligada por padrão. Mostra exatamente o que é
 * enviado, o limite de confiança, o custo do mês e o último lote. A chave da API é digitada aqui e fica
 * no banco cifrado; nunca volta para a tela.
 */
import { AI_THRESHOLD_LABELS, AI_THRESHOLDS, type AiStatus, type AiThreshold } from '@ped/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { intlLocale, t, tn } from '@/lib/i18n';
import { K, useAi } from '@/lib/queries';
import { AiHabitsSheet } from './AiHabits';

const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;
const usd = (n: number) =>
  `US$ ${n.toLocaleString(intlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (iso: string) =>
  new Date(iso).toLocaleString(intlLocale(), {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

/** "Último lote: 12 enviados · 9 sugeridas · 2 para revisar · 1 descartada" */
export function lastRunText(r: NonNullable<AiStatus['lastRun']>): string {
  if (!r.sent) return t('Último lote em {when}: nada sem categoria para enviar.', { when: when(r.at) });
  const parts = [
    tn(r.sent, '{n} estabelecimento enviado', '{n} estabelecimentos enviados'),
    tn(r.applied, '{n} lançamento sugerido', '{n} lançamentos sugeridos'),
    t('{n} para revisar', { n: r.asked }),
  ];
  if (r.discarded) parts.push(tn(r.discarded, '{n} descartado', '{n} descartados'));
  return t('Último lote em {when}: {parts}.', { when: when(r.at), parts: parts.join(' · ') });
}

export function AiCategorizeSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useAi();
  const s = q.data;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [habitsOpen, setHabitsOpen] = useState(false);

  const run = async (method: 'PATCH' | 'PUT' | 'DELETE' | 'POST', path: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      qc.setQueryData(K.ai, await api<AiStatus>(path, { method, body }));
      setKey('');
      if (path === '/api/ai/run' || path === '/api/ai/redo')
        await Promise.all(
          [K.transactions, K.reviews, K.dashboard].map((queryKey) => qc.invalidateQueries({ queryKey })),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Não foi possível concluir.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Sheet title={t('Categorização por IA')} onClose={onClose} covered={habitsOpen}>
        <p className="text-sm text-muted">
          {t(
            'Opcional. Depois das suas regras e do histórico de cada estabelecimento, o que ainda ficar sem categoria pode ir para o Claude (Anthropic), uma vez por noite, em lote. Você usa a sua própria chave da API e paga direto à Anthropic; a estimativa é de menos de US$ 2 por mês.',
          )}
        </p>
        {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
        <FormError message={q.error?.message} />
        {s && (
          <>
            <section className="flex flex-col gap-1.5" aria-label={t('O que é enviado')}>
              <span className="text-xs font-semibold text-muted uppercase">{t('O que é enviado')}</span>
              <p className="text-xs text-muted">
                {t(
                  'Por estabelecimento, só a descrição como vem no extrato (sem acentos, sem datas e com números longos trocados por #) e o valor, mais a lista das suas categorias. Para ela seguir o seu jeito, vão junto até 12 gastos parecidos que você já categorizou (descrição e categoria, do mesmo jeito) e as categorias que você já recusou naquele gasto. Nada de nomes de conta, cartão, saldo ou pessoas cadastradas. Exemplo do próximo lote:',
                )}
              </p>
              {s.preview.length ? (
                <pre className="overflow-x-auto rounded-xl bg-chip p-2 text-xs">
                  {s.preview.map((p) => JSON.stringify(p)).join('\n')}
                </pre>
              ) : (
                <p className="text-xs text-muted">{t('Nenhum gasto sem categoria agora.')}</p>
              )}
              <p className="text-xs text-muted">
                {tn(
                  s.candidates,
                  '{n} estabelecimento sem categoria iria no próximo lote.',
                  '{n} estabelecimentos sem categoria iriam no próximo lote.',
                )}
              </p>
            </section>

            <section className="flex flex-col gap-1.5" aria-label={t('Perguntas sobre você')}>
              <span className="text-xs font-semibold text-muted uppercase">{t('Perguntas sobre você')}</span>
              <p className="text-xs text-muted">
                {t(
                  'Para errar menos: a IA olha o que continua sem categoria e pergunta sobre a sua rotina (ex.: para quem é aquele Pix todo mês), e você pode contar o que quiser no "Sobre mim" (ex.: gastos pequenos às terças são da feira). Tudo vai junto nos próximos lotes; respostas com categoria viram regras.',
                )}
              </p>
              <div>
                <Button onClick={() => setHabitsOpen(true)}>{t('Perguntas e "Sobre mim"')}</Button>
              </div>
            </section>

            <section className="flex flex-col gap-2" aria-label={t('Chave da API')}>
              <span className="text-xs font-semibold text-muted uppercase">{t('Chave da API')}</span>
              {s.hasKey ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">
                    {t('Chave cadastrada (guardada cifrada, não aparece de novo).')}
                  </span>
                  <ConfirmButton
                    label={t('Remover chave')}
                    confirm={t('Remover a chave e desligar a IA?')}
                    disabled={busy}
                    onConfirm={() => void run('DELETE', '/api/ai/key')}
                  />
                </div>
              ) : (
                <>
                  <p className="text-xs text-muted">
                    {t(
                      'Crie uma chave em console.anthropic.com › API keys e cole aqui. Ela fica só no seu banco cifrado.',
                    )}
                  </p>
                  <Field label={t('Chave da API da Anthropic')}>
                    {(id) => (
                      <Input
                        id={id}
                        type="password"
                        autoComplete="off"
                        placeholder="sk-ant-…"
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                      />
                    )}
                  </Field>
                  <div>
                    <Button
                      variant="primary"
                      disabled={busy || !KEY_RE.test(key.trim())}
                      onClick={() => void run('PUT', '/api/ai/key', { apiKey: key.trim() })}
                    >
                      {t('Salvar chave')}
                    </Button>
                  </div>
                </>
              )}
            </section>

            <section className="flex flex-col gap-2" aria-label={t('Funcionamento')}>
              <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  className="size-5 accent-brand"
                  checked={s.enabled}
                  disabled={busy || !s.hasKey}
                  onChange={(e) => void run('PATCH', '/api/ai', { enabled: e.target.checked })}
                />
                {t('Categorizar com IA')}
              </label>
              <fieldset className="flex flex-col gap-1" disabled={busy}>
                <legend className="mb-1 text-xs font-semibold text-muted uppercase">
                  {t('Quando aplicar')}
                </legend>
                {AI_THRESHOLDS.map((th: AiThreshold) => (
                  <label key={th} className="flex min-h-9 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="ai-threshold"
                      className="size-4 accent-brand"
                      checked={s.threshold === th}
                      onChange={() => void run('PATCH', '/api/ai', { threshold: th })}
                    />
                    {AI_THRESHOLD_LABELS[th]}
                  </label>
                ))}
                <p className="text-xs text-muted">
                  {t(
                    'Aplicada sozinha, a categoria aparece com o selo “sugerida” até você confirmar ou trocar. Abaixo do limite, vai para a Revisão.',
                  )}
                </p>
              </fieldset>
            </section>

            <section className="flex flex-col gap-1.5" aria-label={t('Uso')}>
              <span className="text-xs font-semibold text-muted uppercase">{t('Uso')}</span>
              <p className="text-sm">
                {t('Custo neste mês:')} <strong>{usd(s.monthCostUsd)}</strong>
                <span className="text-xs text-muted">
                  {' '}
                  · {t('modelo {model}, preço de lote', { model: s.model })}
                </span>
              </p>
              {s.pending && (
                <p className="text-sm" role="status">
                  {tn(
                    s.pending.count,
                    'Lote enviado em {when} com {n} estabelecimento, aguardando o resultado (em geral menos de 1 hora).',
                    'Lote enviado em {when} com {n} estabelecimentos, aguardando o resultado (em geral menos de 1 hora).',
                    { when: when(s.pending.submittedAt) },
                  )}
                </p>
              )}
              {s.lastRun && <p className="text-xs text-muted">{lastRunText(s.lastRun)}</p>}
              {s.lastError && (
                <p className="text-sm text-desp">{t('Último erro: {error}', { error: s.lastError })}</p>
              )}
              <FormError message={error} />
              <div>
                <Button disabled={busy || !s.enabled} onClick={() => void run('POST', '/api/ai/run')}>
                  {busy ? t('Aguarde…') : s.pending ? t('Buscar resultado agora') : t('Enviar agora')}
                </Button>
              </div>
              {s.openSuggestions > 0 && !s.pending && (
                <div className="flex flex-col gap-1.5">
                  <p className="text-xs text-muted">
                    {tn(
                      s.openSuggestions,
                      '{n} sugestão da IA espera na Revisão. Mexeu nas categorias? Refaça: ela é descartada (sem contar como recusa) e vai de novo para a IA, com as categorias de agora.',
                      '{n} sugestões da IA esperam na Revisão. Mexeu nas categorias? Refaça: elas são descartadas (sem contar como recusa) e vão de novo para a IA, com as categorias de agora.',
                    )}
                  </p>
                  <div>
                    <ConfirmButton
                      label={t('Refazer sugestões pendentes')}
                      confirm={tn(
                        s.openSuggestions,
                        'Descartar {n} sugestão e mandar de novo?',
                        'Descartar {n} sugestões e mandar de novo?',
                      )}
                      disabled={busy || !s.enabled}
                      onConfirm={() => void run('POST', '/api/ai/redo')}
                    />
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </Sheet>
      {habitsOpen && <AiHabitsSheet onClose={() => setHabitsOpen(false)} />}
    </>
  );
}
