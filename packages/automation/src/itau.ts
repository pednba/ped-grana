import { RobotStop } from './guard.js';
import type {
  InvestmentPositionUpload,
  PlannedAccount,
  PlannedInvestment,
  PlannedStatement,
} from './contract.js';
import { incompleteGroups, parsePositions, positionGroups, totalInvested } from './itau-positions.js';
import type { DownloadedFile, RobotSession } from './session.js';

/** Página inicial pública do Itaú, onde fica o acesso à conta. */
export const ITAU_LOGIN_URL = 'https://www.itau.com.br/';

/** Uma fatura encontrada na tela do cartão, pronta para baixar. */
export interface StatementHandle {
  cardId: string;
  referenceMonth: string;
  /** Quantos meses antes da fatura que o banco abre primeiro (0 = a que aparece, 1 = "mês anterior"). */
  monthsBack?: number;
  /** Formato que o banco oferece para essa fatura (descoberto no reconhecimento). */
  format: 'ofx' | 'csv' | 'xlsx' | 'pdf';
}

/**
 * Page objects de um banco: só leitura, sempre por texto e papel acessível, com checagem de
 * pré-condição em cada passo (falta de elemento ⇒ `layout_changed`).
 */
export interface BankPages {
  /** Faturas disponíveis do cartão para o mês pedido (vazia se o banco ainda não tiver). */
  listStatements(card: PlannedStatement): Promise<StatementHandle[]>;
  downloadStatement(statement: StatementHandle): Promise<DownloadedFile>;
  /** Extrato OFX da conta corrente (null se o mesmo login já baixou o extrato nesta execução). */
  downloadAccountStatement(account: PlannedAccount): Promise<DownloadedFile | null>;
  /** Posição dos investimentos (null se este login já leu nesta execução). Nunca vai para log. */
  readInvestments(accounts: PlannedInvestment[]): Promise<InvestmentPositionUpload | null>;
}

export type BankPagesFactory = (session: RobotSession) => BankPages;

/**
 * Itaú enquanto a sessão de reconhecimento (3.3) não acontece: nenhum seletor ou caminho de tela foi
 * escrito às cegas, então cada passo termina com `not_mapped` (a execução fica "precisa de você").
 */
export class ItauNotMapped implements BankPages {
  async listStatements(): Promise<StatementHandle[]> {
    throw new RobotStop('not_mapped');
  }

  async downloadStatement(): Promise<DownloadedFile> {
    throw new RobotStop('not_mapped');
  }

  async downloadAccountStatement(): Promise<DownloadedFile | null> {
    throw new RobotStop('not_mapped');
  }

  async readInvestments(): Promise<InvestmentPositionUpload | null> {
    throw new RobotStop('not_mapped');
  }
}

export const itauNotMapped: BankPagesFactory = () => new ItauNotMapped();

/** Detalhe da parada quando o cartão não está no seletor: o robô pula esse cartão e segue com os outros. */
export const CARD_NOT_FOUND = 'cartao_nao_achado';

/** Pausa depois de cada ação na tela de fatura (a SPA troca o conteúdo sem navegar). */
const SETTLE_MS = 2_500;

/** Cartão no seletor "Selecionar cartão": pelos 4 últimos dígitos, como palavra inteira. */
export function cardOption(last4: string): RegExp {
  return new RegExp(`(^|\\D)${last4}(\\D|$)`);
}

/** Palavras do nome que não distinguem um cartão de outro do mesmo banco. */
const GENERIC_CARD_WORDS = new Set([
  'itau',
  'personnalite',
  'cartao',
  'credito',
  'card',
  'final',
  'uniclass',
]);

/**
 * Plano B do seletor, quando os 4 dígitos do app não batem (o app pode ter o final de um cartão virtual ou
 * adicional, que aparece nas compras, e o seletor mostra o do titular): todas as palavras que distinguem o
 * nome ("Mult", "Black", "Mastercard"), sem caixa nem acento. Null se o nome não tiver nenhuma.
 */
export function cardNameOption(name: string): RegExp | null {
  const words = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !GENERIC_CARD_WORDS.has(w));
  if (!words.length) return null;
  return new RegExp(words.map((w) => `(?=.*\\b${w}\\b)`).join(''), 'i');
}

