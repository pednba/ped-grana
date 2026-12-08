import type { AuthState } from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, Home as HomeIcon, Landmark, List, Menu } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { LanguageChoice } from '@/components/LanguageChoice';
import { Logo, Wordmark } from '@/components/Logo';
import { SharedFileImport } from '@/components/SharedFileImport';
import { hasChosenLang, t } from '@/lib/i18n';
import { api, LOCKED_EVENT } from '@/lib/api';
import { cn } from '@/lib/cn';
import { categoryIds, initialHomeFilters, type HomeFilters } from '@/lib/home-filters';
import { currentMonth } from '@/lib/months';
import { Accounts } from '@/screens/Accounts';
import { Bills } from '@/screens/Bills';
import { FilterBar } from '@/screens/FilterBar';
import { Home } from '@/screens/Home';
import { LockScreen } from '@/screens/LockScreen';
import { More } from '@/screens/More';
import { NotificationBell, NotificationsSheet } from '@/screens/Notifications';
import { ReviewSheet } from '@/screens/Review';
import type { NotificationTarget } from '@ped/shared';
import { resetTxFiltersMemory, Transactions } from '@/screens/Transactions';
import type { TxFilters } from '@/screens/tx-common';
import { clearScreen, loadScreen, saveScreen } from '@/lib/screen-memory';

type Tab = 'home' | 'tx' | 'bills' | 'accounts' | 'more';
const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'home', label: 'Início', icon: <HomeIcon size={20} /> },
  { id: 'tx', label: 'Transações', icon: <List size={20} /> },
  { id: 'bills', label: 'Faturas', icon: <CreditCard size={20} /> },
  { id: 'accounts', label: 'Contas', icon: <Landmark size={20} /> },
  { id: 'more', label: 'Mais', icon: <Menu size={20} /> },
];

