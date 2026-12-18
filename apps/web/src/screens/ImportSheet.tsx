import {
  IMPORT_MAX_BYTES,
  KIND_LABELS,
  REVIEW_REASON_LABELS,
  STATEMENT_STATUS_LABELS,
  type ImportLine,
  type ImportSummary,
  type InboxFile,
  type InboxResult,
} from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, Inbox } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Segmented, Select } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api, downloadFile, uploadFile } from '@/lib/api';
import { cn } from '@/lib/cn';
import { brl, dateTime, dayMonth } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { monthShort } from '@/lib/months';
import { K } from '@/lib/queries';

/** Situação da linha (em português; t() na hora de exibir). */
const STATUS_LABEL: Record<ImportLine['status'], string> = {
  new: 'Nova',
  known: 'Já importada',
  changed: 'Alterada no banco',
  moved: 'Mudou de fatura',
};
const LINE_LIMIT = 100;

/**
 * Importação manual (1.3): escolher o arquivo → pré-visualizar (nada é gravado) → confirmar.
 * O extrato OFX de uma conta ainda não associada pede a conta e pré-visualiza de novo.
 * Vários arquivos de uma vez (o Nubank gera um OFX por mês) viram um lote: cada um é pré-visualizado,
 * "Importar todos" grava os prontos e "Conferir" abre um deles no fluxo normal.
 */
