/**
 * Fase 2 (documento interno, seção 8): aparelhos pareados e notificações capturadas no Android.
 */
import { z } from 'zod';
import { DEVICE_KINDS, type DeviceKind } from './automation';

/** Header com o token do aparelho (só a rota de capturas aceita). */
export const DEVICE_AUTH_SCHEME = 'Bearer';

/** Apps conhecidos, só para dar nome na tela; a escolha do que capturar é feita no aparelho. */
export const CAPTURE_APP_LABELS: Record<string, string> = {
  'com.samsung.android.spay': 'Samsung Wallet',
  'com.google.android.apps.walletnfcrel': 'Google Wallet',
  'com.itau': 'Itaú',
  'com.itau.iticard': 'Itaú Cartões',
  'com.nu.production': 'Nubank',
};
export const captureAppLabel = (pkg: string) => CAPTURE_APP_LABELS[pkg] ?? pkg;

export const deviceCreateBody = z.object({
  name: z.string().trim().min(1).max(60),
  /** Celular (capturas) ou computador (robô de faturas, Fase 3); padrão: celular. */
  kind: z.enum(DEVICE_KINDS).default('android'),
});

export interface DeviceCreated {
  id: string;
  name: string;
  /** Entregue uma única vez; o servidor guarda só o hash. */
  token: string;
}

export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  captures: number;
  /** O app Android deste aparelho pode entrar por biometria (sem digitar a senha). */
  biometricUnlock: boolean;
}

/** Segredo do desbloqueio por biometria: entregue uma única vez ao app, que o guarda no Android Keystore. */
export interface DeviceUnlockKey {
  secret: string;
}

export const deviceUnlockBody = z.object({
  deviceId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export const captureItem = z.object({
  id: z.string().regex(ULID_RE, 'id ULID inválido'),
  packageName: z.string().regex(/^[A-Za-z0-9_.]{1,200}$/),
  postedAt: z.iso.datetime({ offset: true }),
  title: z.string().max(500).default(''),
  text: z.string().max(4000).default(''),
  bigText: z.string().max(4000).optional(),
  subText: z.string().max(500).optional(),
});
export type CaptureItem = z.infer<typeof captureItem>;

export const captureBatchBody = z.object({ items: z.array(captureItem).min(1).max(100) });
export type CaptureBatchBody = z.infer<typeof captureBatchBody>;

export interface CaptureAck {
  /** IDs gravados agora ou já recebidos antes: o aparelho pode apagá-los da fila. */
  acked: string[];
}

export const CAPTURE_STATUSES = ['purchase', 'unrecognized', 'ignored'] as const;
export type CaptureStatus = (typeof CAPTURE_STATUSES)[number];
export const CAPTURE_STATUS_LABELS: Record<CaptureStatus, string> = {
  purchase: 'Compra reconhecida',
  unrecognized: 'Não reconhecida',
  ignored: 'Ignorada',
};

/** Resultado do parser (packages/importers/src/notification.ts). */
export interface CaptureParse {
  status: CaptureStatus;
  parser: string;
  parserVersion: number;
  amountCents: number | null;
  merchant: string | null;
  cardLast4: string | null;
}

export interface CaptureView extends CaptureParse {
  id: string;
  deviceName: string;
  packageName: string;
  appLabel: string;
  postedAt: string;
  title: string;
  text: string;
}

export interface CaptureList {
  items: CaptureView[];
  counts: Record<CaptureStatus, number>;
}

/** APK publicado pelo build (scripts/build-android.sh) em `<dataDir>/android/`. */
export interface AndroidApk {
  versionName: string;
  versionCode: number;
  size: number;
  sha256: string;
  builtAt: string;
}
export type AndroidApkInfo = ({ available: true } & AndroidApk) | { available: false };

/** Versão do APK em que a página está aberta (o app acrescenta "PedGranaAndroid/<versão>" ao user agent). */
export function androidAppVersion(userAgent: string): string | null {
  return /PedGranaAndroid\/([\w.+-]+)/.exec(userAgent)?.[1] ?? null;
}

/** App instalado pela Google Play: atualiza pela loja, sem o download do APK (política do Play). */
export function androidFromStore(userAgent: string): boolean {
  return /\bPedGranaStore\/play\b/.test(userAgent);
}
