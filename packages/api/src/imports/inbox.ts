/**
 * Caixa de entrada do servidor: arquivos copiados para `<dataDir>/inbox` (pasta 0700) entram pelo mesmo
 * runImport da importação manual, mas só com o usuário logado, porque o banco é cifrado com a senha dele.
 * O arquivo é apagado depois de gravado (ou se já tinha sido importado), para não ficar em claro no disco.
 */
import type { Db } from '@ped/db';
import { INBOX_FILE_RE, type InboxFile, type InboxResult } from '@ped/shared';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, notFound } from '../errors';
import { runImport } from './routes';

export function listInbox(dir: string): InboxFile[] {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return readdirSync(dir)
    .filter((n) => INBOX_FILE_RE.test(n))
    .map((name) => ({ name, size: statSync(join(dir, name)).size }))
    .filter((f) => f.size > 0)
    .sort((a, b) => order(a.name) - order(b.name) || a.name.localeCompare(b.name));
}

/** Faturas primeiro, extratos depois: o pagamento da fatura no extrato acha a fatura já importada. */
const order = (name: string) => (name.toLowerCase().endsWith('.ofx') ? 1 : 0);

export function inboxPath(dir: string, name: string): string {
  if (!INBOX_FILE_RE.test(name)) throw new HttpError(400, 'nome de arquivo inválido');
  const p = join(dir, name);
  try {
    if (!statSync(p).isFile()) throw new Error();
  } catch {
    throw notFound('arquivo');
  }
  return p;
}

export function removeInboxFile(dir: string, name: string): void {
  rmSync(inboxPath(dir, name));
}

export function importInbox(db: Db, dir: string): InboxResult[] {
  return listInbox(dir).map(({ name }): InboxResult => {
    const path = join(dir, name);
    try {
      const s = runImport(db, new Uint8Array(readFileSync(path)), { fileName: name, commit: true });
      rmSync(path);
      return { name, status: 'imported', newCount: s.counts.new };
    } catch (e) {
      if (e instanceof HttpError && e.statusCode === 409 && /já foi importado/.test(e.message)) {
        rmSync(path);
        return { name, status: 'duplicate' };
      }
      if (e instanceof HttpError && e.statusCode === 422 && /escolha a conta/.test(e.message)) {
        return { name, status: 'needs_account', message: 'escolha a conta: abra o arquivo para conferir' };
      }
      return { name, status: 'error', message: e instanceof HttpError ? e.message : 'falha ao importar' };
    }
  });
}
