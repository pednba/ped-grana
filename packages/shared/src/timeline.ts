/** Linha do tempo do Google: importação de visitas (só onde e quando você esteve parado). */
import { z } from 'zod';

/** O arquivo exportado do celular passa fácil de 50 MB. */
export const TIMELINE_MAX_BYTES = 256 * 1024 * 1024;

export interface TimelineSummary {
  visits: number;
  /** Primeiro e último dia (AAAA-MM-DD). */
  from: string | null;
  to: string | null;
  /** Lugares diferentes. */
  places: number;
  /** Visitas com nome do lugar no próprio arquivo. */
  named: number;
}

export interface TimelinePreview extends TimelineSummary {
  /** Para confirmar a gravação sem mandar o arquivo de novo (vale por 15 minutos). */
  token: string;
  /** Visitas que já estavam gravadas. */
  already: number;
}

export interface TimelineStatus extends TimelineSummary {
  importedAt: string | null;
  /** Chave da Places API do Google cadastrada (para buscar o nome dos lugares). */
  hasPlacesKey: boolean;
  /** Lugares com nome buscado no Google. */
  placesNamed: number;
  /** Lugares ainda sem nome (nem no arquivo nem buscado). */
  placesPending: number;
  /** Mandar os lugares do dia junto dos gastos no lote da IA. */
  useInAi: boolean;
}

/** Buscas de nome por vez (o Google dá 5.000 grátis por mês nesse tipo de busca). */
export const PLACES_PER_RUN = 300;

export interface TimelinePlacesResult {
  fetched: number;
  notFound: number;
  status: TimelineStatus;
}

export const timelinePlacesKeyBody = z
  .object({ apiKey: z.string().trim().min(20).max(200).nullable() })
  .strict();
export const timelineSettingsBody = z.object({ useInAi: z.boolean() }).strict();

export const timelineConfirmBody = z.object({ token: z.string().min(1) }).strict();

export interface PlaceVisit {
  id: string;
  startTime: string;
  endTime: string;
  day: string;
  placeId: string | null;
  semanticType: string | null;
  name: string | null;
  address: string | null;
  /** Tipo do lugar, quando o nome foi buscado no Google. */
  kind: string | null;
  lat: number | null;
  lng: number | null;
}
