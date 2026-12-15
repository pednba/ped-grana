import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LockScreen } from './LockScreen';

afterEach(() => {
  cleanup();
  delete (window as unknown as { PedAndroid?: unknown }).PedAndroid;
});

describe('tela de senha', () => {
  it('pede confirmação na criação e só habilita com o mínimo de caracteres', () => {
    render(<LockScreen initialized={false} onUnlocked={vi.fn()} />);
    const btn = screen.getByRole('button', { name: /criar senha/i });
    expect(btn).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'senha-forte-1' } });
    expect(btn).toHaveProperty('disabled', false);
    fireEvent.change(screen.getByLabelText(/repita/i), { target: { value: 'outra' } });
    fireEvent.click(btn);
    expect(screen.getByRole('alert').textContent).toMatch(/não conferem/);
  });

  it('no desbloqueio mostra só o campo de senha', () => {
    render(<LockScreen initialized onUnlocked={vi.fn()} />);
    expect(screen.queryByLabelText(/repita/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeTruthy();
  });

  it('no app Android com biometria ativa: "Entrar com a digital" e entra quando o app confirma', async () => {
    const biometricUnlock = vi.fn(() =>
      window.dispatchEvent(
        new CustomEvent('ped-biometric', { detail: { action: 'unlock', ok: true, reason: null } }),
      ),
    );
    (window as unknown as { PedAndroid: unknown }).PedAndroid = {
      biometricEnabled: () => true,
      biometricUnlock,
    };
    const onUnlocked = vi.fn();
    render(<LockScreen initialized onUnlocked={onUnlocked} />);
    fireEvent.click(screen.getByRole('button', { name: 'Entrar com a digital' }));
    expect(biometricUnlock).toHaveBeenCalledOnce();
    expect(onUnlocked).toHaveBeenCalledOnce();
  });

  it('sem biometria ativa, não mostra o botão da digital', () => {
    render(<LockScreen initialized onUnlocked={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Entrar com a digital' })).toBeNull();
  });
});
