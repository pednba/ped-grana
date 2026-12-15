import { describe, expect, it } from 'vitest';
import { cutsAtToday, emptyFilters, filtersQuery } from './tx-common';

describe('lista até hoje', () => {
  const today = '2026-12-12';
  it('no mês atual para em hoje, salvo pedido de mostrar os futuros', () => {
    const f = emptyFilters('2026-12');
    expect(new URLSearchParams(filtersQuery(f, today)).get('to')).toBe(today);
    expect(new URLSearchParams(filtersQuery({ ...f, future: true }, today)).get('to')).toBe('2026-12-31');
  });
  it('em todo o período também para em hoje', () => {
    expect(new URLSearchParams(filtersQuery(emptyFilters(null), today)).get('to')).toBe(today);
  });
  it('mês passado ou futuro escolhido mostra o mês inteiro', () => {
    expect(cutsAtToday(emptyFilters('2026-11'), today)).toBe(false);
    expect(cutsAtToday(emptyFilters('2027-01'), today)).toBe(false);
    expect(new URLSearchParams(filtersQuery(emptyFilters('2027-01'), today)).get('to')).toBe('2027-01-31');
  });
});
