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
  'com.google.android.apps.messaging': 'Google Mensagens',
  'com.samsung.android.messaging': 'Mensagens Samsung',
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
  /** Arquivos que o robô deste aparelho (computador) enviou e o servidor importou. */
  robotFiles: number;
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
  /** Horário original da notificação (ms, `Notification.when`): não muda quando o app a republica. */
  when: z.number().int().positive().optional(),
});
export type CaptureItem = z.infer<typeof captureItem>;

export const captureBatchBody = z.object({ items: z.array(captureItem).min(1).max(100) });
export type CaptureBatchBody = z.infer<typeof captureBatchBody>;

export interface CaptureAck {
  /** IDs gravados agora ou já recebidos antes: o aparelho pode apagá-los da fila. */
  acked: string[];
}

export const CAPTURE_STATUSES = ['purchase', 'pix_out', 'pix_in', 'unrecognized', 'ignored'] as const;
export type CaptureStatus = (typeof CAPTURE_STATUSES)[number];
export const CAPTURE_STATUS_LABELS: Record<CaptureStatus, string> = {
  purchase: 'Compra reconhecida',
  pix_out: 'Pix enviado',
  pix_in: 'Pix recebido',
  unrecognized: 'Não reconhecida',
  ignored: 'Ignorada',
};

/** Resultado do parser (packages/importers/src/notification.ts). */
export interface CaptureParse {
  status: CaptureStatus;
  parser: string;
  parserVersion: number;
  amountCents: number | null;
  /** Na compra, o estabelecimento; no Pix, quem recebeu ou pagou. */
  merchant: string | null;
  cardLast4: string | null;
  cardLabel: string | null;
  institution: string | null;
}

export interface CaptureView extends CaptureParse {
  id: string;
  deviceName: string;
  packageName: string;
  appLabel: string;
  postedAt: string;
  title: string;
  text: string;
  /** Já virou lançamento (ou foi juntado a um, quando o mesmo Pix chega por dois avisos). */
  booked: boolean;
}

/**
 * Para onde vão as capturas sem cartão ou conta explícitos (Mais › Celular e capturas): a conta do Pix de
 * cada app (ex.: Samsung Wallet) e o cartão de cada nome da carteira. Sem escolha, o app tenta sozinho
 * (banco do aviso com uma conta só; único cartão do banco ou nome parecido).
 */
export interface CaptureLinks {
  pixAccounts: Record<string, string>;
  cardLabels: Record<string, string>;
  /** Cartão das compras de um app que não diz qual cartão foi usado (ex.: o app do Itaú). */
  cardApps: Record<string, string>;
}
export const captureLinksBody = z.object({
  pixAccounts: z.record(z.string().max(200), z.string().max(40)).default({}),
  cardLabels: z.record(z.string().max(120), z.string().max(40)).default({}),
  cardApps: z.record(z.string().max(200), z.string().max(40)).default({}),
});

/** O que ainda falta escolher e o que o app escolheu sozinho, para a tela. */
export interface CaptureLinkState extends CaptureLinks {
  /** Apps com Pix capturado (pacote → nome). */
  pixApps: { packageName: string; appLabel: string; pending: number; autoAccountId: string | null }[];
  /** Nomes de cartão vistos na carteira. */
  cardLabelsSeen: { label: string; pending: number; autoCardId: string | null }[];
  /** Apps com compra sem final nem nome do cartão (pacote → nome). */
  cardAppsSeen: { packageName: string; appLabel: string; pending: number; autoCardId: string | null }[];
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
