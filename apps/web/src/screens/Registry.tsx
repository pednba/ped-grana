import { LABELS, PERSON_ROLES, type CategoryTree, type Person, type Tag } from '@ped/shared';
import { ChevronDown, ChevronUp, Pencil, Plus } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError, Segmented } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { cn } from '@/lib/cn';
import { t, tn } from '@/lib/i18n';
import { K, useCategories, usePeople, useTags } from '@/lib/queries';
import { useSave } from '@/lib/save';

function SectionHead({ title, onAdd, addLabel }: { title: string; onAdd: () => void; addLabel: string }) {
  return (
    <div className="flex items-center justify-between px-3.5 pt-2">
      <span className="font-display font-bold">{title}</span>
      <Button variant="ghost" className="px-2" onClick={onAdd}>
        <Plus size={16} /> {addLabel}
      </Button>
    </div>
  );
}

/* ---------- Pessoas ---------- */

function PersonForm({ person, onClose }: { person?: Person; onClose: () => void }) {
  const [name, setName] = useState(person?.name ?? '');
  const [role, setRole] = useState<Person['role']>(person?.role ?? 'holder');
  const save = useSave([K.people], onClose);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (person) save.run('PATCH', `/api/people/${person.id}`, { name, role, version: person.version });
    else save.run('POST', '/api/people', { name, role });
  };
  return (
    <Sheet title={person ? t('Editar pessoa') : t('Nova pessoa')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('Nome')}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required />}
        </Field>
        <Segmented
          label={t('Papel')}
          value={role}
          onChange={setRole}
          options={PERSON_ROLES.map((r) => [r, LABELS.role[r]] as const)}
        />
        <p className="text-xs text-muted">
          {t('Gastos de dependentes aparecem separados dos seus. Terceiros servem para valores a receber.')}
        </p>
        <FormError message={save.error} />
        <Button variant="primary" disabled={save.pending}>
          {t('Salvar')}
        </Button>
        {person && (
          <Button
            type="button"
            disabled={save.pending}
            onClick={() =>
              save.run('PATCH', `/api/people/${person.id}`, {
                active: !person.active,
                version: person.version,
              })
            }
          >
            {person.active ? t('Desativar') : t('Reativar')}
          </Button>
        )}
      </form>
    </Sheet>
  );
}

export function PeopleSection() {
  const people = usePeople();
  const [editing, setEditing] = useState<{ person?: Person } | null>(null);
  return (
    <Card className="gap-0 p-0">
      <SectionHead title={t('Pessoas')} addLabel={t('Pessoa')} onAdd={() => setEditing({})} />
      {people.data?.length === 0 && (
        <p className="px-3.5 pb-3.5 text-sm text-muted">
          {t('Cadastre você (titular) e quem usa cartão adicional.')}
        </p>
      )}
      {people.data?.map((p) => (
        <button
          key={p.id}
          onClick={() => setEditing({ person: p })}
          className="flex min-h-11 w-full items-center justify-between border-t border-line px-3.5 text-left"
        >
          <span className={cn(!p.active && 'text-muted line-through')}>{p.name}</span>
          <span
            className={cn(
              'text-xs',
              p.role === 'dependent' ? 'text-dep' : p.role === 'holder' ? 'text-pers' : 'text-exc',
            )}
          >
            {LABELS.role[p.role]}
          </span>
        </button>
      ))}
      {editing && <PersonForm person={editing.person} onClose={() => setEditing(null)} />}
    </Card>
  );
}

/* ---------- Categorias ---------- */

