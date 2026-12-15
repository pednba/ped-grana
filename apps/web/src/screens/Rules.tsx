import type { Condition, RuleAction, RuleField, RuleOp } from '@ped/core';
import {
  KIND_LABELS,
  RULE_ACTION_LABELS,
  RULE_FIELD_LABELS,
  RULE_OP_LABELS,
  TREATMENT_LABELS,
  type RuleInfo,
  type RuleInput,
  type RulePreview,
} from '@ped/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError, Segmented, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { brl, dateTime, dayMonth } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import {
  K,
  useAccounts,
  useCards,
  useCategories,
  usePeople,
  useRuleApplications,
  useRules,
  useTags,
} from '@/lib/queries';
import {
  EDITOR_FIELDS,
  fromCondition,
  newRow,
  opsFor,
  PICK_FIELDS,
  toCondition,
  withField,
  withOp,
  type CondRow,
  type MatchMode,
} from '@/lib/rule-form';
import { useSave } from '@/lib/save';
import { SuggestionList } from './RuleSuggestions';
import { categoryOptions, Chips } from './tx-common';

type Options = readonly (readonly [string, string])[];
type Pickers = Record<(typeof PICK_FIELDS)[number], Options> & {
  treatment: Options;
  tag: Options;
};

/** Listas de escolha (cartões, contas, pessoas…) usadas nas condições e nas ações. */
function usePickers(): Pickers {
  const cards = useCards().data ?? [];
  const accounts = useAccounts().data ?? [];
  const people = usePeople().data ?? [];
  const cats = useCategories().data ?? [];
  const tags = useTags().data ?? [];
  return {
    card: cards.map((c) => [c.id, `${c.name} •••${c.last4Main}`] as const),
    account: accounts.map((a) => [a.id, a.name] as const),
    person: people.map((p) => [p.id, p.name] as const),
    category: categoryOptions(cats),
    kind: Object.entries(KIND_LABELS),
    origin: [
      ['import', t('Importação')],
      ['capture', t('Capturada no celular')],
      ['manual', t('Manual')],
    ],
    direction: [
      ['debit', t('Saída')],
      ['credit', t('Entrada')],
    ],
    treatment: Object.entries(TREATMENT_LABELS),
    tag: tags.map((tg) => [tg.id, tg.name] as const),
  };
}

const isPick = (f: RuleField): f is (typeof PICK_FIELDS)[number] =>
  (PICK_FIELDS as readonly string[]).includes(f);
const nameOf = (opts: Options, id: string) => opts.find(([k]) => k === id)?.[1] ?? id;

/** Condição em texto corrido, para a lista e para as regras que o editor não abre. */
export function describeCondition(c: Condition, p: Pickers): string {
  if ('all' in c) return c.all.map((x) => describeCondition(x, p)).join(` ${t('e')} `);
  if ('any' in c) return `(${c.any.map((x) => describeCondition(x, p)).join(` ${t('ou')} `)})`;
  if ('not' in c) return t('não ({cond})', { cond: describeCondition(c.not, p) });
  const field = RULE_FIELD_LABELS[c.field] ?? c.field;
  const op = RULE_OP_LABELS[c.op] ?? c.op;
  const show = (v: unknown) => {
    if (c.field === 'amount') return brl(Number(v));
    return isPick(c.field) ? nameOf(p[c.field], String(v)) : `"${String(v)}"`;
  };
  if (c.op === 'between' && Array.isArray(c.value))
    return t('{field} entre {min} e {max}', { field, min: show(c.value[0]), max: show(c.value[1]) });
  const value = Array.isArray(c.value) ? c.value.map(show).join(', ') : show(c.value);
  return `${field} ${op} ${value}`;
}

function describeAction(a: RuleAction, p: Pickers): string {
  const label = RULE_ACTION_LABELS[a.type];
  switch (a.type) {
    case 'set_treatment':
      return `${label}: ${nameOf(p.treatment, a.treatment)}`;
    case 'set_category':
      return `${label}: ${nameOf(p.category, a.categoryId)}`;
    case 'set_person':
      return `${label}: ${nameOf(p.person, a.personId)}`;
    case 'add_tag':
      return `${label}: ${nameOf(p.tag, a.tagId)}`;
    default:
      return label;
  }
}

