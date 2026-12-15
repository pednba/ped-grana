import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser, FakePage } from './__fixtures__/fake-page.js';
import { extractAccessibleNames, extractElements, ReconRecorder, runReconnaissance } from './recon.js';
import { maskLabel, sanitizePath } from './text.js';

describe('mascaramento', () => {
  it('troca valores em R$, números e e-mails', () => {
    expect(maskLabel('Saldo R$ 1.234,56')).toBe('Saldo R$ #');
    expect(maskLabel('Cartão final 1234')).toBe('Cartão final #');
    expect(maskLabel('Fatura 03/2026')).toBe('Fatura #/#');
    expect(maskLabel('Enviar para fulano@exemplo.com')).toBe('Enviar para @');
    expect(maskLabel('   ')).toBeNull();
    expect(maskLabel('x'.repeat(61))).toBeNull();
  });

  it('caminho sem query string, fragmento nem identificadores', () => {
    expect(sanitizePath('https://x.itau.com.br/cartoes/12345678/fatura?conta=987#topo')).toBe(
      '/cartoes/#/fatura',
    );
    expect(sanitizePath('https://x.itau.com.br/s/abcdefghijklmnopqrstuvwxyz0123')).toBe('/s/:id');
  });

  it('extrai só links e botões da árvore de acessibilidade', () => {
    const snapshot = [
      '- banner:',
      '  - link "Início":',
      '    - /url: /home?token=abc',
      '  - button "Ver fatura de R$ 2.500,00"',
      '  - textbox "Senha": "123456"',
      '  - heading "Olá, Fulano" [level=1]',
      '  - paragraph: Saldo disponível R$ 10.000,00',
      '  - link "Cartão \\"Black\\" final 9876"',
    ].join('\n');
    expect(extractAccessibleNames(snapshot)).toEqual({
      links: ['Cartão "Black" final #', 'Início'],
      buttons: ['Ver fatura de R$ #'],
    });
  });
});

describe('valores na tela', () => {
  it('texto solto só entra com valor em R$, mascarado, com o rótulo de antes', () => {
    const snapshot = [
      '- heading "Investimentos" [level=2]',
      '- paragraph: Fulano Beltrano',
      '- text: Saldo total investido',
      '- generic [ref=e12]: R$ 123.456,78',
      '- paragraph: Rendimento no mês R$ 1.234,00',
      '- cell "CDB DI"',
      '- cell "R$ 9.999,99"',
      '- text: Conta 12345-6',
      '- textbox "Senha": "123456"',
    ].join('\n');
    const out = extractElements(snapshot);
    expect(out.filter((e) => e.startsWith('valor: '))).toEqual([
      'valor: Saldo total investido → R$ #',
      'valor: Rendimento no mês R$ #',
      'valor: CDB DI → R$ #',
    ]);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/123|999|Fulano|Conta/);
  });
});

