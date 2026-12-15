import { z } from 'zod';

/** Senha da época do backup, enviada junto com o arquivo na restauração (URI-encoded; nunca registrada). */
export const BACKUP_PASSWORD_HEADER = 'x-ped-backup-password';
/** Maior arquivo de backup aceito na restauração. */
export const BACKUP_MAX_BYTES = 512 * 1024 * 1024;
/** Frase que o usuário digita para apagar tudo. */
export const WIPE_PHRASE = 'APAGAR TUDO';

/**
 * Resultado da conferência de um backup: o banco de dentro dele é aberto numa cópia temporária (com a chave do
 * banco aberto, sem senha), passa pela checagem de integridade e tem as contagens comparadas com o atual.
 * `other_password`: backup de antes de uma troca de senha, só a restauração com a senha da época o abre.
 */
export interface BackupCheck {
  checkedAt: string;
  status: 'ok' | 'damaged' | 'other_password';
  /** Lançamentos (não excluídos), contas e comprovantes dentro do backup, quando abriu. */
  transactions?: number;
  accounts?: number;
  attachments?: number;
}

export interface BackupInfo {
  name: string;
  kind: 'auto' | 'manual' | 'safety';
  createdAt: string;
  sizeBytes: number;
  /** Última conferência deste backup (ausente: nunca conferido). */
  check?: BackupCheck;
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
