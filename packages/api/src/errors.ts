import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

/** Erro com mensagem segura para mostrar ao usuário. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what = 'registro') => new HttpError(404, `${what} não encontrado`);
export const conflict = (msg = 'o registro foi alterado em outro lugar; recarregue e tente de novo') =>
  new HttpError(409, msg);

export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, req, reply) => {
    const err = error instanceof Error ? error : new Error(String(error));
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      return reply
        .code(400)
        .send({ error: issue?.message ?? 'dados inválidos', field: issue?.path.join('.') });
    }
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
    const code = (err as { code?: string }).code ?? '';
    if (code === 'SQLITE_CONSTRAINT_FOREIGNKEY')
      return reply.code(400).send({ error: 'referência inválida' });
    if (code.startsWith('SQLITE_CONSTRAINT_UNIQUE'))
      return reply.code(409).send({ error: 'já existe um registro igual' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: err.message });
    // Só o tipo e a pilha vão para o log; nunca o corpo da requisição.
    req.log.error({ err: { type: err.name, stack: err.stack } }, 'erro interno');
    return reply.code(500).send({ error: 'erro interno' });
  });
}
