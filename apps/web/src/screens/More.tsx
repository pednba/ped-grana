import {
  ArrowLeftRight,
  Bell,
  Bot,
  ChevronRight,
  DatabaseBackup,
  Fingerprint,
  Landmark,
  Lock,
  MapPin,
  Repeat,
  Sparkles,
  ShieldCheck,
  Smartphone,
  Tags,
  TrendingUp,
  TabletSmartphone,
  Users,
  WandSparkles,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { getLang, LANGS, setLang, t, tn } from '@/lib/i18n';
import { Card } from '@/components/ui/card';
import { Sheet } from '@/components/ui/sheet';
import { getTheme, setTheme, type Theme } from '@/lib/theme';
import { cn } from '@/lib/cn';
import { useAi, useReviews, useThirdParties, useTransfers } from '@/lib/queries';
import { AiCategorizeSheet } from './AiCategorize';
import {
  androidApkHint,
  AndroidAppSheet,
  androidBridge,
  BiometricSheet,
  DevicesSheet,
  useAndroidApk,
} from './Devices';
import { androidAppVersion, androidFromStore } from '@ped/shared';
import { BackupSheet } from './Backup';
import { Lead3tLogo } from '@/components/Lead3tLogo';
import { Lead3tSheet } from './Lead3t';
import { ConnectorSheet } from './Connector';
import { InvestmentsSheet, investmentYieldLine, useInvestmentYield } from './Investments';
import { LoginProtectionSheet } from './LoginProtection';
import { CategoriesSection, PeopleSection, TagsSection } from './Registry';
import { recurrencesHint, RecurrencesSheet, useRecurrences } from './Recurrences';
import { RulesSheet } from './Rules';
import { balanceText, ThirdPartiesSheet } from './ThirdParties';
import { timelineHint, TimelineSheet, useTimeline } from './Timeline';
import { TransfersSheet } from './Transfers';

export function More({
  onLock,
  onReview,
  onAccounts,
  onSignedOut = () => {},
  driveResult = null,
}: {
  onLock: () => void;
  onReview: () => void;
  /** Contas e faturas (saíram da barra de baixo). */
  onAccounts: () => void;
  /** Depois de restaurar um backup ou apagar tudo: volta à tela de senha. */
  onSignedOut?: () => void;
  /** Volta do Google Drive (`/?drive=...`): abre Backup e dados com o resultado. */
  driveResult?: string | null;
}) {
  const [backup, setBackup] = useState(!!driveResult);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [connectorOpen, setConnectorOpen] = useState(false);
  const [lead3tOpen, setLead3tOpen] = useState(false);
  const timeline = useTimeline();
  const [theme, setThemeState] = useState<Theme>(getTheme());
  const [rules, setRules] = useState(false);
  const [transfers, setTransfers] = useState(false);
  const [protection, setProtection] = useState(false);
  const [bioOpen, setBioOpen] = useState(false);
  const [thirds, setThirds] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [devOpen, setDevOpen] = useState(false);
  const [apkOpen, setApkOpen] = useState(false);
  const [recOpen, setRecOpen] = useState(false);
  const [invOpen, setInvOpen] = useState(false);
  const invHint = investmentYieldLine(useInvestmentYield().data) ?? t('rendimento por aplicação e evolução');
  const [registry, setRegistry] = useState(false);
  const recHint = recurrencesHint(useRecurrences().data);
  const apkHint = androidApkHint(useAndroidApk().data, androidAppVersion(navigator.userAgent));
  const aiS = useAi().data;
  const aiHint = !aiS?.enabled
    ? t('opcional, com a sua chave da Anthropic')
    : aiS.pending
      ? t('lote enviado, aguardando')
      : aiS.candidates
        ? t('ligada · {n} sem categoria', { n: aiS.candidates })
        : t('ligada · tudo categorizado');
  const tp = useThirdParties().data;
  const tpHint = !tp?.people.length
    ? t('quem usa seu cartão e te paga depois')
    : tp.suggestions.length
      ? t('{n} Pix para confirmar', { n: tp.suggestions.length })
      : tp.people.length === 1
        ? balanceText(tp.people[0]!.name, tp.people[0]!.balanceCents)
        : t('{n} com saldo em aberto', { n: tp.people.filter((p) => p.balanceCents > 0).length });
  const open = useReviews().data?.open ?? 0;
  const tr = useTransfers().data;
  const trHint = tr
    ? [
        tr.suggested.length && tn(tr.suggested.length, '{n} sugerida', '{n} sugeridas'),
        tr.waiting.length && t('{n} sem par', { n: tr.waiting.length }),
      ]
        .filter(Boolean)
        .join(' · ') || t('entre suas contas')
    : t('entre suas contas');

  return (
    <div className="flex flex-col gap-3">
      <MenuSection title={t('Gestão')}>
        <MenuRow
          icon={<TrendingUp size={18} />}
          label={t('Investimentos')}
          hint={invHint}
          onClick={() => setInvOpen(true)}
        />
        <MenuRow
          icon={<Bell size={18} />}
          label={t('Revisão')}
          hint={open ? tn(open, '{n} aberto', '{n} abertos') : t('nada aberto')}
          alert={open > 0}
          onClick={onReview}
        />
        <MenuRow
          icon={<ArrowLeftRight size={18} />}
          label={t('Transferências')}
          hint={trHint}
          alert={!!tr && (tr.suggested.length > 0 || tr.waiting.length > 0)}
          onClick={() => setTransfers(true)}
        />
        <MenuRow
          icon={<Repeat size={18} />}
          label={t('Recorrentes')}
          hint={recHint}
          onClick={() => setRecOpen(true)}
        />
        <MenuRow
          icon={<Users size={18} />}
          label={t('Acerto com terceiros')}
          hint={tpHint}
          alert={!!tp?.suggestions.length}
          onClick={() => setThirds(true)}
        />
      </MenuSection>

      <MenuSection title={t('Organização')}>
        <MenuRow
          icon={<Landmark size={18} />}
          label={t('Contas e faturas')}
          hint={t('saldos, extratos e faturas dos cartões')}
          onClick={onAccounts}
        />
        <MenuRow
          icon={<WandSparkles size={18} />}
          label={t('Regras')}
          hint={t('categorizar e tratar automaticamente')}
          onClick={() => setRules(true)}
        />
        <MenuRow
          icon={<Tags size={18} />}
          label={t('Pessoas, categorias e tags')}
          hint={t('quem é quem, a árvore de categorias, etiquetas')}
          onClick={() => setRegistry(true)}
        />
        <MenuRow
          icon={<Sparkles size={18} />}
          label={t('Categorização por IA')}
          hint={aiHint}
          alert={!!aiS?.enabled && !aiS.pending && aiS.candidates > 0}
          onClick={() => setAiOpen(true)}
        />
      </MenuSection>

      <MenuSection title={t('Dispositivos')}>
        <MenuRow
          icon={<Smartphone size={18} />}
          label={t('Dispositivos e capturas')}
          hint={t('celulares e computadores pareados, notificações de compra')}
          onClick={() => setDevOpen(true)}
        />
        <MenuRow
          icon={<Bot size={18} />}
          label={t('Conector do Claude')}
          hint={t('perguntar e categorizar pelo Claude')}
          onClick={() => setConnectorOpen(true)}
        />
        <MenuRow
          icon={<Lead3tLogo size={20} />}
          label={t('Conector Lead3T')}
          hint={t('enviar lançamentos escolhidos para o Lead3T')}
          onClick={() => setLead3tOpen(true)}
        />
      </MenuSection>

      <MenuSection title={t('Dados')}>
        <MenuRow
          icon={<DatabaseBackup size={18} />}
          label={t('Backup e dados')}
          hint={t('backup cifrado, restaurar, exportar, apagar tudo')}
          onClick={() => setBackup(true)}
        />
        <MenuRow
          icon={<MapPin size={18} />}
          label={t('Linha do tempo do Google')}
          hint={timelineHint(timeline.data)}
          onClick={() => setTimelineOpen(true)}
        />
      </MenuSection>

      <MenuSection title={t('Segurança')}>
        <MenuRow
          icon={<ShieldCheck size={18} />}
          label={t('Proteção do login')}
          hint={t('verificação da Cloudflare antes da senha')}
          onClick={() => setProtection(true)}
        />
        {androidBridge() && (
          <MenuRow
            icon={<Fingerprint size={18} />}
            label={t('Entrada por biometria')}
            hint={t('entrar com a digital em vez da senha')}
            onClick={() => setBioOpen(true)}
          />
        )}
        <MenuRow
          icon={<Lock size={18} />}
          label={t('Bloquear agora')}
          hint={t('fecha o cofre; para entrar, a senha')}
          onClick={onLock}
          chevron={false}
        />
      </MenuSection>
      {backup && (
        <BackupSheet onClose={() => setBackup(false)} onSignedOut={onSignedOut} driveResult={driveResult} />
      )}
      {connectorOpen && <ConnectorSheet onClose={() => setConnectorOpen(false)} />}
      {lead3tOpen && <Lead3tSheet onClose={() => setLead3tOpen(false)} />}
      {timelineOpen && <TimelineSheet onClose={() => setTimelineOpen(false)} />}
      {rules && <RulesSheet onClose={() => setRules(false)} />}
      {transfers && <TransfersSheet onClose={() => setTransfers(false)} />}
      {bioOpen && <BiometricSheet onClose={() => setBioOpen(false)} />}
      {protection && <LoginProtectionSheet onClose={() => setProtection(false)} />}
      {thirds && <ThirdPartiesSheet onClose={() => setThirds(false)} />}
      {aiOpen && <AiCategorizeSheet onClose={() => setAiOpen(false)} />}
      {devOpen && <DevicesSheet onClose={() => setDevOpen(false)} />}
      {apkOpen && <AndroidAppSheet onClose={() => setApkOpen(false)} />}
      {recOpen && <RecurrencesSheet onClose={() => setRecOpen(false)} />}
      {invOpen && <InvestmentsSheet onClose={() => setInvOpen(false)} />}
      {registry && (
        <Sheet title={t('Pessoas, categorias e tags')} onClose={() => setRegistry(false)}>
          <div className="flex flex-col gap-3">
            <PeopleSection />
            <CategoriesSection />
            <TagsSection />
          </div>
        </Sheet>
      )}

      <SectionTitle>{t('Preferências')}</SectionTitle>
      <Card>
        <span className="font-display font-bold">{t('Aparência')}</span>
        <div className="flex gap-1 rounded-xl bg-chip p-1" role="radiogroup" aria-label={t('Tema')}>
          {(
            [
              ['system', 'Sistema'],
              ['light', 'Claro'],
              ['dark', 'Escuro'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              role="radio"
              aria-checked={theme === k}
              onClick={() => {
                setTheme(k);
                setThemeState(k);
              }}
              className={cn('min-h-9 flex-1 rounded-[9px] text-[13px]', theme === k && 'bg-panel font-bold')}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <span className="mt-2 font-display font-bold">Idioma · Language</span>
        <div className="flex gap-1 rounded-xl bg-chip p-1" role="radiogroup" aria-label={t('Idioma')}>
          {LANGS.map((l) => (
            <button
              key={l.id}
              role="radio"
              aria-checked={getLang() === l.id}
              onClick={() => setLang(l.id)}
              className={cn(
                'min-h-9 flex-1 rounded-[9px] text-[13px]',
                getLang() === l.id && 'bg-panel font-bold',
              )}
            >
              {l.label}
            </button>
          ))}
        </div>
      </Card>

      {!androidFromStore(navigator.userAgent) && (
        <MenuSection title={t('Sobre o app')}>
          <MenuRow
            icon={<TabletSmartphone size={18} />}
            label={t('App Android')}
            hint={apkHint}
            onClick={() => setApkOpen(true)}
          />
        </MenuSection>
      )}
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mt-1 px-1 text-xs font-semibold tracking-wide text-muted uppercase">{children}</h2>;
}

/** Um assunto do Mais: título discreto e as linhas num cartão. */
function MenuSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5" aria-label={title}>
      <SectionTitle>{title}</SectionTitle>
      <Card className="gap-0 p-0">{children}</Card>
    </section>
  );
}

function MenuRow({
  icon,
  label,
  hint,
  onClick,
  alert = false,
  chevron = true,
}: {
  icon: ReactNode;
  label: string;
  hint: string;
  onClick: () => void;
  /** Algo esperando você: o resumo ganha a cor de aviso. */
  alert?: boolean;
  chevron?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className="flex min-h-14 items-center gap-3 px-3.5 text-left [&+&]:border-t [&+&]:border-line"
    >
      <span className="text-brand">{icon}</span>
      <span className="flex flex-1 flex-col">
        <span className="font-semibold">{label}</span>
        <span className={cn('text-xs', alert ? 'font-semibold text-warn' : 'text-muted')}>{hint}</span>
      </span>
      {chevron && <ChevronRight size={18} className="text-muted" />}
    </button>
  );
}
