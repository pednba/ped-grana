import { z } from 'zod';

/** Senha da época do backup, enviada junto com o arquivo na restauração (URI-encoded; nunca registrada). */
export const BACKUP_PASSWORD_HEADER = 'x-ped-backup-password';
/** Maior arquivo de backup aceito na restauração. */
export const BACKUP_MAX_BYTES = 512 * 1024 * 1024;
/** Frase que o usuário digita para apagar tudo. */
export const WIPE_PHRASE = 'APAGAR TUDO';

export interface BackupInfo {
  name: string;
  kind: 'auto' | 'manual' | 'safety';
  createdAt: string;
  sizeBytes: number;
}

export interface BackupList {
  /** Pasta do servidor onde ficam os backups automáticos. */
  dir: string;
  items: BackupInfo[];
  autoEveryHours: number;
}

export const wipeBody = z.object({
  password: z.string().min(1).max(256),
  confirm: z.literal(WIPE_PHRASE, { error: `digite ${WIPE_PHRASE} para confirmar` }),
  deleteBackups: z.boolean().default(false),
});
export type WipeBody = z.infer<typeof wipeBody>;
