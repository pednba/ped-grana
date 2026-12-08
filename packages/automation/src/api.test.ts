import { describe, expect, it } from 'vitest';
import { ApiError, createHttpApi } from './api.js';
import { edgeCandidates, findEdge } from './browser.js';

describe('createHttpApi', () => {
  it('envia o token, o cabeçalho anti-CSRF e o nome do arquivo codificado', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = createHttpApi({
      baseUrl: 'https://grana.exemplo:8443',
      token: 'tok',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ outcome: 'inbox', batchId: null }), { status: 200 });
      },
    });
    await api.uploadFile('Fatura março.xls', new Uint8Array([1, 2]));
    const [call] = calls;
    expect(call?.url).toBe('https://grana.exemplo:8443/api/device/imports');
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer tok');
    expect(headers['x-ped-request']).toBe('1');
    expect(headers['x-file-name']).toBe('Fatura%20mar%C3%A7o.xls');
    expect(headers['content-type']).toBe('application/octet-stream');
  });

  it('erro HTTP vira ApiError só com o status', async () => {
    const api = createHttpApi({
      baseUrl: 'https://grana.exemplo',
      token: 'tok',
      fetch: async () => new Response('detalhe interno', { status: 401 }),
    });
    await expect(api.getPlan()).rejects.toBeInstanceOf(ApiError);
    await expect(api.getPlan()).rejects.not.toThrow(/detalhe/);
  });

  it('recusa servidor sem https', () => {
    expect(() => createHttpApi({ baseUrl: 'http://grana.exemplo', token: 't' })).toThrow();
  });
});

describe('findEdge', () => {
  it('procura nos lugares de instalação do Windows', () => {
    const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files' };
    expect(edgeCandidates('win32', env)[0]).toBe(
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    );
    expect(findEdge('win32', env, (p) => p.startsWith('C:\\Program Files\\'))).toBe(
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    );
    expect(findEdge('win32', env, () => false)).toBeNull();
  });
});