/**
 * Itaú mapeado pela sessão de reconhecimento de 13/12/2026. A tela "consulta de fatura" não mostra o
 * mês num título legível com segurança, então o robô baixa a fatura que o banco abre primeiro e a do
 * "mês anterior" de cada cartão pedido; o servidor reconhece o mês pelo arquivo e ignora repetidas.
 *
 * Caminho: home → "Cartões" → "ver faturas" → "Selecionar cartão" (pelos 4 últimos dígitos) → aba
 * "Tudo" (titular e adicionais) → "salvar planilha" (.xlsx) → "mês anterior" → "salvar planilha".
 */
/** Opção do período do extrato ("últimos 90 dias"). */
const LAST_DAYS = /^\s*últimos\s+\d+\s+dias\s*$/i;
const daysOf = (text: string) => Number(/\d+/.exec(text)?.[0] ?? 0);

export class ItauPages implements BankPages {
  private readonly done = new Set<string>();
  private accountDone = false;
  private investmentsDone = false;
  /** Meses para trás em que a tela de fatura está agora. */
  private monthsBack = 0;

  constructor(private readonly session: RobotSession) {}

  async listStatements(card: PlannedStatement): Promise<StatementHandle[]> {
    if (this.done.has(card.cardId)) return [];
    if (!card.last4) throw new RobotStop('not_mapped');
    this.done.add(card.cardId);
    await this.openStatementScreen();
    await this.backTo(0);
    await this.chooseCard(card);
    await this.session.pause(SETTLE_MS);
    await this.session.expect({ role: 'button', name: 'salvar planilha', exact: true });
    return [0, 1].map((monthsBack) => ({
      cardId: card.cardId,
      referenceMonth: card.referenceMonth,
      monthsBack,
      format: 'xlsx' as const,
    }));
  }

  /**
   * Escolhe o cartão no seletor: pelo final principal; se nenhuma opção casar, pelos finais dos outros plásticos
   * e por fim pelo nome. Se nada casar, o robô pula este cartão e segue com os outros.
   */
  private async chooseCard(card: PlannedStatement): Promise<void> {
    const tries = [
      ...[card.last4!, ...(card.otherLast4 ?? [])].map(cardOption),
      ...[cardNameOption(card.cardName)].filter((r): r is RegExp => r !== null),
    ];
    for (const option of tries) {
      try {
        await this.session.choose('Selecionar cartão', option);
        return;
      } catch (error) {
        // Só "nenhuma opção casou" passa para a próxima tentativa; o resto (mais de uma, segurança) para.
        if (!(error instanceof RobotStop) || !error.detail?.startsWith('opcao_0_')) throw error;
      }
    }
    throw new RobotStop('layout_changed', CARD_NOT_FOUND);
  }

  async downloadStatement(statement: StatementHandle): Promise<DownloadedFile> {
    await this.backTo(statement.monthsBack ?? 0);
    if (await this.session.has({ role: 'tab', name: 'Tudo', exact: true })) {
      await this.session.click({ role: 'tab', name: 'Tudo', exact: true });
      await this.session.pause(SETTLE_MS);
    }
    return this.session.download({ role: 'button', name: 'salvar planilha', exact: true });
  }

  /**
   * Extrato da conta: página inicial → "Saldo e Extrato da Conta" → "ver extrato" → o maior período
   * "últimos N dias" → "salvar como" → "salvar em OFX". Um login do Itaú é uma conta corrente só: baixa uma
   * vez por execução (o OFX diz de que conta é, e o servidor deduplica por FITID).
   */
  async downloadAccountStatement(): Promise<DownloadedFile | null> {
    if (this.accountDone) return null;
    this.accountDone = true;
    await this.openAccountStatement();
    await this.session.click({ role: 'button', name: /^selecione o período/i });
    await this.session.pause(SETTLE_MS);
    const periods = (await this.session.readTexts({ role: 'option', name: LAST_DAYS }))
      .map((text) => text.trim())
      .filter((text) => LAST_DAYS.test(text));
    const longest = periods.sort((a, b) => daysOf(b) - daysOf(a))[0];
    if (!longest) throw new RobotStop('layout_changed', `periodo 0 de ${periods.length}`);
    await this.session.click({ role: 'option', name: longest, exact: true });
    await this.session.pause(SETTLE_MS);
    await this.session.click({ role: 'button', name: 'salvar como', exact: true });
    await this.session.pause(SETTLE_MS);
    return this.session.download({ role: 'button', name: 'salvar em OFX', exact: true });
  }