function NameForm({
  title,
  initial = '',
  onSubmit,
  onClose,
  save,
  extra,
  parents,
  initialParent,
}: {
  title: string;
  initial?: string;
  onSubmit: (name: string, parentId?: string) => void;
  onClose: () => void;
  save: ReturnType<typeof useSave>;
  extra?: ReactNode;
  /** Subcategoria: escolhe a categoria em que fica (mover leva os lançamentos e as regras junto). */
  parents?: CategoryTree[];
  initialParent?: string;
}) {
  const [name, setName] = useState(initial);
  const [parent, setParent] = useState(initialParent);
  return (
    <Sheet title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(name, parent);
        }}
        className="flex flex-col gap-3"
      >
        <Field label={t('Nome')}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required />}
        </Field>
        {parents && (
          <Field label={t('Fica em')}>
            {(id) => (
              <select
                id={id}
                className="min-h-11 rounded-xl border border-line bg-panel px-3 text-sm"
                value={parent}
                onChange={(e) => setParent(e.target.value)}
              >
                {parents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {parents && parent !== initialParent && (
          <p className="text-xs text-muted">
            {t('Os lançamentos, regras e orçamentos desta subcategoria vão junto.')}
          </p>
        )}
        <FormError message={save.error} />
        <Button variant="primary" disabled={save.pending}>
          {t('Salvar')}
        </Button>
        {extra}
      </form>
    </Sheet>
  );
}

type CatEdit =
  | { mode: 'new'; parent?: CategoryTree }
  | {
      mode: 'edit';
      id: string;
      name: string;
      version: number;
      isParent: boolean;
      childCount: number;
      parentId?: string;
    };

export function CategoriesSection() {
  const cats = useCategories();
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<CatEdit | null>(null);
  const close = () => setEditing(null);
  const save = useSave([K.categories], close);

  return (
    <Card className="gap-0 p-0">
      <SectionHead
        title={t('Categorias')}
        addLabel={t('Categoria')}
        onAdd={() => setEditing({ mode: 'new' })}
      />
      {cats.isLoading && <p className="px-3.5 pb-3.5 text-sm text-muted">{t('Carregando…')}</p>}
      {cats.data?.map((c) => (
        <div key={c.id} className="border-t border-line">
          <button
            className="flex min-h-11 w-full items-center justify-between px-3.5 text-left"
            aria-expanded={open === c.id}
            onClick={() => setOpen(open === c.id ? null : c.id)}
          >
            <span>{c.name}</span>
            <span className="flex items-center gap-2 text-xs text-muted">
              {tn(c.children.length, '{n} subcategoria', '{n} subcategorias')}{' '}
              {open === c.id ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </span>
          </button>
          {open === c.id && (
            <div className="flex flex-col gap-2 px-3.5 pb-3">
              <ul className="flex flex-wrap gap-1.5">
                {c.children.map((s) => (
                  <li key={s.id}>
                    <button
                      onClick={() =>
                        setEditing({
                          mode: 'edit',
                          id: s.id,
                          name: s.name,
                          version: s.version,
                          isParent: false,
                          childCount: 0,
                          parentId: c.id,
                        })
                      }
                      className="min-h-9 rounded-full bg-chip px-3 text-[13px]"
                    >
                      {s.name}
                    </button>
                  </li>
                ))}
                <li>
                  <button
                    onClick={() => setEditing({ mode: 'new', parent: c })}
                    className="flex min-h-9 items-center gap-1 rounded-full border border-dashed border-line px-3 text-[13px] text-brand"
                  >
                    <Plus size={14} /> {t('subcategoria')}
                  </button>
                </li>
              </ul>
              <Button
                variant="ghost"
                className="self-start px-0"
                onClick={() =>
                  setEditing({
                    mode: 'edit',
                    id: c.id,
                    name: c.name,
                    version: c.version,
                    isParent: true,
                    childCount: c.children.length,
                  })
                }
              >
                <Pencil size={14} /> {t('Renomear ou excluir “{name}”', { name: c.name })}
              </Button>
            </div>
          )}
        </div>
      ))}
      {editing?.mode === 'new' && (
        <NameForm
          title={
            editing.parent
              ? t('Nova subcategoria de {name}', { name: editing.parent.name })
              : t('Nova categoria')
          }
          save={save}
          onClose={close}
          onSubmit={(name) =>
            save.run('POST', '/api/categories', { name, parentId: editing.parent?.id ?? null })
          }
        />
      )}
      {editing?.mode === 'edit' && (
        <NameForm
          title={editing.isParent ? t('Categoria') : t('Subcategoria')}
          initial={editing.name}
          save={save}
          onClose={close}
          parents={editing.isParent ? undefined : cats.data}
          initialParent={editing.parentId}
          onSubmit={(name, parentId) =>
            save.run('PATCH', `/api/categories/${editing.id}`, {
              name,
              version: editing.version,
              ...(parentId && parentId !== editing.parentId ? { parentId } : {}),
            })
          }
          extra={
            <ConfirmButton
              label={t('Excluir')}
              confirm={
                editing.childCount > 0
                  ? tn(
                      editing.childCount,
                      'Excluir com a {n} subcategoria?',
                      'Excluir com as {n} subcategorias?',
                    )
                  : t('Toque de novo para excluir')
              }
              disabled={save.pending}
              onConfirm={() => save.run('DELETE', `/api/categories/${editing.id}`)}
            />
          }
        />
      )}
    </Card>
  );
}

/* ---------- Tags ---------- */

export function TagsSection() {
  const tags = useTags();
  const [editing, setEditing] = useState<{ tag?: Tag } | null>(null);
  const close = () => setEditing(null);
  const save = useSave([K.tags], close);
  return (
    <Card className="gap-0 p-0">
      <SectionHead title={t('Tags')} addLabel={t('Tag')} onAdd={() => setEditing({})} />
      <div className="px-3.5 pb-3.5">
        {tags.data?.length === 0 && (
          <p className="text-sm text-muted">
            {t('Tags agrupam gastos de categorias diferentes, como uma viagem ou uma reforma.')}
          </p>
        )}
        <ul className="flex flex-wrap gap-1.5">
          {tags.data?.map((tag) => (
            <li key={tag.id}>
              <button
                onClick={() => setEditing({ tag })}
                className="min-h-9 rounded-full bg-brand-bg px-3 text-[13px] text-brand"
              >
                #{tag.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {editing && (
        <NameForm
          title={editing.tag ? t('Editar tag') : t('Nova tag')}
          initial={editing.tag?.name}
          save={save}
          onClose={close}
          onSubmit={(name) =>
            editing.tag
              ? save.run('PATCH', `/api/tags/${editing.tag.id}`, { name, version: editing.tag.version })
              : save.run('POST', '/api/tags', { name })
          }
          extra={
            editing.tag && (
              <ConfirmButton
                label={t('Excluir tag')}
                confirm={t('Toque de novo para excluir')}
                disabled={save.pending}
                onConfirm={() => save.run('DELETE', `/api/tags/${editing.tag!.id}`)}
              />
            )
          }
        />
      )}
    </Card>
  );
}
