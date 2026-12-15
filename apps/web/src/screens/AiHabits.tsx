/**
 * Mais › Categorização por IA › Perguntas sobre você. A IA olha os gastos que continuam sem categoria e
 * pergunta sobre a sua rotina. Cada resposta entra no "Sobre mim", que vai junto em todo lote; escolher
 * uma opção com categoria cria uma regra sua (em Regras) para aqueles gastos, valendo também para o passado.
 */
import type { AiHabitAnswerResult, AiHabitQuestion, AiHabits } from '@ped/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { brl } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K, useAiHabits } from '@/lib/queries';

/** Contar algo para a IA sem esperar ela perguntar. */
function NoteForm({ busy, onAdd }: { busy: boolean; onAdd: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState('');
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        const v = text.trim();
        if (v) void onAdd(v).then((ok) => ok !== false && setText(''));
      }}
    >
      <label className="text-xs text-muted" htmlFor="ai-note">
        {t('Conte algo da sua rotina que ajude a IA a categorizar.')}
      </label>
      <div className="flex gap-2">
        <Input
          id="ai-note"
          maxLength={300}
          value={text}
          placeholder={t('Ex.: gastos pequenos às terças são da feira (Hortifrúti)')}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
          {t('Guardar')}
        </Button>
      </div>
    </form>
  );
}

function QuestionCard({
  q,
  busy,
  onAnswer,
  onSkip,
}: {
  q: AiHabitQuestion;
  busy: boolean;
  onAnswer: (body: { option: number } | { text: string }) => void;
  onSkip: () => void;
}) {
  const [text, setText] = useState('');
  const [writing, setWriting] = useState(false);
  return (
    <li className="flex flex-col gap-2 rounded-2xl border border-line p-3">
      <p className="text-sm font-semibold">{q.pergunta}</p>
      <p className="text-xs text-muted">{q.motivo}</p>
      <p className="text-xs text-muted">
        {tn(q.count, '{n} lançamento', '{n} lançamentos')} · {brl(q.totalCents)} · {q.descricoes.join(', ')}
      </p>
      <div className="flex flex-col gap-1.5">
        {q.opcoes.map((o, i) => (
          <Button
            key={i}
            disabled={busy}
            className="justify-start text-left"
            onClick={() => onAnswer({ option: i })}
          >
            <span>
              {o.texto}
              {o.categoryName && <span className="block text-xs text-muted">→ {o.categoryName}</span>}
            </span>
          </Button>
        ))}
      </div>
      {writing ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) onAnswer({ text: text.trim() });
          }}
        >
          <Input
            aria-label={t('Sua resposta')}
            maxLength={200}
            value={text}
            placeholder={t('Escreva com suas palavras')}
            onChange={(e) => setText(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
            {t('Responder')}
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => setWriting(true)}>
            {t('Responder com minhas palavras')}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onSkip}>
            {t('Pular')}
          </Button>
        </div>
      )}
    </li>
  );
}

export function AiHabitsSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useAiHabits();
  const h = q.data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const run = async (path: string, method: 'POST' | 'DELETE', body?: unknown) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await api<AiHabits | AiHabitAnswerResult>(path, { method, body });
      if ('habits' in r) {
        qc.setQueryData(K.aiHabits, r.habits);
        setDone(
          r.ruleId
            ? tn(
                r.changed,
                'Anotado. Regra criada: {n} lançamento ganhou categoria.',
                'Anotado. Regra criada: {n} lançamentos ganharam categoria.',
              )
            : t('Anotado. Vai junto nos próximos lotes da IA.'),
        );
        if (r.changed)
          await Promise.all(
            [K.transactions, K.reviews, K.dashboard, K.rules].map((queryKey) =>
              qc.invalidateQueries({ queryKey }),
            ),
          );
      } else {
        qc.setQueryData(K.aiHabits, r);
        if (path === '/api/ai/habits/profile') setDone(t('Anotado. Vai junto nos próximos lotes da IA.'));
      }
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Não foi possível concluir.'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const generating = !!h?.generatingSince;
  return (
    <Sheet title={t('Perguntas sobre você')} onClose={onClose}>
      <p className="text-sm text-muted">
        {t(
          'A IA olha os gastos que continuam sem categoria (descrição como no extrato, quantas vezes, quanto e em que meses) e pergunta sobre a sua rotina. Cada resposta vai junto nos próximos lotes; escolher uma opção com categoria cria uma regra sua para aqueles gastos, valendo também para o passado. Custa alguns centavos de dólar por rodada.',
        )}
      </p>
      {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
      <FormError message={q.error?.message ?? error} />
      {h && (
        <>
          <div className="flex flex-col gap-1.5">
            <div>
              <Button
                variant={h.questions.length ? 'secondary' : 'primary'}
                disabled={busy || generating}
                onClick={() => void run('/api/ai/habits/generate', 'POST')}
              >
                {generating
                  ? t('Pensando nas perguntas…')
                  : h.questions.length
                    ? t('Fazer novas perguntas')
                    : t('Fazer perguntas')}
              </Button>
            </div>
            {generating && (
              <p className="text-xs text-muted" role="status">
                {t('Leva em geral menos de 1 minuto. Pode fechar e voltar depois.')}
              </p>
            )}
            {h.lastError && !generating && <p className="text-sm text-desp">{h.lastError}</p>}
            {h.nothingToAsk && !generating && !h.questions.length && (
              <p className="text-sm" role="status">
                {t(
                  'Nada novo para perguntar agora: o que ainda está sem categoria já tem sugestão da IA esperando na Revisão, ou você já respondeu ou pulou. Resolva a Revisão e tente de novo.',
                )}
              </p>
            )}
            {done && (
              <p className="text-sm text-rec" role="status">
                {done}
              </p>
            )}
          </div>

          {h.questions.length > 0 && (
            <ul className="flex flex-col gap-3" aria-label={t('Perguntas')}>
              {h.questions.map((x) => (
                <QuestionCard
                  key={x.id}
                  q={x}
                  busy={busy}
                  onAnswer={(body) => void run(`/api/ai/habits/${x.id}/answer`, 'POST', body)}
                  onSkip={() => void run(`/api/ai/habits/${x.id}/skip`, 'POST')}
                />
              ))}
            </ul>
          )}

          <section className="flex flex-col gap-1.5" aria-label={t('Sobre mim')}>
            <span className="text-xs font-semibold text-muted uppercase">{t('Sobre mim')}</span>
            <NoteForm busy={busy} onAdd={(text) => run('/api/ai/habits/profile', 'POST', { text })} />
            {h.profile.length ? (
              <>
                <p className="text-xs text-muted">
                  {t(
                    'Vai junto em todo lote da IA. Apagar uma resposta não desfaz a regra que ela criou (essa fica em Regras).',
                  )}
                </p>
                <ul className="flex flex-col gap-2">
                  {h.profile.map((p) => (
                    <li key={p.id} className="flex items-start justify-between gap-2 text-sm">
                      <span>
                        {p.pergunta && <span className="block text-xs text-muted">{p.pergunta}</span>}
                        {p.resposta}
                      </span>
                      <ConfirmButton
                        label={t('Apagar')}
                        confirm={t('Apagar esta resposta?')}
                        disabled={busy}
                        onConfirm={() => void run(`/api/ai/habits/profile/${p.id}`, 'DELETE')}
                      />
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-xs text-muted">{t('Nenhuma resposta ainda.')}</p>
            )}
          </section>
        </>
      )}
    </Sheet>
  );
}