export function App() {
  const qc = useQueryClient();
  const auth = useQuery({ queryKey: ['auth'], queryFn: () => api<AuthState>('/api/auth/state') });
  // Volta da autorização do Google Drive: abre Mais › Backup e dados com o resultado e limpa a URL.
  const [driveResult] = useState(() => new URLSearchParams(window.location.search).get('drive'));
  const [tab, setTab] = useState<Tab>(() => (driveResult ? 'more' : (loadScreen<Tab>('tab') ?? 'home')));
  const [filters, setFilters] = useState<HomeFilters>(
    () => loadScreen<HomeFilters>('home') ?? initialHomeFilters(),
  );
  // Aba e filtros do Início sobrevivem à página recarregada pelo Android ao trocar de app.
  useEffect(() => saveScreen('tab', tab), [tab]);
  useEffect(() => saveScreen('home', filters), [filters]);
  /** Revisão aberta: `''` todos os motivos, ou o motivo vindo do sino; `null` fechada. */
  const [review, setReview] = useState<string | null>(null);
  const [bellOpen, setBellOpen] = useState(false);
  const [txPreset, setTxPreset] = useState<Partial<TxFilters> | null>(null);
  /** Cartão a pré-selecionar nas Faturas quando se chega pelo sino. */
  const [billsCard, setBillsCard] = useState<string | null>(null);
  /** Conta a abrir já expandida na aba Contas (atalho do Início ou do sino). */
  const [openAccount, setOpenAccount] = useState<string | null>(null);

  useEffect(() => {
    if (driveResult) window.history.replaceState(null, '', window.location.pathname);
  }, [driveResult]);
  useEffect(() => {
    const onLocked = () => void qc.invalidateQueries({ queryKey: ['auth'] });
    window.addEventListener(LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(LOCKED_EVENT, onLocked);
  }, [qc]);

  if (!hasChosenLang()) return <LanguageChoice />;
  if (auth.isLoading) return null;
  if (auth.isError)
    return (
      <p className="p-6 text-center text-sm text-muted">{t('Não foi possível conectar ao servidor.')}</p>
    );
  if (!auth.data?.authenticated) {
    return (
      <LockScreen
        initialized={auth.data?.initialized ?? false}
        turnstileSiteKey={auth.data?.turnstileSiteKey}
        onUnlocked={() => void qc.invalidateQueries({ queryKey: ['auth'] })}
      />
    );
  }

  const go = (target: NotificationTarget) => {
    setBellOpen(false);
    if (target.screen === 'review') setReview(target.reason);
    else if (target.screen === 'bills') {
      setBillsCard(target.cardId);
      setTab('bills');
    } else {
      setOpenAccount(target.accountId);
      setTab('accounts');
    }
  };
  const openTab = (next: Tab) => {
    setBillsCard(null);
    setOpenAccount(null);
    setTab(next);
  };

  // Sessão encerrada (bloquear, restaurar backup, apagar tudo): nada da sessão fica na memória.
  const signedOut = () => {
    qc.clear();
    resetTxFiltersMemory();
    clearScreen();
    void qc.invalidateQueries({ queryKey: ['auth'] });
  };
  const lock = async () => {
    await api('/api/auth/lock', { method: 'POST' });
    signedOut();
  };

  return (
    <div className="mx-auto flex h-full max-w-xl flex-col">
      <header className="flex items-center justify-between border-b border-line bg-panel px-4 pb-2.5 pt-[max(12px,env(safe-area-inset-top))]">
        <button
          className="flex items-center gap-2 rounded-lg"
          aria-label={t('Ir para hoje')}
          title={t('Ir para hoje')}
          onClick={() => {
            openTab('home');
            setFilters((f) => ({ ...f, month: currentMonth(), span: 1 }));
          }}
        >
          <Logo size={28} />
          <Wordmark />
        </button>
        <NotificationBell onOpen={() => setBellOpen(true)} />
      </header>
      {tab === 'home' && <FilterBar filters={filters} onChange={setFilters} />}
      <main className="flex-1 overflow-y-auto px-4 py-3.5">
        {tab === 'home' && (
          <Home
            filters={filters}
            onFilters={setFilters}
            onOpenBills={() => openTab('bills')}
            onOpenAccount={(id) => {
              setOpenAccount(id);
              setTab('accounts');
            }}
            onOpenTransactions={(p) => {
              setTxPreset(p);
              setTab('tx');
            }}
          />
        )}
        {tab === 'tx' && (
          <Transactions
            homeCategoryIds={categoryIds(filters)}
            onClearHomeCategories={() => setFilters((f) => ({ ...f, categories: {} }))}
            homeMonth={filters.month}
            onMonth={(month) => setFilters((f) => ({ ...f, month }))}
            preset={txPreset}
            onPresetUsed={() => setTxPreset(null)}
          />
        )}
        {tab === 'bills' && <Bills key={billsCard ?? ''} initialCardId={billsCard} />}
        {tab === 'accounts' && <Accounts key={openAccount ?? ''} initialOpen={openAccount} />}
        {tab === 'more' && (
          <More
            onLock={() => void lock()}
            onReview={() => setReview('')}
            onSignedOut={signedOut}
            driveResult={driveResult}
          />
        )}
      </main>
      <nav
        aria-label={t('Navegação principal')}
        className="grid grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)]"
      >
        {TABS.map((it) => (
          <button
            key={it.id}
            aria-current={tab === it.id ? 'page' : undefined}
            onClick={() => openTab(it.id)}
            className={cn(
              'flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px]',
              tab === it.id ? 'font-semibold text-brand' : 'text-muted',
            )}
          >
            {it.icon}
            {t(it.label)}
          </button>
        ))}
      </nav>
      {bellOpen && <NotificationsSheet onClose={() => setBellOpen(false)} onGo={go} />}
      {review !== null && <ReviewSheet initialReason={review} onClose={() => setReview(null)} />}
      <SharedFileImport />
    </div>
  );
}
