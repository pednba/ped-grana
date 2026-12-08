import { RobotStop } from './guard.js';
import type { PlannedInvestment, PlannedStatement } from './contract.js';
import type { DownloadedFile, RobotSession } from './session.js';

/** Página inicial pública do Itaú, onde fica o acesso à conta. */
export const ITAU_LOGIN_URL = 'https://www.itau.com.br/';

/** Uma fatura encontrada na tela do cartão, pronta para baixar. */
export interface StatementHandle {
  cardId: string;
  referenceMonth: string;
  /** Formato que o banco oferece para essa fatura (descoberto no reconhecimento). */
  format: 'ofx' | 'csv' | 'xlsx' | 'pdf';
}

/** Saldo lido na posição consolidada (3.4). Só em memória; nunca vai para log. */
export interface InvestmentReading {
  accountId: string;
  /** Centavos. */
  balanceCents: number;
  /** AAAA-MM-DD da posição. */
  positionDate: string;
}

/**
 * Page objects de um banco: só leitura, sempre por texto e papel acessível, com checagem de
 * pré-condição em cada passo (falta de elemento ⇒ `layout_changed`).
 */
export interface BankPages {
  /** Faturas disponíveis do cartão para o mês pedido (vazia se o banco ainda não tiver). */
  listStatements(card: PlannedStatement): Promise<StatementHandle[]>;
  downloadStatement(statement: StatementHandle): Promise<DownloadedFile>;
  readInvestments(accounts: PlannedInvestment[]): Promise<InvestmentReading[]>;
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

  async readInvestments(): Promise<InvestmentReading[]> {
    throw new RobotStop('not_mapped');
  }
}

export const itauNotMapped: BankPagesFactory = () => new ItauNotMapped();
