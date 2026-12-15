import type { DashboardPerson, DashboardView } from '@ped/shared';
import { addMonths, currentMonth } from './months';

/**
 * Filtros do Início (documento interno 2.9). O período termina em `month` e tem `span` meses.
 * Contas e cartões vazios = todos. Categorias: `{ categoria: subcategorias[] }`, lista vazia = todas as
 * subcategorias; `none` = sem categoria.
 */
export interface HomeFilters {
  month: string;
  span: number;
  accountIds: string[];
  cardIds: string[];
  categories: Record<string, string[]>;
  person: DashboardPerson;
  view: DashboardView;
}

export const initialHomeFilters = (month = currentMonth()): HomeFilters => ({
  month,
  span: 1,
  accountIds: [],
  cardIds: [],
  categories: {},
  person: 'holder',
  view: 'competence',
});

export const periodFrom = (f: HomeFilters) => addMonths(f.month, -(f.span - 1));

/** Categorias e subcategorias que vão para a API (a API inclui as subcategorias de uma categoria). */
export function categoryIds(f: HomeFilters): string[] {
  return Object.entries(f.categories).flatMap(([cat, subs]) => (subs.length ? subs : [cat]));
}

export function dashboardQs(f: HomeFilters): string {
  const p = new URLSearchParams({ from: periodFrom(f), to: f.month });
  if (f.accountIds.length) p.set('accountIds', f.accountIds.join(','));
  if (f.cardIds.length) p.set('cardIds', f.cardIds.join(','));
  const cats = categoryIds(f);
  if (cats.length) p.set('categoryIds', cats.join(','));
  if (f.person !== 'holder') p.set('person', f.person);
  if (f.view !== 'competence') p.set('view', f.view);
  return p.toString();
}

/** Filtros da folha que não aparecem nos botões da barra (período, pessoa, visão). */
export const extraHomeFilterCount = (f: HomeFilters) =>
  (f.span !== 1 ? 1 : 0) + (f.person !== 'holder' ? 1 : 0) + (f.view !== 'competence' ? 1 : 0);
