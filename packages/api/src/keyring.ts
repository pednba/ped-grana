/**
 * Chave do SQLCipher (documento interno seção 5): 32 bytes aleatórios, guardados apenas envelopados por uma
 * chave derivada da senha do app (Argon2id) com AES-256-GCM. A senha e a chave nunca vão para disco ou log.
 */
import { hashRaw } from '@node-rs/argon2';

/** Algorithm.Argon2id (const enum ambiente, inacessível com verbatimModuleSyntax). */
const ARGON2ID = 2;
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

interface KeyringFile {
  v: 1;
  kdf: { alg: 'argon2id'; salt: string; memoryCost: number; timeCost: number; parallelism: number };
  wrap: { alg: 'aes-256-gcm'; iv: string; tag: string; data: string };
}

/** Parâmetros OWASP 2024+ para Argon2id; ~0,3 s numa VPS pequena. */
const KDF = { memoryCost: 64 * 1024, timeCost: 3, parallelism: 1 };

export class WrongPasswordError extends Error {
  constructor() {
    super('senha incorreta');
  }
}

async function derive(password: string, salt: Buffer, p: typeof KDF): Promise<Buffer> {
  return hashRaw(password, { algorithm: ARGON2ID, salt, outputLen: 32, ...p });
}

export function keyringExists(path: string): boolean {
  return existsSync(path);
}

/** Cria a chave do banco e grava o envelope. Falha se já existir. */
export async function createKeyring(path: string, password: string): Promise<Buffer> {
  if (existsSync(path)) throw new Error('chaveiro já existe');
  const dbKey = randomBytes(32);
  const salt = randomBytes(16);
  const kek = await derive(password, salt, KDF);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', kek, iv);
  const data = Buffer.concat([cipher.update(dbKey), cipher.final()]);
  const file: KeyringFile = {
    v: 1,
    kdf: { alg: 'argon2id', salt: salt.toString('base64'), ...KDF },
    wrap: {
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    },
  };
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(file), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
  return dbKey;
}

/** Abre o envelope com a senha. Lança WrongPasswordError se a senha não confere. */
export async function unlockKeyring(path: string, password: string): Promise<Buffer> {
  return unlockKeyringText(readFileSync(path, 'utf8'), password);
}

/** Mesmo que `unlockKeyring`, a partir do conteúdo do envelope (ex.: o que vai dentro do backup). */
export async function unlockKeyringText(text: string, password: string): Promise<Buffer> {
  const file = JSON.parse(text) as KeyringFile;
  if (file?.v !== 1) throw new Error('versão de chaveiro desconhecida');
  const { salt, memoryCost, timeCost, parallelism } = file.kdf;
  const kek = await derive(password, Buffer.from(salt, 'base64'), { memoryCost, timeCost, parallelism });
  const decipher = createDecipheriv('aes-256-gcm', kek, Buffer.from(file.wrap.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(file.wrap.tag, 'base64'));
  try {
    return Buffer.concat([decipher.update(Buffer.from(file.wrap.data, 'base64')), decipher.final()]);
  } catch {
    throw new WrongPasswordError();
  }
}
