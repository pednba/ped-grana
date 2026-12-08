import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  ChevronRight,
  DatabaseBackup,
  Lock,
  Repeat,
  Sparkles,
  ShieldCheck,
  Smartphone,
  TabletSmartphone,
  Users,
  WandSparkles,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { getLang, LANGS, setLang, t, tn } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { getTheme, setTheme, type Theme } from '@/lib/theme';
import { cn } from '@/lib/cn';
import { useAi, useReviews, useThirdParties, useTransfers } from '@/lib/queries';
import { AiCategorizeSheet } from './AiCategorize';
import { androidApkHint, AndroidAppSheet, DevicesSheet, useAndroidApk } from './Devices';
import { androidAppVersion, androidFromStore } from '@ped/shared';
import { BackupSheet } from './Backup';
import { LoginProtectionSheet } from './LoginProtection';
import { CategoriesSection, PeopleSection, TagsSection } from './Registry';
import { recurrencesHint, RecurrencesSheet, useRecurrences } from './Recurrences';
import { ReportsSheet } from './Reports';
import { RulesSheet } from './Rules';
import { balanceText, ThirdPartiesSheet } from './ThirdParties';
import { TransfersSheet } from './Transfers';

export function More({
  onLock,
  onReview,
  onSignedOut = () => {},
  driveResult = null,
}: {
  onLock: () => void;
  onReview: () => void;
  /** Depois de restaurar um backup ou apagar tudo: volta à tela de senha. */
  onSignedOut?: () => void;
  /** Volta do Google Drive (`/?drive=...`): abre Backup e dados com o resultado. */
  driveResult?: string | null;
}) {
  const [backup, setBackup] = useState(!!driveResult);
  const [theme, setThemeState] = useState<Theme>(getTheme());
  const [rules, setRules] = useState(false);
  const [transfers, setTransfers] = useState(false);
  const [protection, setProtection] = useState(false);
  const [thirds, setThirds] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [devOpen, setDevOpen] = useState(false);
  const [apkOpen, setApkOpen] = useState(false);
  const [recOpen, setRecOpen] = useState(false);
  const [repOpen, setRepOpen] = useState(false);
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
      <Card className="gap-0 p-0">
        <MenuRow
          icon={<Bell size={18} />}
          label={t('Revisão')}
          hint={open ? tn(open, '{n} aberto', '{n} abertos') : t('nada aberto')}
          onClick={onReview}
        />
        <MenuRow
          icon={<WandSparkles size={18} />}
          label={t('Regras')}
          hint={t('categorizar e tratar automaticamente')}
          onClick={() => setRules(true)}
        />
        <MenuRow
          icon={<ArrowLeftRight size={18} />}
          label={t('Transferências')}
          hint={trHint}
          onClick={() => setTransfers(true)}
        />
        <MenuRow
          icon={<Repeat size={18} />}
          label={t('Recorrentes')}
          hint={recHint}
          onClick={() => setRecOpen(true)}
        />
        <MenuRow
          icon={<BarChart3 size={18} />}
          label={t('Relatórios')}
          hint={t('categoria × mês, estabelecimentos, CSV')}
          onClick={() => setRepOpen(true)}
        />
        <MenuRow
          icon={<Users size={18} />}
          label={t('Acerto com terceiros')}
          hint={tpHint}
          onClick={() => setThirds(true)}
        />
        <MenuRow
          icon={<Sparkles size={18} />}
          label={t('Categorização por IA')}
          hint={aiHint}
          onClick={() => setAiOpen(true)}
        />
        {!androidFromStore(navigator.userAgent) && (
          <MenuRow
            icon={<TabletSmartphone size={18} />}
            label={t('App Android')}
            hint={apkHint}
            onClick={() => setApkOpen(true)}
          />
        )}
        <MenuRow
          icon={<Smartphone size={18} />}
          label={t('Celular e capturas')}
          hint={t('app Android, notificações de compra')}
          onClick={() => setDevOpen(true)}
        />
        <MenuRow
          icon={<DatabaseBackup size={18} />}
          label={t('Backup e dados')}
          hint={t('backup cifrado, restaurar, exportar, apagar tudo')}
          onClick={() => setBackup(true)}
        />
        <MenuRow
          icon={<ShieldCheck size={18} />}
          label={t('Proteção do login')}
          hint={t('verificação da Cloudflare antes da senha')}
          onClick={() => setProtection(true)}
        />
      </Card>
      {backup && (
        <BackupSheet onClose={() => setBackup(false)} onSignedOut={onSignedOut} driveResult={driveResult} />
      )}
      {rules && <RulesSheet onClose={() => setRules(false)} />}
      {transfers && <TransfersSheet onClose={() => setTransfers(false)} />}
      {protection && <LoginProtectionSheet onClose={() => setProtection(false)} />}
      {thirds && <ThirdPartiesSheet onClose={() => setThirds(false)} />}
      {aiOpen && <AiCategorizeSheet onClose={() => setAiOpen(false)} />}
      {devOpen && <DevicesSheet onClose={() => setDevOpen(false)} />}
      {apkOpen && <AndroidAppSheet onClose={() => setApkOpen(false)} />}
      {recOpen && <RecurrencesSheet onClose={() => setRecOpen(false)} />}
      {repOpen && <ReportsSheet onClose={() => setRepOpen(false)} />}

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

      <PeopleSection />
      <CategoriesSection />
      <TagsSection />

      <Button onClick={onLock}>
        <Lock size={16} /> {t('Bloquear agora')}
      </Button>
    </div>
  );
}

function MenuRow({
  icon,
  label,
  hint,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex min-h-14 items-center gap-3 px-3.5 text-left [&+&]:border-t [&+&]:border-line"
    >
      <span className="text-brand">{icon}</span>
      <span className="flex flex-1 flex-col">
        <span className="font-semibold">{label}</span>
        <span className="text-xs text-muted">{hint}</span>
      </span>
      <ChevronRight size={18} className="text-muted" />
    </button>
  );
}
