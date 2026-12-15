import { z } from 'zod';

/** Única permissão pedida ao Google: só os arquivos e pastas que o próprio app criar no Drive. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/**
 * Pasta própria do app, sempre uma só e na raiz do Meu Drive. Com `drive.file` o app não enxerga as pastas
 * do usuário: não dá para usar uma existente nem saber se o nome já está em uso. Por isso o nome padrão é
 * distinto, e não se aceitam subpastas (criar "Backups/PED" geraria uma segunda "Backups" ao lado da do
 * usuário, que confunde apps de sincronização).
 */
export const DRIVE_DEFAULT_FOLDER = 'PED Grana - backups';

export interface DriveStatus {
  /** Client ID e secret do Google Cloud já informados. */
  configured: boolean;
  clientId: string | null;
  connected: boolean;
  connectedAt: string | null;
  /** Nome atual da pasta do app no Drive (acompanha uma renomeação feita no próprio Drive). */
  folderName: string;
  /** Link da pasta, depois que ela existe. */
  folderUrl: string | null;
  /** URI a cadastrar no cliente OAuth do Google Cloud (calculada a partir do endereço do app). */
  redirectUri: string;
  lastUploadAt: string | null;
  lastUploadName: string | null;
  lastError: string | null;
}

const folderName = z
  .string()
  .trim()
  .min(1, 'informe o nome da pasta')
  .max(100)
  .refine((p) => !p.includes('/'), { error: 'use só o nome da pasta, sem / (o app não cria subpastas)' });

export const driveConfigBody = z.object({
  clientId: z
    .string()
    .trim()
    .regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, 'Client ID do Google inválido'),
  /** Vazio = mantém o que já está guardado. */
  clientSecret: z.string().trim().max(200).optional(),
  folderName,
});
export type DriveConfigBody = z.infer<typeof driveConfigBody>;

export const driveFolderBody = z.object({ folderName });
