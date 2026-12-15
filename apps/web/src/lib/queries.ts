import type {
  Account,
  InstallmentPlans,
  Card,
  CategoryTree,
  Dashboard,
  ImportBatchInfo,
  Institution,
  Person,
  ReviewList,
  RuleApplicationInfo,
  RuleInfo,
  StatementInfo,
  Tag,
  TransferLegInfo,
  TransferList,
  TxDetail,
  TxPage,
  NotificationList,
  ThirdPartySettlement,
  AiHabits,
  AiStatus,
} from '@ped/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from './api';

export const K = {
  people: ['people'],
  institutions: ['institutions'],
  accounts: ['accounts'],
  cards: ['cards'],
  categories: ['categories'],
  tags: ['tags'],
  statements: ['statements'],
  imports: ['imports'],
  inbox: ['imports', 'inbox'],
  transactions: ['transactions'],
  rules: ['rules'],
  reviews: ['reviews'],
  transfers: ['transfers'],
  dashboard: ['dashboard'],
  notifications: ['notifications'],
  thirdParties: ['third-parties'],
  ai: ['ai'],
  aiHabits: ['ai', 'habits'],
  devices: ['devices'],
  captures: ['captures'],
  android: ['android'],
};

export const useThirdParties = () =>
  useQuery({ queryKey: K.thirdParties, queryFn: () => api<ThirdPartySettlement>('/api/third-parties') });
export const useAi = () => useQuery({ queryKey: K.ai, queryFn: () => api<AiStatus>('/api/ai') });
/** Perguntas sobre hábitos; enquanto a IA pensa, confere de 3 em 3 segundos. */
export const useAiHabits = () =>
  useQuery({
    queryKey: K.aiHabits,
    queryFn: () => api<AiHabits>('/api/ai/habits'),
    refetchInterval: (q) => (q.state.data?.generatingSince ? 3000 : false),
  });
export const usePeople = () => useQuery({ queryKey: K.people, queryFn: () => api<Person[]>('/api/people') });
export const useInstitutions = () =>
  useQuery({ queryKey: K.institutions, queryFn: () => api<Institution[]>('/api/institutions') });
export const useAccounts = () =>
  useQuery({ queryKey: K.accounts, queryFn: () => api<Account[]>('/api/accounts') });
export const useCards = () => useQuery({ queryKey: K.cards, queryFn: () => api<Card[]>('/api/cards') });
export const useCategories = () =>
  useQuery({ queryKey: K.categories, queryFn: () => api<CategoryTree[]>('/api/categories') });
export const useTags = () => useQuery({ queryKey: K.tags, queryFn: () => api<Tag[]>('/api/tags') });
export const useStatements = () =>
  useQuery({ queryKey: K.statements, queryFn: () => api<StatementInfo[]>('/api/statements') });
export const useImports = () =>
  useQuery({ queryKey: K.imports, queryFn: () => api<ImportBatchInfo[]>('/api/imports') });

/** Lista paginada por cursor; `qs` é a query string dos filtros (sem cursor). */
export const useTransactions = (qs: string) =>
  useInfiniteQuery({
    queryKey: [...K.transactions, 'list', qs],
    queryFn: ({ pageParam }) =>
      api<TxPage>(`/api/transactions?${qs}${pageParam ? `${qs ? '&' : ''}cursor=${pageParam}` : ''}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
export const useTransaction = (id: string) =>
  useQuery({
    queryKey: [...K.transactions, 'detail', id],
    queryFn: () => api<TxDetail>(`/api/transactions/${id}`),
  });

export const useRules = () => useQuery({ queryKey: K.rules, queryFn: () => api<RuleInfo[]>('/api/rules') });
export const useRuleApplications = (id: string) =>
  useQuery({
    queryKey: [...K.rules, 'applications', id],
    queryFn: () => api<RuleApplicationInfo[]>(`/api/rules/${id}/applications`),
  });
/** Itens de revisão; `reason` vazio = todos os motivos. O contador `open` alimenta o sino. */
export const useReviews = (reason = '') =>
  useQuery({
    queryKey: [...K.reviews, reason],
    queryFn: () => api<ReviewList>(`/api/reviews?limit=500${reason ? `&reason=${reason}` : ''}`),
    placeholderData: keepPreviousData,
  });
/** Compras parceladas em curso; fica sob `dashboard` para recarregar junto com o Início. */
export const useInstallments = (qs: string) =>
  useQuery({
    queryKey: [...K.dashboard, 'installments', qs],
    queryFn: () => api<InstallmentPlans>(`/api/installments?${qs}`),
    placeholderData: keepPreviousData,
  });

/** Transferências entre contas próprias: sugestões, confirmadas e as que aguardam a outra perna. */
export const useTransfers = () =>
  useQuery({ queryKey: K.transfers, queryFn: () => api<TransferList>('/api/transfers') });
export const useTransferCandidates = (txId: string) =>
  useQuery({
    queryKey: [...K.transfers, 'candidates', txId],
    queryFn: () => api<TransferLegInfo[]>(`/api/transactions/${txId}/transfer-candidates`),
  });

/** Resumo do Início; `qs` vem de `dashboardQs`. Mantém o anterior na tela enquanto troca de filtro. */
export const useDashboard = (qs: string) =>
  useQuery({
    queryKey: [...K.dashboard, qs],
    queryFn: () => api<Dashboard>(`/api/dashboard?${qs}`),
    placeholderData: keepPreviousData,
  });
/** Notificações do sino (contagem de não lidas e itens). */
export const useNotifications = () =>
  useQuery({
    queryKey: K.notifications,
    queryFn: () => api<NotificationList>('/api/notifications'),
    placeholderData: keepPreviousData,
  });
