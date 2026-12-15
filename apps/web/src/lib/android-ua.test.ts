import { androidAppVersion, androidFromStore } from '@ped/shared';
import { describe, expect, it } from 'vitest';

describe('identificação do app Android pelo user agent', () => {
  const base = 'Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile';
  it('versão e origem (APK do servidor × Google Play)', () => {
    expect(androidAppVersion(`${base} PedGranaAndroid/0.2.67`)).toBe('0.2.67');
    expect(androidFromStore(`${base} PedGranaAndroid/0.2.67`)).toBe(false);
    expect(androidFromStore(`${base} PedGranaAndroid/0.2.67 PedGranaStore/play`)).toBe(true);
    expect(androidAppVersion(base)).toBeNull();
  });
});
