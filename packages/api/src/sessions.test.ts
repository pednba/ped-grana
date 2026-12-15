import { describe, expect, it } from 'vitest';
import { Sessions, Throttle } from './sessions';

describe('sessões', () => {
  it('expiram por inatividade e renovam ao usar', () => {
    let t = 0;
    const s = new Sessions(1000, () => t);
    const tok = s.create();
    t = 900;
    expect(s.touch(tok)).toBe(true);
    t = 1800;
    expect(s.touch(tok)).toBe(true);
    t = 2900;
    expect(s.touch(tok)).toBe(false);
    expect(s.touch('outro')).toBe(false);
  });

  it('aumenta a espera depois de 5 erros', () => {
    let t = 0;
    const th = new Throttle(() => t);
    for (let i = 0; i < 5; i++) th.fail('ip');
    expect(th.retryAfterSeconds('ip')).toBe(0);
    th.fail('ip');
    expect(th.retryAfterSeconds('ip')).toBe(2);
    th.fail('ip');
    expect(th.retryAfterSeconds('ip')).toBe(4);
    t = 4000;
    expect(th.retryAfterSeconds('ip')).toBe(0);
    th.success('ip');
    th.fail('ip');
    expect(th.retryAfterSeconds('ip')).toBe(0);
  });
});
