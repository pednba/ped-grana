import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DateInput, toIso, toText } from './date-input';

afterEach(cleanup);

describe('DateInput (dd/mm/aaaa)', () => {
  it('converte entre texto brasileiro e ISO, recusando datas impossíveis', () => {
    expect(toText('2026-12-05')).toBe('05/12/2026');
    expect(toIso('05/12/2026')).toBe('2026-12-05');
    expect(toIso('31/02/2026')).toBe('');
    expect(toIso('12/2026', true)).toBe('2026-12');
    expect(toIso('13/2026', true)).toBe('');
  });

  it('mostra dia antes do mês, aplica a máscara e só avisa datas completas e no limite', () => {
    const onChange = vi.fn();
    function H() {
      const [v, setV] = useState('2026-03-04');
      return (
        <DateInput
          aria-label="Data"
          value={v}
          max="2026-12-05"
          onChange={(x) => {
            onChange(x);
            setV(x);
          }}
        />
      );
    }
    render(<H />);
    const input = screen.getByLabelText('Data') as HTMLInputElement;
    expect(input.value).toBe('04/03/2026');
    fireEvent.change(input, { target: { value: '0512' } });
    expect(input.value).toBe('05/12');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '05122026' } });
    expect(input.value).toBe('05/12/2026');
    expect(onChange).toHaveBeenLastCalledWith('2026-12-05');
    fireEvent.change(input, { target: { value: '06/12/2026' } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
