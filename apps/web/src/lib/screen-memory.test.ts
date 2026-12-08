import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearScreen, loadScreen, saveScreen } from './screen-memory';

afterEach(() => {
  clearScreen();
  vi.useRealTimers();
});

describe('screen-memory', () => {
  it('guarda e devolve a tela; some ao limpar', () => {
    saveScreen('tab', 'tx');
    saveScreen('tx', { search: 'padaria' });
    expect(loadScreen('tab')).toBe('tx');
    expect(loadScreen('tx')).toEqual({ search: 'padaria' });
    clearScreen();
    expect(loadScreen('tab')).toBeUndefined();
  });

  it('vence em 12 horas', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T08:00:00Z'));
    saveScreen('tab', 'bills');
    vi.setSystemTime(new Date('2026-12-08T19:59:00Z'));
    expect(loadScreen('tab')).toBe('bills');
    vi.setSystemTime(new Date('2026-12-08T20:01:00Z'));
    expect(loadScreen('tab')).toBeUndefined();
  });

  it('ignora conteúdo estragado', () => {
    localStorage.setItem('ped:screen', '{quebrado');
    expect(loadScreen('tab')).toBeUndefined();
  });
});
