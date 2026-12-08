import { z } from 'zod';

/** Única permissão pedida ao Google: só os arquivos e pastas que o próprio app criar no Drive. */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_DEFAULT_FOLDER = 'PED Grana/Backups';

export interface DriveStatus {
  /** Client ID e secret do Google Cloud já informados. */
  configured: boolean;
  clientId: string | null;
  connected: boolean;
  connectedAt: string | null;
  folderPath: string;
  /** URI a cadastrar no cliente OAuth do Google Cloud (calculada a partir do endereço do app). */
  redirectUri: string;
  lastUploadAt: string | null;
  lastUploadName: string | null;
  lastError: string | null;
}

const folderPath = z
  .string()
  .trim()
  .min(1, 'informe a pasta')
  .max(200)
  .refine((p) => p.split('/').every((s) => s.trim().length > 0 && s.trim().length <= 100), {
    error: 'use nomes de pasta separados por /, sem partes vazias',
  });

export const driveConfigBody = z.object({
  clientId: z
    .string()
    .trim()
    .regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, 'Client ID do Google inválido'),
  /** Vazio = mantém o que já está guardado. */
  clientSecret: z.string().trim().max(200).optional(),
  folderPath,
});
export type DriveConfigBody = z.infer<typeof driveConfigBody>;

export const driveFolderBody = z.object({ folderPath });
