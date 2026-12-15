import { compareAccounts } from '@ped/shared';
import { describe, expect, it } from 'vitest';

describe('ordem das contas', () => {
  it('contas correntes primeiro; depois do maior saldo para o menor, sem saldo no fim', () => {
    const list = [
      { name: 'Turbo', institution: 'Nubank', kind: 'investment', balanceCents: 384_000 },
      { name: 'NuConta', institution: 'Nubank', kind: 'checking', balanceCents: 0 },
      { name: 'Sem saldo', institution: 'Inter', kind: 'savings', balanceCents: null },
      { name: 'Fundos', institution: 'Itaú', kind: 'investment', balanceCents: 9_024_353 },
      { name: 'Conta corrente Itaú', institution: 'Itaú', kind: 'checking', balanceCents: 144_104 },
      { name: 'Previdência', institution: 'Itaú', kind: 'investment', balanceCents: 3_546_930 },
    ];
    expect([...list].sort(compareAccounts).map((a) => a.name)).toEqual([
      'Conta corrente Itaú',
      'NuConta',
      'Fundos',
      'Previdência',
      'Turbo',
      'Sem saldo',
    ]);
  });
});
