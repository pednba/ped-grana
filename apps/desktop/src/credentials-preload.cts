/**
 * Preload da janela "Acesso ao Itaú" (local, sandbox, sem script na página). Liga o formulário aos canais
 * `ped:cred:*`; o processo principal só responde a esta janela. A senha nunca volta para a tela.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
import electron = require('electron');

interface Status {
  saved: boolean;
  hint: string | null;
  savedAt: string | null;
}

const invoke = (channel: string, ...args: unknown[]) => electron.ipcRenderer.invoke(channel, ...args);

window.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('form') as HTMLFormElement;
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  const message = document.getElementById('message') as HTMLElement;
  const current = document.getElementById('current') as HTMLElement;
  const forget = document.getElementById('forget') as HTMLButtonElement;

  const show = (status: Status) => {
    if (status.saved) {
      const when = status.savedAt ? new Date(status.savedAt).toLocaleDateString('pt-BR') : '';
      current.textContent = `Guardado: ${status.hint ?? ''}${when ? ` (desde ${when})` : ''}.`;
      forget.hidden = false;
    } else {
      current.textContent = 'Nenhum acesso guardado. O robô espera você entrar no Itaú.';
      forget.hidden = true;
    }
  };

  void invoke('ped:cred:status').then((status) => show(status as Status));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = {
      agency: field('agency').value,
      account: field('account').value,
      password: field('password').value,
    };
    field('password').value = '';
    message.textContent = '';
    invoke('ped:cred:save', data).then(
      (status) => {
        show(status as Status);
        field('agency').value = '';
        field('account').value = '';
        message.textContent = 'Guardado com segurança neste computador.';
      },
      (error: unknown) => {
        const text = error instanceof Error ? error.message.replace(/^.*Error: /, '') : '';
        message.textContent = text || 'Não foi possível guardar.';
      },
    );
  });

  forget.addEventListener('click', () => {
    void invoke('ped:cred:clear').then((status) => {
      show(status as Status);
      message.textContent = 'Acesso apagado deste computador.';
    });
  });
});
