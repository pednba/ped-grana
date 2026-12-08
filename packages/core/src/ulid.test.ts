import { describe, expect, it } from 'vitest';
import { ulid } from './ulid';

describe('ulid', () => {
  it('tem 26 caracteres e ordena por tempo', () => {
    const a = ulid(1_700_000_000_000);
    const b = ulid(1_700_000_000_001);
    expect(a).toHaveLength(26);
    expect(a < b).toBe(true);
  });
});
