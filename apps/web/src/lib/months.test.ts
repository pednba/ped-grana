import { describe, expect, it } from 'vitest';
import { addMonths, monthShort } from './months';

describe('meses', () => {
  it('formata e navega entre anos', () => {
    expect(monthShort('2026-11')).toBe('Nov/26');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
  });
});
