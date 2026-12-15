import type { AuthState } from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BarChart3,
  Eye,
  EyeOff,
  Home as HomeIcon,
  List,
  Menu,
  Plus,
  Target,
  VenetianMask,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useBackLayer } from '@/lib/back';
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
import { Goals, GoalsSignal } from '@/screens/Goals';
import { Segmented } from '@/components/ui/field';
import { FilterBar } from '@/screens/FilterBar';
import { Home } from '@/screens/Home';
import { ConnectApprovalSheet } from '@/screens/Connector';
import { LockScreen } from '@/screens/LockScreen';
import { More } from '@/screens/More';
import { NotificationBell, NotificationsSheet } from '@/screens/Notifications';
import { nextPrivacyMode, setPrivacyMode, usePrivacyMode, type PrivacyMode } from '@/lib/privacy';
import { Reports } from '@/screens/Reports';
import { ReviewSheet } from '@/screens/Review';
import type { NotificationTarget } from '@ped/shared';
import { resetTxFiltersMemory, Transactions } from '@/screens/Transactions';
import { ManualSheet } from '@/screens/TxForms';
import type { TxFilters } from '@/screens/tx-common';
import { clearScreen, loadScreen, saveScreen } from '@/lib/screen-memory';

/** Contas (com Faturas) saiu da barra: abre pelo Mais e pelos atalhos do Início e do sino. */
type Tab = 'home' | 'tx' | 'goals' | 'reports' | 'accounts' | 'more';
/** Contas e Faturas dividem a tela Contas. */
type AccountsView = 'accounts' | 'bills';
const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'home', label: 'Início', icon: <HomeIcon size={20} /> },
  { id: 'tx', label: 'Transações', icon: <List size={20} /> },
  { id: 'goals', label: 'Metas', icon: <Target size={20} /> },
  { id: 'reports', label: 'Relatórios', icon: <BarChart3 size={20} /> },
  { id: 'more', label: 'Mais', icon: <Menu size={20} /> },
];
const TAB_IDS = new Set<string>([...TABS.map((x) => x.id), 'accounts']);
/** Aba acesa na barra: Contas mora no Mais. */
const barTab = (tab: Tab): Tab => (tab === 'accounts' ? 'more' : tab);

const PRIVACY_LABEL = {
  real: 'Ocultar valores',
  hidden: 'Mostrar valores fictícios (demonstração)',
  demo: 'Voltar aos valores reais',
} as const;

/** Olho no topo: real → oculto → demonstração (valores fictícios) → real. Só neste aparelho. */
function PrivacyButton({ mode }: { mode: PrivacyMode }) {
  const Icon = mode === 'real' ? Eye : mode === 'hidden' ? EyeOff : VenetianMask;
  return (
    <button
      aria-label={t(PRIVACY_LABEL[mode])}
      title={t(PRIVACY_LABEL[mode])}
      onClick={() => setPrivacyMode(nextPrivacyMode(mode))}
      className={cn(
        'flex min-h-11 w-11 items-center justify-center',
        mode === 'real' ? 'text-muted' : 'text-warn',
      )}
    >
      <Icon size={21} />
    </button>
  );
}

