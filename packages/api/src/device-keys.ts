/**
 * Desbloqueio por biometria no app Android. Para cada aparelho pareado que ativou, a chave do banco fica
 * envelopada (AES-256-GCM) por uma chave derivada (HKDF-SHA256) de um segredo aleatório de 32 bytes que só o
 * aparelho tem, guardado no Android Keystore atrás da biometria forte. O servidor não guarda o segredo: só o
 * envelope, num arquivo próprio (0600) fora do banco, porque o desbloqueio acontece antes de o banco abrir
 * (inclusive depois de reiniciar o servidor). Revogar o aparelho, restaurar backup ou apagar tudo remove o
 * envelope; a senha continua valendo sempre.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

interface Entry {
  salt: string;
  iv: string;
  tag: string;
  data: string;
  createdAt: string;
}
type FileShape = { v: 1; devices: Record<string, Entry> };

const INFO = 'ped-grana device unlock v1';
const kek = (secret: Buffer, salt: Buffer) => Buffer.from(hkdfSync('sha256', secret, salt, INFO, 32));

export class DeviceKeys {
  constructor(readonly file: string) {}

  private read(): FileShape {
    if (!existsSync(this.file)) return { v: 1, devices: {} };
    try {
      const f = JSON.parse(readFileSync(this.file, 'utf8')) as FileShape;
      return f?.v === 1 && f.devices ? f : { v: 1, devices: {} };
    } catch {
      return { v: 1, devices: {} };
    }
  }

  private write(f: FileShape) {
    if (Object.keys(f.devices).length === 0) return this.clear();
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(f), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  has(deviceId: string): boolean {
    return deviceId in this.read().devices;
  }

  /** Envelopa a chave do banco para o aparelho (troca o envelope anterior) e devolve o segredo, uma vez. */
  add(deviceId: string, dbKey: Buffer): string {
    const secret = randomBytes(32);
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const k = kek(secret, salt);
    const cipher = createCipheriv('aes-256-gcm', k, iv);
    const data = Buffer.concat([cipher.update(dbKey), cipher.final()]);
    k.fill(0);
    const f = this.read();
    f.devices[deviceId] = {
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
      createdAt: new Date().toISOString(),
    };
    this.write(f);
    const out = secret.toString('base64url');
    secret.fill(0);
    return out;
  }

  /** Chave do banco, se o segredo confere com o envelope do aparelho; senão null. */
  unwrap(deviceId: string, secret: string): Buffer | null {
    const e = this.read().devices[deviceId];
    if (!e) return null;
    const s = Buffer.from(secret, 'base64url');
    if (s.length !== 32) return null;
    const k = kek(s, Buffer.from(e.salt, 'base64'));
    s.fill(0);
    try {
      const d = createDecipheriv('aes-256-gcm', k, Buffer.from(e.iv, 'base64'));
      d.setAuthTag(Buffer.from(e.tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(e.data, 'base64')), d.final()]);
    } catch {
      return null;
    } finally {
      k.fill(0);
    }
  }

  remove(deviceId: string): boolean {
    const f = this.read();
    if (!(deviceId in f.devices)) return false;
    delete f.devices[deviceId];
    this.write(f);
    return true;
  }

  clear() {
    rmSync(this.file, { force: true });
  }
}