export function ImportSheet({ onClose, initialFiles }: { onClose: () => void; initialFiles?: File[] }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [accountId, setAccountId] = useState('');
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Nome do arquivo quando ele veio da caixa de entrada do servidor (apagado lá depois de gravado). */
  const [inboxName, setInboxName] = useState<string | null>(null);
  /** Lote de arquivos escolhidos ou compartilhados juntos; `round` refaz as pré-visualizações ao voltar. */
  const [batch, setBatch] = useState<File[] | null>(null);
  const [round, setRound] = useState(0);

  const refresh = () =>
    Promise.all(
      [K.statements, K.imports, K.cards, K.accounts, K.inbox, K.dashboard, K.transactions].map((queryKey) =>
        qc.invalidateQueries({ queryKey }),
      ),
    );

  const send = async (f: File, commit: boolean, account = accountId) => {
    setBusy(true);
    setError(null);
    try {
      const q = account ? `?accountId=${encodeURIComponent(account)}` : '';
      const s = await uploadFile<ImportSummary>(`/api/imports${commit ? '' : '/preview'}${q}`, f, f.name);
      setSummary(s);
      if (commit) {
        if (inboxName) await api(`/api/imports/inbox/${encodeURIComponent(inboxName)}`, { method: 'DELETE' });
        await refresh();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pick = (f: File | undefined, fromInbox: string | null = null) => {
    if (!f) return;
    setInboxName(fromInbox);
    setSummary(null);
    setAccountId('');
    if (f.size > IMPORT_MAX_BYTES) {
      setFile(null);
      setError(t('arquivo grande demais (máximo de 12 MB)'));
      return;
    }
    setFile(f);
    void send(f, false, '');
  };

  const pickMany = (files: File[]) => {
    if (files.length > 1) {
      setBatch(files);
      setFile(null);
      setSummary(null);
      setError(null);
    } else pick(files[0]);
  };
  const backToBatch = () => {
    setFile(null);
    setSummary(null);
    setError(null);
    setRound((r) => r + 1);
  };

  // Arquivos vindos do "Compartilhar" do Android: entram direto na pré-visualização.
  useEffect(() => {
    if (initialFiles?.length) pickMany(initialFiles);
  }, []);

  const needsChoice = summary?.account?.needsChoice ?? false;
  const canCommit =
    !!file && !!summary && !summary.committed && !summary.duplicateOf && !needsChoice && !busy;

  return (
    <Sheet title={summary?.committed ? t('Importação concluída') : t('Importar arquivo')} onClose={onClose}>
      {!summary?.committed && (
        <>
          <input
            ref={input}
            type="file"
            // Sem `accept`: no Android o .ofx costuma vir como texto ou "binário" e o filtro o deixava cinza.
            // O servidor reconhece o formato pelo conteúdo e recusa o que não for fatura ou extrato.
            className="sr-only"
            multiple
            aria-label={t('Arquivo da fatura ou do extrato')}
            onChange={(e) => pickMany([...(e.target.files ?? [])])}
          />
          {batch && file ? (
            <Button variant="ghost" onClick={backToBatch} disabled={busy}>
              {t('Voltar à lista ({n})', { n: batch.length })}
            </Button>
          ) : (
            <Button onClick={() => input.current?.click()} disabled={busy}>
              <FileUp size={16} /> {file || batch ? t('Trocar arquivo') : t('Escolher arquivo')}
            </Button>
          )}
          {!file && !batch && (
            <p className="text-[13px] text-muted">
              {t(
                'Fatura do cartão em Excel (.xlsx) ou extrato da conta em OFX, exportados do Itaú. Primeiro você confere o que vai entrar; nada é gravado antes de confirmar.',
              )}
            </p>
          )}
          {!file && !batch && <InboxPanel onOpen={(f, name) => pick(f, name)} onImported={refresh} />}
          {!file && batch && (
            <BatchPanel key={round} files={batch} onOpen={(f) => pick(f)} onImported={refresh} />
          )}
        </>
      )}
      {file && <p className="truncate text-[13px] text-muted">{file.name}</p>}
      {busy && (
        <p role="status" className="text-sm text-muted">
          {t('Lendo o arquivo…')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-desp">
          {error}
        </p>
      )}

      {summary && needsChoice && file && (
        <AccountChoice
          summary={summary}
          value={accountId}
          disabled={busy}
          onChange={(id) => {
            setAccountId(id);
            if (id) void send(file, false, id);
          }}
        />
      )}
      {summary && <SummaryView s={summary} />}

      {summary?.committed ? (
        <Button variant="primary" onClick={batch ? backToBatch : onClose}>
          {batch ? t('Voltar à lista ({n})', { n: batch.length }) : t('Fechar')}
        </Button>
      ) : (
        summary && (
          <Button variant="primary" disabled={!canCommit} onClick={() => file && void send(file, true)}>
            {summary.duplicateOf
              ? t('Arquivo já importado')
              : tn(summary.counts.new, 'Confirmar importação ({n} nova)', 'Confirmar importação ({n} novas)')}
          </Button>
        )
      )}
    </Sheet>
  );
}

/** Situação de um arquivo do lote: pré-visualizado (ou com erro) e, depois de "Importar todos", o resultado. */
interface BatchRow {
  file: File;
  summary?: ImportSummary;
  error?: string;
  result?: InboxResult;
}

const batchReady = (r: BatchRow) =>
  !!r.summary && !r.summary.duplicateOf && !r.summary.account?.needsChoice && !r.result;

/** Lote de arquivos: pré-visualiza um por um, grava os prontos de uma vez e abre qualquer um para conferir. */
function BatchPanel({
  files,
  onOpen,
  onImported,
}: {
  files: File[];
  onOpen: (f: File) => void;
  onImported: () => Promise<unknown>;
}) {
  const [rows, setRows] = useState<BatchRow[]>(() => files.map((file) => ({ file })));
  const [busy, setBusy] = useState(true);
  const set = (i: number, patch: Partial<BatchRow>) =>
    setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  useEffect(() => {
    let alive = true;
    void (async () => {
      for (let i = 0; i < files.length && alive; i++) {
        const f = files[i]!;
        if (f.size > IMPORT_MAX_BYTES) {
          set(i, { error: t('arquivo grande demais (máximo de 12 MB)') });
          continue;
        }
        try {
          set(i, { summary: await uploadFile<ImportSummary>('/api/imports/preview', f, f.name) });
        } catch (e) {
          set(i, { error: (e as Error).message });
        }
      }
      if (alive) setBusy(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const ready = rows.filter(batchReady);
  const importAll = async () => {
    setBusy(true);
    for (const [i, r] of rows.entries()) {
      if (!batchReady(r)) continue;
      try {
        const s = await uploadFile<ImportSummary>('/api/imports', r.file, r.file.name);
        set(i, { result: { name: r.file.name, status: 'imported', newCount: s.counts.new } });
      } catch (e) {
        set(i, { result: { name: r.file.name, status: 'error', message: (e as Error).message } });
      }
    }
    await onImported();
    setBusy(false);
  };

  const statusOf = (r: BatchRow): { text: string; tone?: string } => {
    if (r.result)
      return r.result.status === 'imported'
        ? { text: t('importado: {n}', { n: tn(r.result.newCount ?? 0, '{n} nova', '{n} novas') }) }
        : { text: t(INBOX_STATUS[r.result.status]), tone: 'text-desp' };
    if (r.error) return { text: t('erro'), tone: 'text-desp' };
    if (!r.summary) return { text: t('lendo…') };
    if (r.summary.duplicateOf) return { text: t(INBOX_STATUS.duplicate) };
    if (r.summary.account?.needsChoice) return { text: t(INBOX_STATUS.needs_account), tone: 'text-warn' };
    return { text: tn(r.summary.counts.new, '{n} nova', '{n} novas') };
  };

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line p-3" aria-label={t('Arquivos')}>
      <span className="text-sm font-semibold">{tn(files.length, '{n} arquivo', '{n} arquivos')}</span>
      <ul className="flex flex-col text-[13px]">
        {rows.map((r) => {
          const st = statusOf(r);
          return (
            <li key={r.file.name + r.file.size} className="flex flex-col border-t border-line py-1.5">
              <span className="flex items-center justify-between gap-2">
                <span className="truncate">{r.file.name}</span>
                <span className="flex shrink-0 items-center gap-1">
                  <span className={cn(st.tone)}>{st.text}</span>
                  {!r.result && r.summary && (
                    <Button variant="ghost" disabled={busy} onClick={() => onOpen(r.file)}>
                      {t('Conferir')}
                    </Button>
                  )}
                </span>
              </span>
              {(r.error ?? r.result?.message) && (
                <span className="text-xs text-muted">{r.error ?? r.result?.message}</span>
              )}
            </li>
          );
        })}
      </ul>
      <Button variant="primary" disabled={busy || !ready.length} onClick={() => void importAll()}>
        {busy && rows.some((r) => r.summary || r.error)
          ? t('Importando…')
          : t('Importar todos ({n})', { n: ready.length })}
      </Button>
      <p className="text-xs text-muted">
        {t(
          'Entram os arquivos prontos; os já importados ficam de fora e os que pedem a conta você abre em “Conferir”. Cada importação pode ser desfeita no histórico.',
        )}
      </p>
    </section>
  );
}

/** Resultado por arquivo da caixa de entrada (em português; t() na hora de exibir). */
const INBOX_STATUS: Record<InboxResult['status'], string> = {
  imported: 'importado',
  duplicate: 'já importado antes',
  needs_account: 'falta escolher a conta',
  error: 'erro',
};

/** Arquivos deixados na caixa de entrada do servidor: importar todos de uma vez ou abrir um para conferir. */
function InboxPanel({
  onOpen,
  onImported,
}: {
  onOpen: (f: File, name: string) => void;
  onImported: () => Promise<unknown>;
}) {
  const inbox = useQuery({ queryKey: K.inbox, queryFn: () => api<InboxFile[]>('/api/imports/inbox') });
  const [results, setResults] = useState<InboxResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const files = inbox.data ?? [];
  if (!files.length && !results) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-line p-3"
      aria-label={t('Caixa de entrada')}
    >
      <span className="flex items-center gap-2 text-sm font-semibold">
        <Inbox size={16} /> {t('Caixa de entrada do servidor')}
      </span>
      {files.length > 0 && (
        <>
          <ul className="flex flex-col text-[13px]">
            {files.map((f) => (
              <li
                key={f.name}
                className="flex items-center justify-between gap-2 border-t border-line py-1.5"
              >
                <span className="truncate">{f.name}</span>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(async () =>
                      onOpen(
                        await downloadFile(`/api/imports/inbox/${encodeURIComponent(f.name)}`, f.name),
                        f.name,
                      ),
                    )
                  }
                >
                  {t('Conferir')}
                </Button>
              </li>
            ))}
          </ul>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setResults(await api<InboxResult[]>('/api/imports/inbox', { method: 'POST', body: {} }));
                await onImported();
              })
            }
          >
            {busy ? t('Importando…') : t('Importar todos ({n})', { n: files.length })}
          </Button>
          <p className="text-xs text-muted">
            {t('“Importar todos” grava sem pré-visualizar; cada importação pode ser desfeita no histórico.')}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-desp">
          {error}
        </p>
      )}
      {results && (
        <ul className="flex flex-col text-[13px]" aria-label={t('Resultado')}>
          {results.map((r) => (
            <li key={r.name} className="flex flex-col border-t border-line py-1.5">
              <span className="flex justify-between gap-2">
                <span className="truncate">{r.name}</span>
                <span
                  className={cn(
                    'shrink-0',
                    r.status === 'error' && 'text-desp',
                    r.status === 'needs_account' && 'text-warn',
                  )}
                >
                  {r.status === 'imported'
                    ? tn(r.newCount ?? 0, '{n} nova', '{n} novas')
                    : t(INBOX_STATUS[r.status])}
                </span>
              </span>
              {r.status === 'error' && r.message && <span className="text-xs text-muted">{r.message}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AccountChoice({
  summary,
  value,
  disabled,
  onChange,
}: {
  summary: ImportSummary;
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const candidates = summary.account?.candidates ?? [];
  if (!candidates.length) {
    return (
      <p role="alert" className="text-sm text-warn">
        {t('Este extrato é de uma conta ainda não cadastrada. Cadastre a conta em Contas e importe de novo.')}
      </p>
    );
  }
  return (
    <>
      <Field
        label={t('De qual conta é este extrato?')}
        hint={t('Na próxima vez a conta é reconhecida sozinha.')}
      >
        {(id) => (
          <Select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
            <option value="">{t('Escolha a conta')}</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.linked ? t('{name} (já recebe outro extrato)', { name: c.name }) : c.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {candidates.find((c) => c.id === value)?.linked && (
        <p role="alert" className="text-sm text-warn">
          {t(
            'Esta conta já estava ligada ao extrato de outra conta bancária. Ao gravar, ela passa a reconhecer este arquivo, e o outro deixa de ser reconhecido sozinho.',
          )}
        </p>
      )}
    </>
  );
}

function SummaryView({ s }: { s: ImportSummary }) {
  const [filter, setFilter] = useState<'all' | 'new' | 'review'>('all');
  const [showAll, setShowAll] = useState(false);
  const lines = s.lines.filter((l) =>
    filter === 'new' ? l.status === 'new' : filter === 'review' ? !!l.review : true,
  );
  const shown = showAll ? lines : lines.slice(0, LINE_LIMIT);

  return (
    <div className="flex flex-col gap-3">
      {s.duplicateOf && (
        <p role="alert" className="rounded-xl bg-gold-bg p-3 text-sm">
          {t('Este arquivo já foi importado em {date}. Nada será gravado de novo.', {
            date: dateTime(s.duplicateOf.createdAt),
          })}
        </p>
      )}

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
        {s.card && (
          <>
            <dt className="text-muted">{t('Fatura')}</dt>
            <dd className="text-right">
              {s.card.name} · {t('final')} <span className="num">{s.card.last4}</span> ·{' '}
              {monthShort(s.card.referenceMonth)} · {STATEMENT_STATUS_LABELS[s.card.status] ?? s.card.status}
            </dd>
            {s.card.dueDate && (
              <>
                <dt className="text-muted">{t('Vencimento')}</dt>
                <dd className="num text-right">
                  {dayMonth(s.card.dueDate)}
                  {s.card.closingDate ? ` ${t('(fechou {d})', { d: dayMonth(s.card.closingDate) })}` : ''}
                </dd>
              </>
            )}
          </>
        )}
        {s.account && (
          <>
            <dt className="text-muted">{t('Conta')}</dt>
            <dd className="text-right">{s.account.name ?? t('a escolher')}</dd>
            {s.account.startDate && s.account.endDate && (
              <>
                <dt className="text-muted">{t('Período')}</dt>
                <dd className="num text-right">
                  {t('{from} a {to}', {
                    from: dayMonth(s.account.startDate),
                    to: dayMonth(s.account.endDate),
                  })}
                </dd>
              </>
            )}
          </>
        )}
        {s.totals && (
          <>
            <dt className="text-muted">{t('Total do banco')}</dt>
            <dd className="num text-right">{s.totals.bankCents == null ? '—' : brl(s.totals.bankCents)}</dd>
            <dt className="text-muted">{t('Somado pelo app')}</dt>
            <dd className="num flex items-center justify-end gap-2">
              {brl(s.totals.computedCents)}
              <IntegrityBadge integrity={s.totals.integrity} />
            </dd>
          </>
        )}
        {s.balance && (
          <>
            <dt className="text-muted">{t('Saldo final')}</dt>
            <dd className="num flex items-center justify-end gap-2">
              {s.balance.ledgerCents == null ? '—' : brl(s.balance.ledgerCents)}
              {s.balance.ledgerDate ? ` ${t('em {d}', { d: dayMonth(s.balance.ledgerDate) })}` : ''}
              {s.balance.status === 'ok' && <Badge tone="rec">{t('fecha')}</Badge>}
              {s.balance.status === 'mismatch' && <Badge tone="desp">{t('não fecha')}</Badge>}
            </dd>
            {s.balance.status === 'mismatch' && s.balance.expectedCents != null && (
              <>
                <dt className="text-muted">{t('Esperado')}</dt>
                <dd className="num text-right">{brl(s.balance.expectedCents)}</dd>
                {s.balance.previousCents != null && s.balance.previousDate && (
                  <>
                    <dt className="text-muted">{t('Saldo anterior')}</dt>
                    <dd className="num text-right">
                      {brl(s.balance.previousCents)} {t('em {d}', { d: dayMonth(s.balance.previousDate) })}
                    </dd>
                  </>
                )}
              </>
            )}
            {s.balance.status === 'unchecked' && (
              <dd className="col-span-2 text-xs text-muted">
                {t(
                  'Sem saldo anterior para conferir. Este saldo vira a referência das próximas importações.',
                )}
              </dd>
            )}
          </>
        )}
        {s.feesCents > 0 && (
          <>
            <dt className="text-muted">{t('Encargos')}</dt>
            <dd className="num text-right text-desp">{brl(s.feesCents)}</dd>
          </>
        )}
      </dl>
      {s.card?.staleSnapshot && (
        <p className="text-xs text-muted">
          {t(
            'Retrato antigo da fatura aberta: as linhas entram, mas a situação e o total já importados são mantidos.',
          )}
        </p>
      )}

      <ul className="flex flex-wrap gap-1.5 text-[13px]" aria-label={t('Resumo')}>
        <Count n={s.counts.new} label={s.committed ? t('gravadas') : t('novas')} strong />
        <Count n={s.counts.known} label={t('já importadas')} />
        <Count n={s.counts.changed} label={t('alteradas no banco')} />
        <Count n={s.counts.moved} label={t('mudaram de fatura')} />
      </ul>

      {(s.reviews.length > 0 || s.newPlastics.length > 0) && (
        <div className="flex flex-col gap-1 rounded-xl border border-line p-3 text-[13px]">
          <span className="font-semibold text-warn">{t('Para revisar depois')}</span>
          <ul className="flex flex-col gap-0.5">
            {s.reviews.map((r) => (
              <li key={r.reason}>
                <span className="num">{r.count}</span> × {REVIEW_REASON_LABELS[r.reason] ?? r.reason}
              </li>
            ))}
          </ul>
          {s.newPlastics.length > 0 && (
            <p className="text-muted">
              {t('Finais novos cadastrados:')}{' '}
              {s.newPlastics.map((p) => `${p.last4}${p.person ? ` (${p.person})` : ''}`).join(', ')}
            </p>
          )}
        </div>
      )}

      {s.lines.length > 0 && (
        <>
          <Segmented
            label={t('Mostrar')}
            value={filter}
            onChange={setFilter}
            options={[
              ['all', t('Todas ({n})', { n: s.lines.length })],
              ['new', t('Novas')],
              ['review', t('Revisão')],
            ]}
          />
          <ul className="flex flex-col">
            {shown.map((l) => (
              <LineRow key={l.row} l={l} />
            ))}
          </ul>
          {lines.length > shown.length && (
            <Button variant="ghost" onClick={() => setShowAll(true)}>
              {t('Mostrar todas ({n})', { n: lines.length })}
            </Button>
          )}
          {lines.length === 0 && <p className="text-sm text-muted">{t('Nenhuma linha neste filtro.')}</p>}
        </>
      )}
    </div>
  );
}

function Count({ n, label, strong }: { n: number; label: string; strong?: boolean }) {
  if (!n && !strong) return null;
  return (
    <li className={cn('rounded-full bg-chip px-3 py-1', strong && 'font-semibold')}>
      <span className="num">{n}</span> {label}
    </li>
  );
}

export function IntegrityBadge({ integrity }: { integrity: 'ok' | 'mismatch' | 'unknown' }) {
  if (integrity === 'ok') return <Badge tone="rec">{t('confere')}</Badge>;
  if (integrity === 'mismatch') return <Badge tone="desp">{t('não confere')}</Badge>;
  return <Badge tone="exc">{t('sem total')}</Badge>;
}

function LineRow({ l }: { l: ImportLine }) {
  const credit = l.amountCents < 0;
  return (
    <li className="flex items-start justify-between gap-3 border-t border-line py-2">
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm">{l.description}</span>
        <span className="text-xs text-muted">
          {dayMonth(l.date)} · {KIND_LABELS[l.kind] ?? l.kind}
          {l.installment ? ` ${l.installment}` : ''}
          {l.plasticLast4 ? ` · ${t('final {last4}', { last4: l.plasticLast4 })}` : ''}
          {l.person ? ` · ${l.person}` : ''}
        </span>
        <span className="mt-0.5 flex flex-wrap gap-1">
          {l.status !== 'new' && <Badge tone="exc">{t(STATUS_LABEL[l.status])}</Badge>}
          {l.review && <Badge tone="warn">{REVIEW_REASON_LABELS[l.review] ?? l.review}</Badge>}
        </span>
        {l.link && <span className="text-xs text-muted">↳ {l.link}</span>}
      </div>
      <span className={cn('num shrink-0 text-sm', credit && 'text-rec')}>
        {credit ? `+ ${brl(-l.amountCents)}` : brl(l.amountCents)}
      </span>
    </li>
  );
}
