import { act, render } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { handleBack, useBackLayer } from './back';

function Layer({ name, log, children }: { name: string; log: string[]; children?: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  useBackLayer(open, () => {
    log.push(name);
    setOpen(false);
  });
  return open ? <>{children}</> : null;
}

describe('voltar do Android', () => {
  it('fecha a camada mais recente primeiro e, sem nenhuma, deixa o app sair', () => {
    const log: string[] = [];
    render(
      <Layer name="aba" log={log}>
        <Layer name="folha" log={log} />
      </Layer>,
    );
    expect(window.pedBack).toBe(handleBack);
    act(() => void expect(handleBack()).toBe(true));
    act(() => void expect(handleBack()).toBe(true));
    expect(log).toEqual(['folha', 'aba']);
    expect(handleBack()).toBe(false);
  });
});
