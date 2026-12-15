import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadIfNewVersion } from './PullToRefresh';

function page(bundle: string) {
  document.head.innerHTML = `<script type="module" src="/assets/${bundle}"></script>`;
}
const served = (bundle: string) =>
  vi.fn(async () => new Response(`<script type="module" crossorigin src="/assets/${bundle}"></script>`));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('reloadIfNewVersion', () => {
  it('mesma versão: não recarrega', async () => {
    page('index-AAA.js');
    vi.stubGlobal('fetch', served('index-AAA.js'));
    expect(await reloadIfNewVersion()).toBe(false);
  });

  it('versão nova no servidor: limpa o cache e recarrega uma vez só', async () => {
    page('index-AAA.js');
    const fetchMock = served('index-BBB.js');
    vi.stubGlobal('fetch', fetchMock);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    expect(await reloadIfNewVersion()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0 as never])).toMatch(/^\/index\.html\?v=\d+$/);
    // Se a página recarregada continuar velha, não entra em ciclo.
    expect(await reloadIfNewVersion()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('sem rede: segue como está', async () => {
    page('index-AAA.js');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    expect(await reloadIfNewVersion()).toBe(false);
  });
});