export function App() {
  const privacy = usePrivacyMode();
  const qc = useQueryClient();
  const auth = useQuery({ queryKey: ['auth'], queryFn: () => api<AuthState>('/api/auth/state') });
  // Volta da autorização do Google Drive: abre Mais › Backup e dados com o resultado e limpa a URL.
  const [driveResult] = useState(() => new URLSearchParams(window.location.search).get('drive'));
  // Pedido de conexão do Claude: espera o login e abre a aprovação.
  const [connectId, setConnectId] = useState(() =>
    new URLSearchParams(window.location.search).get('conectar'),
  );
  const [tab, setTab] = useState<Tab>(() => {
    if (driveResult) return 'more';
    const saved = loadScreen<string>('tab');
    // A aba Faturas virou parte de Contas.
    if (saved === 'bills') return 'accounts';
    return saved && TAB_IDS.has(saved) ? (saved as Tab) : 'home';
  });
  const [accountsView, setAccountsView] = useState<AccountsView>(() =>
    loadScreen<string>('tab') === 'bills'
      ? 'bills'
      : (loadScreen<AccountsView>('accountsView') ?? 'accounts'),
  );
  useEffect(() => saveScreen('accountsView', accountsView), [accountsView]);
  const [filters, setFilters] = useState<HomeFilters>(
    () => loadScreen<HomeFilters>('home') ?? initialHomeFilters(),
  );
  // Aba e filtros do Início sobrevivem à página recarregada pelo Android ao trocar de app.
  useEffect(() => saveScreen('tab', tab), [tab]);
  useEffect(() => saveScreen('home', filters), [filters]);
  /** Revisão aberta: `''` todos os motivos, ou o motivo vindo do sino; `null` fechada. */
  const [review, setReview] = useState<string | null>(null);
  const [bellOpen, setBellOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [txPreset, setTxPreset] = useState<Partial<TxFilters> | null>(null);
  /** Cartão a pré-selecionar nas Faturas quando se chega pelo sino. */
  const [billsCard, setBillsCard] = useState<string | null>(null);
  /** Conta a abrir já expandida na aba Contas (atalho do Início ou do sino). */
  const [openAccount, setOpenAccount] = useState<string | null>(null);

  /** Lançamentos abertos pelo atalho das Metas: voltar retorna às Metas (e à meta que estava aberta). */
  const [backToGoals, setBackToGoals] = useState<{ goalId: string | null } | null>(null);
  const [goalOpen, setGoalOpen] = useState<string | null>(null);
  /** Contas aberta pelo Mais: voltar retorna ao Mais. */
  const [accountsFromMore, setAccountsFromMore] = useState(false);

  // Voltar do Android fora do Início leva ao Início (lá, sai do app).
  const returnToGoals = (back: { goalId: string | null }) => {
    setGoalOpen(back.goalId);
    setBackToGoals(null);
    setTab('goals');
  };
  useBackLayer(tab !== 'home' && !!auth.data?.authenticated, () => {
    setBillsCard(null);
    setOpenAccount(null);
    if (tab === 'tx' && backToGoals) return returnToGoals(backToGoals);
    setBackToGoals(null);
    const fromMore = tab === 'accounts' && accountsFromMore;
    setAccountsFromMore(false);
    setTab(fromMore ? 'more' : 'home');
  });
  useEffect(() => {
    if (driveResult || connectId) window.history.replaceState(null, '', window.location.pathname);
  }, [driveResult, connectId]);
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
      setAccountsView('bills');
      setTab('accounts');
    } else if (target.screen === 'goals') setTab('goals');
    else {
      setOpenAccount(target.accountId);
      setAccountsView('accounts');
      setTab('accounts');
    }
  };
  const openTab = (next: Tab) => {
    setBackToGoals(null);
    setGoalOpen(null);
    setBillsCard(null);
    setOpenAccount(null);
    setAccountsFromMore(false);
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
    // Trocar o modo de privacidade redesenha tudo com os valores no novo formato.
    <div key={privacy} className="mx-auto flex h-full max-w-xl flex-col">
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
          {privacy === 'demo' && (
            <span className="rounded-full border border-warn px-1.5 text-[10px] font-semibold text-warn uppercase">
              {t('demo')}
            </span>
          )}
        </button>
        <div className="flex items-center">
          <PrivacyButton mode={privacy} />
          <button
            aria-label={t('Novo lançamento')}
            title={t('Novo lançamento')}
            onClick={() => setManualOpen(true)}
            className="flex min-h-11 w-11 items-center justify-center text-muted"
          >
            <Plus size={22} />
          </button>
          <NotificationBell onOpen={() => setBellOpen(true)} />
        </div>
      </header>
      {manualOpen && <ManualSheet onClose={() => setManualOpen(false)} />}
      {tab === 'home' && <FilterBar filters={filters} onChange={setFilters} />}
      <main className="flex-1 overflow-y-auto px-4 py-3.5">
        {tab === 'home' && (
          <Home
            filters={filters}
            onFilters={setFilters}
            onOpenBills={() => {
              openTab('accounts');
              setAccountsView('bills');
            }}
            onOpenAccount={(id) => {
              setOpenAccount(id);
              setAccountsView('accounts');
              setTab('accounts');
            }}
            onOpenTransactions={(p) => {
              setTxPreset(p);
              setTab('tx');
            }}
            onOpenGoals={() => openTab('goals')}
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
            onBackToGoals={backToGoals ? () => returnToGoals(backToGoals) : undefined}
          />
        )}
        {tab === 'goals' && (
          <Goals
            initialOpen={goalOpen}
            onOpenTransactions={(p, goalId) => {
              setBackToGoals({ goalId: goalId ?? null });
              setTxPreset(p);
              setTab('tx');
            }}
          />
        )}
        {tab === 'accounts' && (
          <div className="flex flex-col gap-3">
            <Segmented
              label={t('Contas ou faturas')}
              value={accountsView}
              onChange={(v) => {
                setBillsCard(null);
                setOpenAccount(null);
                setAccountsView(v);
              }}
              options={[
                ['accounts', t('Contas')],
                ['bills', t('Faturas')],
              ]}
            />
            {accountsView === 'bills' ? (
              <Bills key={billsCard ?? ''} initialCardId={billsCard} />
            ) : (
              <Accounts key={openAccount ?? ''} initialOpen={openAccount} />
            )}
          </div>
        )}
        {tab === 'reports' && <Reports />}
        {tab === 'more' && (
          <More
            onAccounts={() => {
              openTab('accounts');
              setAccountsFromMore(true);
            }}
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
            aria-current={barTab(tab) === it.id ? 'page' : undefined}
            onClick={() => openTab(it.id)}
            className={cn(
              'flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px]',
              barTab(tab) === it.id ? 'font-semibold text-brand' : 'text-muted',
            )}
          >
            <span className="relative">
              {it.icon}
              {it.id === 'goals' && <GoalsSignal />}
            </span>
            {t(it.label)}
          </button>
        ))}
      </nav>
      {bellOpen && <NotificationsSheet onClose={() => setBellOpen(false)} onGo={go} />}
      {review !== null && <ReviewSheet initialReason={review} onClose={() => setReview(null)} />}
      <SharedFileImport />
      {connectId && <ConnectApprovalSheet id={connectId} onClose={() => setConnectId(null)} />}
    </div>
  );
}