/** Valor inicial de um editor aberto a partir de um lançamento ("Criar regra"). */
export interface RuleSeed {
  name: string;
  rows: CondRow[];
  actions: RuleAction[];
}

type Editing = { rule: RuleInfo } | { seed?: RuleSeed };

/** Regras (Mais → Regras): as suas primeiro, por prioridade; as de sistema só para consulta. */
export function RulesSheet({ onClose }: { onClose: () => void }) {
  const q = useRules();
  const p = usePickers();
  const [editing, setEditing] = useState<Editing | null>(null);
  const toggle = useSave([K.rules, K.transactions, K.reviews]);

  if (editing) {
    return 'rule' in editing && editing.rule.isSystem ? (
      <SystemRuleSheet rule={editing.rule} onClose={() => setEditing(null)} />
    ) : (
      <RuleEditor
        rule={'rule' in editing ? editing.rule : undefined}
        seed={'seed' in editing ? editing.seed : undefined}
        onClose={() => setEditing(null)}
      />
    );
  }

  const list = q.data ?? [];
  const mine = list.filter((r) => !r.isSystem).sort((a, b) => a.priority - b.priority);
  const system = list.filter((r) => r.isSystem);

  return (
    <Sheet title={t('Regras')} onClose={onClose}>
      <p className="text-sm text-muted">
        {t(
          'Regras categorizam e tratam lançamentos automaticamente. A de menor número de prioridade vence quando duas mexem no mesmo campo. Nenhuma regra apaga lançamentos.',
        )}
      </p>
      <Button variant="primary" onClick={() => setEditing({})}>
        <Plus size={16} /> {t('Nova regra')}
      </Button>
      <FormError message={q.error?.message ?? toggle.error} />
      {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
      {!q.isLoading && !mine.length && (
        <p className="text-sm text-muted">{t('Você ainda não criou regras.')}</p>
      )}
      <ul aria-label={t('Suas regras')} className="flex flex-col gap-2">
        {mine.map((r) => (
          <li key={r.id} className="flex items-start gap-2 rounded-2xl border border-line p-3">
            <button
              className="flex min-w-0 flex-1 flex-col gap-1 text-left"
              onClick={() => setEditing({ rule: r })}
            >
              <span className="font-semibold">{r.name}</span>
              <span className="text-xs text-muted">
                {describeCondition(r.conditions, p)} → {r.actions.map((a) => describeAction(a, p)).join('; ')}
              </span>
              <span className="flex flex-wrap gap-1">
                <Badge tone="brand">{t('prioridade {n}', { n: r.priority })}</Badge>
                {r.applyMode === 'future_only' && <Badge tone="exc">{t('só as próximas')}</Badge>}
                <Badge tone="rec">{tn(r.applied, '{n} aplicado', '{n} aplicados')}</Badge>
              </span>
            </button>
            <label className="flex min-h-11 items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                className="size-5 accent-brand"
                checked={r.enabled}
                disabled={toggle.pending}
                aria-label={t('Ativa: {name}', { name: r.name })}
                onChange={(e) =>
                  toggle.run('PATCH', `/api/rules/${r.id}`, { enabled: e.target.checked, version: r.version })
                }
              />
              {t('ativa')}
            </label>
          </li>
        ))}
      </ul>
      <SuggestionList />
      {system.length > 0 && (
        <>
          <h3 className="pt-2 font-display font-bold">{t('Regras do sistema')}</h3>
          <ul aria-label={t('Regras do sistema')} className="flex flex-col gap-2">
            {system.map((r) => (
              <li key={r.id}>
                <button
                  className="flex w-full flex-col gap-1 rounded-2xl border border-line p-3 text-left"
                  onClick={() => setEditing({ rule: r })}
                >
                  <span className="font-semibold">{r.name}</span>
                  <span className="text-xs text-muted">
                    {tn(r.applied, '{n} aplicado · fixa, não editável', '{n} aplicados · fixa, não editável')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}

function SystemRuleSheet({ rule, onClose }: { rule: RuleInfo; onClose: () => void }) {
  const p = usePickers();
  return (
    <Sheet title={t('Regra do sistema')} onClose={onClose}>
      <span className="font-display text-[15px] font-bold">{rule.name}</span>
      <p className="text-sm">
        <strong>{t('Se')}</strong> {describeCondition(rule.conditions, p)}
      </p>
      <p className="text-sm">
        <strong>{t('Então')}</strong> {rule.actions.map((a) => describeAction(a, p)).join('; ')}
      </p>
      {rule.justification && <p className="text-sm text-muted">{rule.justification}</p>}
      <p className="text-xs text-muted">
        {tn(rule.applied, '{n} lançamento segue esta regra.', '{n} lançamentos seguem esta regra.')}
      </p>
    </Sheet>
  );
}

/** Modos de aplicação (em português; t() na hora de exibir). */
const APPLY_MODES = [
  ['retroactive', 'Já importados e próximos'],
  ['future_only', 'Só os próximos'],
] as const;

export function RuleEditor({
  rule,
  seed,
  onClose,
  onSaved,
}: {
  rule?: RuleInfo;
  seed?: RuleSeed;
  onClose: () => void;
  /** Depois de gravar (padrão: fechar). */
  onSaved?: () => void;
}) {
  const p = usePickers();
  const parsed = rule ? fromCondition(rule.conditions) : null;
  const [name, setName] = useState(rule?.name ?? seed?.name ?? '');
  const [priority, setPriority] = useState(String(rule?.priority ?? 100));
  const [mode, setMode] = useState<MatchMode>(parsed?.mode ?? 'all');
  const [rows, setRows] = useState<CondRow[]>(parsed?.rows ?? seed?.rows ?? [newRow()]);
  const [actions, setActions] = useState<RuleAction[]>(
    rule?.actions ?? seed?.actions ?? [{ type: 'set_category', categoryId: '' }],
  );
  const [applyMode, setApplyMode] = useState(rule?.applyMode ?? 'retroactive');
  const [justification, setJustification] = useState(rule?.justification ?? '');
  const [preview, setPreview] = useState<{ key: string; result: RulePreview } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const save = useSave([K.rules, K.transactions, K.reviews, K.statements], onSaved ?? onClose);
  // Regra com árvore que o editor não representa: as condições ficam como estão.
  const lockedConditions = rule && !parsed ? rule.conditions : null;

  const draft = buildDraft();
  const key = 'rule' in draft ? JSON.stringify(draft.rule) : '';
  const previewed = preview && preview.key === key ? preview.result : null;

  function buildDraft(): { rule: RuleInput } | { error: string } {
    if (!name.trim()) return { error: t('dê um nome à regra') };
    const prio = Number(priority);
    if (!Number.isInteger(prio) || prio < 1 || prio > 999) return { error: t('prioridade de 1 a 999') };
    let conditions: Condition;
    if (lockedConditions) conditions = lockedConditions;
    else {
      const c = toCondition(mode, rows);
      if ('error' in c) return c;
      conditions = c.condition;
    }
    if (!actions.length) return { error: t('escolha ao menos uma ação') };
    for (const a of actions) {
      const v =
        'categoryId' in a ? a.categoryId : 'personId' in a ? a.personId : 'tagId' in a ? a.tagId : 'x';
      if (!v || ('treatment' in a && !a.treatment)) return { error: t('complete o valor de cada ação') };
    }
    return {
      rule: {
        name: name.trim(),
        priority: prio,
        enabled: rule?.enabled ?? true,
        conditions,
        actions,
        applyMode,
        justification: justification.trim() || null,
      },
    };
  }

  const runPreview = async () => {
    if (!('rule' in draft)) return;
    setPreviewing(true);
    setPreviewError(null);
    try {
      const result = await api<RulePreview>('/api/rules/preview', {
        method: 'POST',
        body: { id: rule?.id, rule: draft.rule },
      });
      setPreview({ key, result });
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewing(false);
    }
  };

  const submit = () => {
    if (!('rule' in draft) || !previewed) return;
    if (rule) save.run('PATCH', `/api/rules/${rule.id}`, { ...draft.rule, version: rule.version });
    else save.run('POST', '/api/rules', draft.rule);
  };

  const setRow = (i: number, r: CondRow) => setRows(rows.map((x, j) => (j === i ? r : x)));
  const setAction = (i: number, a: RuleAction) => setActions(actions.map((x, j) => (j === i ? a : x)));

  return (
    <Sheet title={rule ? t('Editar regra') : t('Nova regra')} onClose={onClose}>
      <Field label={t('Nome')}>
        {(id) => <Input id={id} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
      </Field>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-[13px] font-semibold">{t('Quando')}</legend>
        {lockedConditions ? (
          <p className="rounded-xl bg-chip p-2.5 text-sm">
            {describeCondition(lockedConditions, p)}
            <span className="block pt-1 text-xs text-muted">
              {t('Condição avançada: não editável aqui.')}
            </span>
          </p>
        ) : (
          <>
            {rows.length > 1 && (
              <Segmented
                label={t('Combinar condições')}
                value={mode}
                onChange={setMode}
                options={[
                  ['all', t('Todas valem')],
                  ['any', t('Qualquer uma vale')],
                ]}
              />
            )}
            {rows.map((r, i) => (
              <CondRowEditor
                key={r.key}
                row={r}
                index={i}
                pickers={p}
                onChange={(n) => setRow(i, n)}
                onRemove={rows.length > 1 ? () => setRows(rows.filter((_, j) => j !== i)) : undefined}
              />
            ))}
            <Button onClick={() => setRows([...rows, newRow()])}>
              <Plus size={16} /> {t('Condição')}
            </Button>
          </>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-[13px] font-semibold">{t('Então')}</legend>
        {actions.map((a, i) => (
          <ActionEditor
            key={i}
            action={a}
            index={i}
            pickers={p}
            onChange={(n) => setAction(i, n)}
            onRemove={actions.length > 1 ? () => setActions(actions.filter((_, j) => j !== i)) : undefined}
          />
        ))}
        {actions.length < 10 && (
          <Button onClick={() => setActions([...actions, blankAction('set_treatment')])}>
            <Plus size={16} /> {t('Ação')}
          </Button>
        )}
      </fieldset>

      <Field label={t('Aplicar a')}>
        {() => (
          <Segmented
            label={t('Aplicar a')}
            value={applyMode}
            onChange={setApplyMode}
            options={APPLY_MODES.map(([k, v]) => [k, t(v)] as const)}
          />
        )}
      </Field>
      <Field
        label={t('Prioridade')}
        hint={t('1 a 999; o menor número vence quando duas regras mexem no mesmo campo.')}
      >
        {(id) => (
          <Input
            id={id}
            inputMode="numeric"
            value={priority}
            onChange={(e) => setPriority(e.target.value.replace(/\D/g, ''))}
          />
        )}
      </Field>
      <Field label={t('Justificativa')} hint={t('Por que esta regra existe (opcional).')}>
        {(id) => (
          <Input
            id={id}
            value={justification}
            maxLength={300}
            onChange={(e) => setJustification(e.target.value)}
          />
        )}
      </Field>

      <FormError message={'error' in draft ? draft.error : (previewError ?? save.error)} />

      {previewed && <PreviewResult preview={previewed} />}

      <div className="flex flex-wrap gap-2">
        <Button disabled={!('rule' in draft) || previewing} onClick={() => void runPreview()}>
          {previewing ? t('Calculando…') : t('Pré-visualizar')}
        </Button>
        <Button variant="primary" disabled={!previewed || save.pending} onClick={submit}>
          {t('Salvar regra')}
        </Button>
        {rule && (
          <ConfirmButton
            label={t('Excluir')}
            confirm={t('Excluir regra e desfazer o que ela fez?')}
            disabled={save.pending}
            onConfirm={() => save.run('DELETE', `/api/rules/${rule.id}`, { version: rule.version })}
          />
        )}
      </div>
      {!previewed && 'rule' in draft && (
        <p className="text-xs text-muted">{t('Pré-visualize para ver o que muda antes de salvar.')}</p>
      )}

      {rule && <Applications ruleId={rule.id} />}
    </Sheet>
  );
}

function PreviewResult({ preview }: { preview: RulePreview }) {
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-xl border border-brand p-2.5 text-sm">
      <strong>
        {preview.changed === 0
          ? preview.matched
            ? tn(
                preview.matched,
                'Nada muda agora: {n} lançamento combina, mas já está assim ou foi escolhido por você. Pode salvar: a regra vale para os próximos.',
                'Nada muda agora: {n} lançamentos combinam, mas já estão assim ou foram escolhidos por você. Pode salvar: a regra vale para os próximos.',
              )
            : t('Nenhum lançamento muda agora. Pode salvar: a regra vale para os próximos.')
          : tn(
              preview.changed,
              '{n} lançamento muda · soma {total}',
              '{n} lançamentos mudam · soma {total}',
              {
                total: brl(preview.totalCents),
              },
            )}
      </strong>
      {preview.sample.length > 0 && (
        <ul className="flex flex-col gap-1">
          {preview.sample.map((s) => (
            <li key={s.id} className="text-xs">
              <span className="font-semibold">
                {dayMonth(s.date)} {s.description} · {brl(s.amountCents)}
              </span>
              <span className="block text-muted">{s.changes.join(' · ')}</span>
            </li>
          ))}
        </ul>
      )}
      {preview.changed > preview.sample.length && (
        <span className="text-xs text-muted">
          {t('e mais {n}.', { n: preview.changed - preview.sample.length })}
        </span>
      )}
    </div>
  );
}

function CondRowEditor({
  row,
  index,
  pickers,
  onChange,
  onRemove,
}: {
  row: CondRow;
  index: number;
  pickers: Pickers;
  onChange: (r: CondRow) => void;
  onRemove?: () => void;
}) {
  const n = index + 1;
  const pick = isPick(row.field) ? pickers[row.field] : null;
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-line p-2.5">
      <div className="flex gap-1.5">
        <Select
          aria-label={t('Campo da condição {n}', { n })}
          value={row.field}
          onChange={(e) => onChange(withField(row, e.target.value as RuleField))}
        >
          {EDITOR_FIELDS.map((f) => (
            <option key={f} value={f}>
              {RULE_FIELD_LABELS[f]}
            </option>
          ))}
        </Select>
        <Select
          aria-label={t('Operador da condição {n}', { n })}
          value={row.op}
          onChange={(e) => onChange(withOp(row, e.target.value as RuleOp))}
        >
          {opsFor(row.field).map((o) => (
            <option key={o} value={o}>
              {RULE_OP_LABELS[o]}
            </option>
          ))}
        </Select>
      </div>
      {pick && row.op === 'in' ? (
        <Chips
          label={t('Valores')}
          options={pick}
          value={Array.isArray(row.value) ? row.value : []}
          onChange={(v) => onChange({ ...row, value: v })}
        />
      ) : pick ? (
        <Select
          aria-label={t('Valor da condição {n}', { n })}
          value={String(row.value)}
          onChange={(e) => onChange({ ...row, value: e.target.value })}
        >
          <option value="">{t('Escolha…')}</option>
          {pick.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      ) : (
        <div className="flex items-center gap-1.5">
          <Input
            aria-label={t('Valor da condição {n}', { n })}
            inputMode={row.field === 'amount' ? 'decimal' : undefined}
            placeholder={
              row.field === 'amount'
                ? '0,00'
                : row.op === 'in'
                  ? t('separe por ;')
                  : row.field === 'last4'
                    ? '1234'
                    : ''
            }
            value={String(row.value)}
            onChange={(e) => onChange({ ...row, value: e.target.value })}
          />
          {row.op === 'between' && (
            <>
              <span className="text-sm text-muted">{t('e')}</span>
              <Input
                aria-label={t('Valor máximo da condição {n}', { n })}
                inputMode="decimal"
                placeholder="0,00"
                value={row.value2}
                onChange={(e) => onChange({ ...row, value2: e.target.value })}
              />
            </>
          )}
        </div>
      )}
      <div className="flex items-center justify-between">
        <label className="flex min-h-9 items-center gap-1.5 text-[13px]">
          <input
            type="checkbox"
            className="size-4 accent-brand"
            checked={row.negate}
            onChange={(e) => onChange({ ...row, negate: e.target.checked })}
          />
          {t('Inverter (não)')}
        </label>
        {onRemove && (
          <button
            aria-label={t('Remover condição {n}', { n })}
            onClick={onRemove}
            className="flex min-h-9 w-9 items-center justify-center text-desp"
          >
            <Trash2 size={16} />
          </button>
        )}
      </div>
    </div>
  );
}

const ACTION_TYPES = Object.keys(RULE_ACTION_LABELS) as RuleAction['type'][];

function blankAction(type: RuleAction['type']): RuleAction {
  switch (type) {
    case 'set_treatment':
      return { type, treatment: '' as never };
    case 'set_category':
      return { type, categoryId: '' };
    case 'set_person':
      return { type, personId: '' };
    case 'add_tag':
      return { type, tagId: '' };
    default:
      return { type: 'require_review' };
  }
}

function ActionEditor({
  action,
  index,
  pickers,
  onChange,
  onRemove,
}: {
  action: RuleAction;
  index: number;
  pickers: Pickers;
  onChange: (a: RuleAction) => void;
  onRemove?: () => void;
}) {
  const n = index + 1;
  const slot =
    action.type === 'set_treatment'
      ? {
          opts: pickers.treatment,
          value: action.treatment as string,
          set: (v: string) => ({ ...action, treatment: v }),
        }
      : action.type === 'set_category'
        ? {
            opts: pickers.category,
            value: action.categoryId,
            set: (v: string) => ({ ...action, categoryId: v }),
          }
        : action.type === 'set_person'
          ? { opts: pickers.person, value: action.personId, set: (v: string) => ({ ...action, personId: v }) }
          : action.type === 'add_tag'
            ? { opts: pickers.tag, value: action.tagId, set: (v: string) => ({ ...action, tagId: v }) }
            : null;
  return (
    <div className="flex items-center gap-1.5">
      <div className="flex flex-1 flex-col gap-1.5">
        <Select
          aria-label={t('Ação {n}', { n })}
          value={action.type}
          onChange={(e) => onChange(blankAction(e.target.value as RuleAction['type']))}
        >
          {ACTION_TYPES.map((type) => (
            <option key={type} value={type}>
              {RULE_ACTION_LABELS[type]}
            </option>
          ))}
        </Select>
        {slot && (
          <Select
            aria-label={t('Valor da ação {n}', { n })}
            value={slot.value}
            onChange={(e) => onChange(slot.set(e.target.value) as RuleAction)}
          >
            <option value="">{t('Escolha…')}</option>
            {slot.opts.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        )}
      </div>
      {onRemove && (
        <button
          aria-label={t('Remover ação {n}', { n })}
          onClick={onRemove}
          className="flex min-h-11 w-9 items-center justify-center text-desp"
        >
          <Trash2 size={16} />
        </button>
      )}
    </div>
  );
}

/** Log de aplicações da regra, com reversão de uma aplicação (ela não volta a ser aplicada). */
function Applications({ ruleId }: { ruleId: string }) {
  const q = useRuleApplications(ruleId);
  const revert = useSave([K.rules, K.transactions, K.reviews]);
  const list = q.data ?? [];
  if (q.isLoading) return null;
  return (
    <section className="flex flex-col gap-1.5 pt-2">
      <h3 className="font-display font-bold">{t('Aplicações')}</h3>
      <FormError message={q.error?.message ?? revert.error} />
      {!list.length && <p className="text-sm text-muted">{t('Nenhuma aplicação ainda.')}</p>}
      <ul aria-label={t('Aplicações da regra')} className="flex flex-col gap-1.5">
        {list.slice(0, 100).map((a) => (
          <li key={a.id} className="flex items-center gap-2 border-b border-line pb-1.5 text-xs">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-semibold">
                {dayMonth(a.date)} {a.description} · {brl(a.amountCents)}
              </span>
              <span className="text-muted">
                {RULE_ACTION_LABELS[a.action]} · {dateTime(a.appliedAt)}
                {a.revertedAt &&
                  ` · ${
                    a.revertedBy === 'user'
                      ? t('revertida por você')
                      : a.revertedBy === 'rule_change'
                        ? t('revertida (regra mudou)')
                        : t('revertida')
                  }`}
              </span>
            </span>
            {!a.revertedAt && (
              <Button
                className="min-h-9 px-3 text-[13px]"
                disabled={revert.pending}
                onClick={() => revert.run('POST', `/api/rules/${ruleId}/applications/${a.id}/revert`)}
              >
                {t('Reverter')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {list.length > 100 && (
        <p className="text-xs text-muted">
          {t('Mostrando as 100 mais recentes de {n}.', { n: list.length })}
        </p>
      )}
    </section>
  );
}
