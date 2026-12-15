import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { FormError } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { t } from '@/lib/i18n';

type Scope = 'read' | 'write';
interface Connector {
  enabled: boolean;
  url: string | null;
  grants: {
    id: string;
    name: string;
    scope: Scope;
    createdAt: string;
    lastUsedAt: string | null;
  }[];
}

const KEY = ['mcp'];

/** Mais › Conector do Claude: o endereço para colar no Claude e os acessos já dados. */
export function ConnectorSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<Connector>('/api/mcp') });
  const [copied, setCopied] = useState(false);
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api/mcp/grants/${id}`, { method: 'DELETE' }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const c = q.data;
  return (
    <Sheet title={t('Conector do Claude')} onClose={onClose}>
      <p className="text-[14px] text-muted">
        {t(
          'Com o conector, você pede ao Claude: quanto gastou, como estão as metas, categorizar o que falta. Ele só entra depois que você aprovar aqui, e toda alteração fica registrada e pode ser desfeita.',
        )}
      </p>
      <FormError message={q.error?.message ?? revoke.error?.message ?? null} />
      {c && !c.enabled && (
        <p className="text-[14px]">{t('O conector ainda não está ligado neste servidor.')}</p>
      )}
      {c?.enabled && c.url && (
        <>
          <p className="text-[14px]">
            {t(
              'No claude.ai: Configurações › Conectores › Adicionar conector personalizado, com este endereço:',
            )}
          </p>
          <code className="break-all rounded-xl border border-line p-3 text-[13px]">{c.url}</code>
          <Button
            type="button"
            onClick={() => void navigator.clipboard.writeText(c.url!).then(() => setCopied(true))}
          >
            {copied ? t('Copiado') : t('Copiar endereço')}
          </Button>
          <h3 className="pt-2 text-[13px] font-semibold uppercase text-muted">{t('Acessos ativos')}</h3>
          {!c.grants.length && <p className="text-[14px] text-muted">{t('Nenhum ainda.')}</p>}
          {c.grants.map((g) => (
            <div key={g.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0 text-[14px]">
                <div className="truncate font-semibold">{g.name}</div>
                <div className="text-muted">
                  {g.scope === 'write' ? t('consulta e altera') : t('só consulta')}
                  {' · '}
                  {g.lastUsedAt
                    ? t('usado em {d}', { d: dateTime(g.lastUsedAt) })
                    : t('ligado em {d}', { d: dateTime(g.createdAt) })}
                </div>
              </div>
              <ConfirmButton
                label={t('Desligar')}
                confirm={t('Desligar mesmo?')}
                disabled={revoke.isPending}
                onConfirm={() => revoke.mutate(g.id)}
              />
            </div>
          ))}
        </>
      )}
    </Sheet>
  );
}

/**
 * Pedido de conexão vindo do Claude (`/?conectar=<id>`): só o dono, já com o cofre aberto, aprova.
 * A decisão devolve o navegador ao claude.ai.
 */
export function ConnectApprovalSheet({
  id,
  onClose,
  go = (url: string) => window.location.assign(url),
}: {
  id: string;
  onClose: () => void;
  go?: (url: string) => void;
}) {
  const q = useQuery({
    queryKey: [...KEY, 'request', id],
    queryFn: () => api<{ name: string }>(`/api/mcp/requests/${encodeURIComponent(id)}`),
    retry: false,
  });
  const decide = useMutation({
    mutationFn: (scope: Scope | null) =>
      api<{ redirect: string }>(`/api/mcp/requests/${encodeURIComponent(id)}/${scope ? 'approve' : 'deny'}`, {
        method: 'POST',
        body: scope ? { scope } : undefined,
      }),
    onSuccess: (r) => go(r.redirect),
  });
  const busy = decide.isPending || decide.isSuccess;
  return (
    <Sheet title={t('Conectar o Claude?')} onClose={onClose}>
      <FormError message={q.error?.message ?? decide.error?.message ?? null} />
      {q.data && (
        <>
          <p className="text-[15px]">
            {t('“{name}” está pedindo acesso às suas finanças.', { name: q.data.name })}
          </p>
          <p className="rounded-xl border border-desp p-3 text-[14px] font-semibold">
            {t(
              'Só aprove se você acabou de clicar em Conectar no Claude. Se chegou aqui por um link que alguém mandou, recuse.',
            )}
          </p>
          <p className="text-[14px] text-muted">
            {t(
              'O que o Claude consultar passa pela conversa dele. Ele não vê senhas nem número de cartão ou conta, e não paga nem transfere nada.',
            )}
          </p>
          <Button variant="primary" disabled={busy} onClick={() => decide.mutate('write')}>
            {t('Consultar e alterar categorias')}
          </Button>
          <Button disabled={busy} onClick={() => decide.mutate('read')}>
            {t('Só consultar')}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => decide.mutate(null)}>
            {t('Recusar')}
          </Button>
        </>
      )}
    </Sheet>
  );
}
