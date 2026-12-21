// Messages between the service (main thread) and its workers.
import type {
  Entry, EntryRequest, FullEntry, PreviewRequest, Problem, RelatedRequest, SearchFilter, SearchProgress,
  SearchResponse, Settings,
} from '@tailgrain/shared';

/** Position in the total order (time, source, fingerprint, offset, path). */
export interface Key { t: number; s: string; f: string; o: number; p: string }

/** Unsigned form of Entry.ref. */
export interface RawRef { s: string; p: string; f: string; o: number }
export type RawEntry = Omit<Entry, 'ref'> & { ref: RawRef };
export type RawFullEntry = Omit<FullEntry, 'ref'> & { ref: RawRef };

export interface RawCursor {
  /** Everything up to and including this position has been delivered. */
  k: Key;
  from: number | null;
  to: number | null;
  /** Files without any times are sorted by their mtime, which must not move
   *  between pages: fingerprint and the mtime used so far. */
  pin: [string, number] | null;
}

export interface Tuning {
  /** Even number of bytes; the same for all pages of a search. */
  segmentBytes: number;
  /** Bytes read around a segment (time of earlier entries, last entry). */
  marginBytes: number;
  silenceMs: number;
  livePollMs: number;
  liveDiscoverMs: number;
  liveHoldMs: number;
}
export const DEFAULT_TUNING: Tuning = {
  // Larger ones are slightly faster but keep more garbage in memory.
  segmentBytes: 2 * 1024 * 1024,
  marginBytes: 64 * 1024,
  silenceMs: 2000,
  livePollMs: 500,
  liveDiscoverMs: 10_000,
  liveHoldMs: 500,
};

export interface SearchJob {
  filter: SearchFilter;
  from: number | null;
  to: number | null;
  archives: boolean;
  order: 'asc' | 'desc';
  limit: number;
  cursor: RawCursor | null;
  related: Pick<RelatedRequest, 'field' | 'value' | 'scope'> | null;
}
export type RawSearchResponse = Omit<SearchResponse, 'entries' | 'cursor'> & {
  entries: RawEntry[];
  cursor: RawCursor | null;
};
export interface RawEntryResponse { entry: RawFullEntry; before: RawEntry[]; after: RawEntry[] }

export type Job =
  | { type: 'search'; job: SearchJob }
  | { type: 'entry'; ref: RawRef; context: EntryRequest['context'] }
  | { type: 'meta'; skip: string[] }
  | { type: 'sources'; skip: string[] }
  | { type: 'preview'; req: PreviewRequest };

/** [file identity, detected format] */
export type FormatHint = [string, string];
export interface JobMessage { id: number; job: Job; settings: Settings; hints: FormatHint[] }
export type WorkerReply =
  | { type: 'ready' }
  | { type: 'progress'; id: number; progress: SearchProgress }
  | { type: 'result'; id: number; result: unknown; hints: FormatHint[] }
  | { type: 'error'; id: number; status: number; code: string; message: string };

export interface WorkerData { control: SharedArrayBuffer; logsRoot: string; tuning: Tuning }

// Slots of the shared control array. Shared memory instead of messages: it
// works while a worker is inside a synchronous loop.
export const BEAT = 0;
/** What is running: 0 = nothing special, n = source n-1, -n = subscriber n. */
export const RUNNING = 1;
export const ABORT = 2;
export const CONTROL_SLOTS = 4;

// ---- live
export interface LivePosition { source: string; path: string; fingerprint: string; offset: number }
export type LiveCommand =
  | { type: 'start'; settings: Settings; suspended: string[]; positions: LivePosition[] }
  | { type: 'subscribe'; id: number; filter: SearchFilter }
  | { type: 'unsubscribe'; id: number };
export interface LiveBatch { id: number; entries: RawEntry[]; skipped: number }
export type LiveReply =
  | { type: 'ready' }
  | { type: 'entries'; batches: LiveBatch[]; positions: LivePosition[] };