describe('ReconRecorder', () => {
  it('anota caminho e nomes; ignora o resto e domínios de fora', async () => {
    const recorder = new ReconRecorder(undefined, () => new Date('2026-12-08T10:00:00Z'));
    const page = new FakePage();
    page.navigate({
      url: 'https://internetpf5.itau.com.br/cartoes/5555/fatura?cpf=12345678900#x',
      title: 'Fatura de Fulano',
      elements: [
        { role: 'button', name: 'Baixar PDF' },
        { role: 'link', name: 'Fatura de novembro R$ 3.210,99' },
        { role: 'heading', name: 'Fulano de Tal' },
      ],
    });
    expect(await recorder.capture(page)).toBe(true);
    page.navigate({ url: 'https://analytics.example/collect?id=1', elements: [{ role: 'link', name: 'X' }] });
    expect(await recorder.capture(page)).toBe(false);
    expect(
      recorder.noteDownload('https://internetpf5.itau.com.br/cartoes/5555/fatura', 'Fatura_1234.PDF'),
    ).toBe(true);

    const report = recorder.report();
    expect(report.screens).toEqual([
      {
        host: 'internetpf5.itau.com.br',
        path: '/cartoes/#/fatura',
        links: ['Fatura de novembro R$ #'],
        buttons: ['Baixar PDF'],
        downloads: ['.pdf'],
      },
    ]);
    expect(report.otherHosts).toEqual(['analytics.example']);
    const text = JSON.stringify(report.screens);
    expect(text).not.toMatch(/\d{3,}/);
    expect(text).not.toContain('Fulano');
    expect(text).not.toContain('cpf');
  });

  it('linha do tempo: cada mudança de tela vira um passo, campos pelo rótulo e sem o valor', async () => {
    let clock = Date.parse('2026-12-08T10:00:00Z');
    const recorder = new ReconRecorder(undefined, () => new Date(clock));
    const page = new FakePage();
    const url = 'https://internetpf4.itau.com.br/router-app/router';
    page.navigate({
      url: 'https://www.itau.com.br/',
      aria: ['- textbox "Agência": "1234"', '- textbox "Conta": "567890"', '- button "Acessar"'].join('\n'),
    });
    await recorder.capture(page);
    clock += 4_000;
    page.navigate({
      url,
      aria: [
        '- button "1 ou 5"',
        '- button "2 ou 8"',
        '- textbox "senha de acesso": "135"',
        '- button "acessar"',
      ].join('\n'),
    });
    await recorder.capture(page);
    expect(await recorder.capture(page)).toBe(false);
    clock += 10_000;
    page.navigate({
      url,
      aria: [
        '- heading "Olá, Fulano de Tal" [level=1]',
        '- button "Cartões"',
        '- tab "Personnalité Visa final 1234" [selected]',
        '- button "salvar planilha"',
        '- tab "Fulana B."',
      ].join('\n'),
    });
    await recorder.capture(page);
    recorder.noteDownload(url, 'Fatura-Cartao.xlsx');

    const { timeline, version } = recorder.report();
    expect(version).toBe(2);
    expect(timeline.map((s) => s.t)).toEqual([0, 4, 14, 14]);
    expect(timeline[0]!.fields).toEqual(['textbox: Agência', 'textbox: Conta']);
    expect(timeline[1]!.added).toEqual(['button: # ou #', 'button: acessar', 'textbox: senha de acesso']);
    expect(timeline[2]).toMatchObject({
      headings: ['Olá …'],
      added: ['button: Cartões', 'button: salvar planilha', 'tab: (nome)', 'tab: Personnalité Visa final #'],
      removed: 3,
    });
    expect(timeline[3]!.download).toBe('.xlsx');
    const text = JSON.stringify(timeline);
    expect(text).not.toContain('Fulano');
    expect(text).not.toMatch(/1234|567890|135/);
  });

  it('runReconnaissance grava o arquivo na pasta do usuário e apaga a pasta temporária', async () => {
    const page = new FakePage();
    page.routes.set('https://www.itau.com.br/', {
      url: 'https://www.itau.com.br/',
      elements: [{ role: 'button', name: 'Acessar' }],
    });
    const browser = fakeBrowser(page);
    const run = runReconnaissance({
      launchBrowser: browser.launch,
      outDir: join(dir, 'PED Grana'),
      tempRoot: dir,
      settleMs: 1,
      captureIntervalMs: 60_000,
      now: () => new Date('2026-12-08T10:00:00Z'),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    page.close();
    const file = await run;
    expect(file).toBe(join(dir, 'PED Grana', 'reconhecimento-itau-2026-12-08-10-00-00.json'));
    const report = JSON.parse(await readFile(file, 'utf8'));
    expect(report.screens).toEqual([
      { host: 'www.itau.com.br', path: '/', links: [], buttons: ['Acessar'], downloads: [] },
    ]);
    expect(await readdir(dir)).toEqual(['PED Grana']);
  });
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ped-recon-teste-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
