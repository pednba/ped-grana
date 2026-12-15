import type { NotificationItem, NotificationTarget } from '@ped/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Bell, CircleAlert, FileClock, ListChecks, Target } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { t, tn } from '@/lib/i18n';
import { K, useNotifications } from '@/lib/queries';

const ICONS: Record<NotificationItem['kind'], ReactNode> = {
  review: <ListChecks size={18} className="text-brand" />,
  late_fee: <AlertTriangle size={18} className="text-warn" />,
  total_mismatch: <CircleAlert size={18} className="text-desp" />,
  stale_import: <FileClock size={18} className="text-muted" />,
  goal: <Target size={18} className="text-crit" />,
};

function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (keys?: string[]) =>
      api('/api/notifications/read', { method: 'POST', body: keys ? { keys } : {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: K.notifications }),
  });
}

/** Sino do cabeçalho (documento interno 2.9): contador de não lidas; abre o painel. */
export function NotificationBell({ onOpen }: { onOpen: () => void }) {
  const unread = useNotifications().data?.unread ?? 0;
  return (
    <button
      aria-label={
        unread ? tn(unread, 'Notificações: {n} não lida', 'Notificações: {n} não lidas') : t('Notificações')
      }
      onClick={onOpen}
      className="relative flex min-h-11 w-11 items-center justify-center text-muted"
    >
      <Bell size={20} />
      {unread > 0 && (
        <span className="absolute top-1.5 right-0.5 min-w-[18px] rounded-full bg-desp px-1 text-center text-[10px] leading-[18px] font-bold text-white">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </button>
  );
}

/** Painel do sino: cada item leva à tela do assunto e fica lido ao ser tocado. */
export function NotificationsSheet({
  onClose,
  onGo,
}: {
  onClose: () => void;
  onGo: (target: NotificationTarget) => void;
}) {
  const list = useNotifications();
  const mark = useMarkRead();
  const items = list.data?.items ?? [];
  const unread = list.data?.unread ?? 0;
  return (
    <Sheet title={t('Notificações')} onClose={onClose}>
      <div className="flex flex-col gap-2">
        {unread > 0 && (
          <Button
            variant="ghost"
            className="min-h-9 self-end px-1 text-sm"
            disabled={mark.isPending}
            onClick={() => mark.mutate(undefined)}
          >
            {t('Marcar todas como lidas')}
          </Button>
        )}
        {list.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
        {!list.isLoading && !items.length && (
          <p className="py-6 text-center text-sm text-muted">{t('Nada pendente. Tudo em dia.')}</p>
        )}
        <ul className="flex flex-col divide-y divide-line">
          {items.map((i) => (
            <li key={i.key}>
              <button
                className={cn('flex w-full gap-3 py-2.5 text-left', i.read && 'opacity-60')}
                onClick={() => {
                  if (!i.read) mark.mutate([i.key]);
                  onGo(i.target);
                }}
              >
                <span className="mt-0.5 shrink-0">{ICONS[i.kind]}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn('text-sm', !i.read && 'font-semibold')}>{i.title}</span>
                  {i.detail && <span className="text-xs text-muted">{i.detail}</span>}
                </span>
                {!i.read && (
                  <span aria-label={t('não lida')} className="mt-1.5 size-2 shrink-0 rounded-full bg-desp" />
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  );
}