  /**
   * Posição dos investimentos: página inicial → "Investimentos" → "ver investimentos" → "Posição consolidada"
   * (sessão de reconhecimento de 13/12/2026). Abre cada tipo com valor para ver as aplicações e só devolve a
   * posição se as somas conferirem com os totais da tela; senão para com `layout_changed`. Uma vez por execução
   * (a posição é do login, não de uma conta do app). Os valores nunca vão para log.
   */
  async readInvestments(): Promise<InvestmentPositionUpload | null> {
    if (this.investmentsDone) return null;
    this.investmentsDone = true;
    await this.openPositions();
    let rows = await this.readRows();
    if (positionGroups(rows).length === 0) throw new RobotStop('layout_changed', 'posicao_sem_tipos');
    // Duas voltas: um tipo que já vinha aberto fecha no primeiro clique e reabre no segundo.
    for (let round = 0; round < 2; round++) {
      const missing = incompleteGroups(rows);
      if (missing.length === 0) break;
      for (const group of missing) {
        await this.session.click({ role: 'button', name: group.name, exact: true });
        await this.session.pause(SETTLE_MS);
      }
      rows = await this.readRows();
    }
    const positions = parsePositions(rows);
    const totalCents = totalInvested(rows);
    if (!positions || totalCents === null) throw new RobotStop('layout_changed', 'posicao_nao_confere');
    return { institution: 'itau', totalCents, positions };
  }

  private readRows(): Promise<string[]> {
    return this.session.readTexts({ role: 'row', name: /[\s\S]*/ });
  }

  private async openPositions(): Promise<void> {
    if (!(await this.session.has({ role: 'button', name: 'ver investimentos', exact: true }))) {
      if (!(await this.session.has({ role: 'button', name: 'Investimentos', exact: true })))
        await this.goHome();
      await this.session.click({ role: 'button', name: 'Investimentos', exact: true });
      await this.session.pause(SETTLE_MS);
    }
    await this.session.click({ role: 'button', name: 'ver investimentos', exact: true });
    await this.session.expect({ role: 'button', name: 'Posição consolidada', exact: true }, 30_000);
    await this.session.pause(SETTLE_MS);
  }

  private async openAccountStatement(): Promise<void> {
    if (await this.session.has({ role: 'heading', name: 'extrato', exact: true })) return;
    if (!(await this.session.has({ role: 'button', name: 'ver extrato', exact: true }))) {
      if (!(await this.session.has({ role: 'button', name: 'Saldo e Extrato da Conta', exact: true })))
        await this.goHome();
      await this.session.click({ role: 'button', name: 'Saldo e Extrato da Conta', exact: true });
      await this.session.pause(SETTLE_MS);
    }
    await this.session.click({ role: 'button', name: 'ver extrato', exact: true });
    await this.session.expect({ role: 'heading', name: 'extrato', exact: true }, 30_000);
    // Uma tela de passagem ("você ainda pode ir para") vem antes; o botão do período diz que o extrato abriu.
    await this.session.expect({ role: 'button', name: /^selecione o período/i }, 30_000);
  }

  /** Volta à página inicial pelo link "Home" (presente nas telas de extrato e de fatura). */
  private async goHome(): Promise<void> {
    await this.session.click({ role: 'link', name: 'Home', exact: true });
    await this.session.expect({ role: 'heading', name: 'Esta é sua página inicial', exact: true }, 30_000);
    await this.session.pause(SETTLE_MS);
  }

  private async openStatementScreen(): Promise<void> {
    if (await this.session.has({ role: 'heading', name: 'consulta de fatura', exact: true })) return;
    if (!(await this.session.has({ role: 'button', name: 'ver faturas', exact: true }))) {
      if (!(await this.session.has({ role: 'button', name: 'Cartões', exact: true }))) await this.goHome();
      await this.session.click({ role: 'button', name: 'Cartões', exact: true });
      await this.session.pause(SETTLE_MS);
    }
    await this.session.click({ role: 'button', name: 'ver faturas', exact: true });
    await this.session.expect({ role: 'heading', name: 'consulta de fatura', exact: true }, 30_000);
    await this.session.expect({ role: 'combobox', name: 'Selecionar cartão' });
    this.monthsBack = 0;
  }

  private async backTo(target: number): Promise<void> {
    while (this.monthsBack < target) {
      await this.session.click({ role: 'button', name: 'mês anterior', exact: true });
      this.monthsBack++;
      await this.session.pause(SETTLE_MS);
    }
    while (this.monthsBack > target) {
      await this.session.click({ role: 'button', name: 'próximo mês', exact: true });
      this.monthsBack--;
      await this.session.pause(SETTLE_MS);
    }
  }
}

export const itauPages: BankPagesFactory = (session) => new ItauPages(session);
