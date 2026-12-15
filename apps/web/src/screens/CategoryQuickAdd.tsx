import type { CategoryTree } from '@ped/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FormError, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';
import { K } from '@/lib/queries';

/** Mãe da categoria escolhida (ela mesma, se já for mãe); '' quando não há escolha. */
export function parentOf(tree: CategoryTree[], id: string | null | undefined): string {
  if (!id) return '';
  for (const c of tree) {
    if (c.id === id) return c.id;
    if (c.children.some((ch) => ch.id === id)) return c.id;
  }
  return '';
}

/**
 * Atalho "+ Nova categoria" logo abaixo de um campo de categoria: cria a categoria (ou subcategoria) sem sair
 * da tela e devolve o id para o campo já selecioná-la. A mãe sugerida é a da categoria escolhida no campo.
 */
export function CategoryQuickAdd({
  tree,
  current,
  disabled,
  onCreated,
}: {
  tree: CategoryTree[];
  /** Categoria escolhida agora no campo, para sugerir a mãe. */
  current?: string | null;
  disabled?: boolean;
  onCreated: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open)
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setName('');
          setError(null);
          setParentId(parentOf(tree, current));
          setOpen(true);
        }}
        className="flex min-h-9 items-center gap-1 self-start text-[13px] font-semibold text-brand disabled:opacity-50"
      >
        <Plus size={16} /> {t('Nova categoria')}
      </button>
    );

  const submit = async () => {
    const n = name.trim();
    if (!n) return setError(t('Dê um nome à categoria.'));
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ id: string }>('/api/categories', {
        method: 'POST',
        body: { name: n, parentId: parentId || null },
      });
      await qc.invalidateQueries({ queryKey: K.categories });
      setOpen(false);
      onCreated(r.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    // Sem <form> próprio: o atalho também aparece dentro do formulário de novo lançamento.
    <div
      role="group"
      aria-label={t('Nova categoria')}
      className="flex flex-col gap-2 rounded-xl border border-brand p-2.5"
    >
      <Field label={t('Nome da nova categoria')}>
        {(fid) => (
          <Input
            id={fid}
            autoFocus
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void submit();
            }}
          />
        )}
      </Field>
      <Field label={t('Dentro de')}>
        {(fid) => (
          <Select id={fid} value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t('Nenhuma (categoria principal)')}</option>
            {tree.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="flex gap-2">
        <Button type="button" variant="primary" disabled={saving} onClick={() => void submit()}>
          {t('Criar e usar')}
        </Button>
        <Button type="button" disabled={saving} onClick={() => setOpen(false)}>
          {t('Cancelar')}
        </Button>
      </div>
      <FormError message={error} />
    </div>
  );
}
