// Internal seams between formats/, files/, search/ and the HTTP server.
// Types only: no runtime code here.
import type {
  CustomFormat, EntryRequest, EntryResponse, FieldValue, LiveEvents, MetaResponse,
  PreviewRequest, PreviewResponse, Problem, RelatedRequest, SearchFilter, SearchProgress,
  SearchRequest, SearchResponse, Settings, Source, SourcesResponse,
} from '@tailgrain/shared';

// ---- formats/ (index.ts exports createFormatRegistry, normalizeLevel, stripAnsi, BUILTIN_FORMATS)

export interface ParsedLine {
  /** Epoch ms or null when the line carries no (valid) time. */
  time: number | null;
  /** Already normalized with normalizeLevel, or null. */
  level: string | null;
  message: string;
  fields: Record<string, FieldValue>;
}

export interface ParserContext {
  /** Zone for timestamps without an offset. */
  timezone: string;
  /** File mtime: a timestamp without year gets the latest year for which it
   *  is not after referenceTime + 1 day. */
  referenceTime: number;
  /** First lines of the file (IIS `#Fields:` etc.), so that parsing can start
   *  at any offset. */
  headerLines: string[];
}

export interface LineParser {
  readonly format: string;
  /** true: a null result means "continuation of the previous entry".
   *  false (plain text): parse never returns null. */
  readonly multiline: boolean;
  /** Pure with regard to line order; must not throw. */
  parse(line: string): ParsedLine | null;
}

export interface Detection { format: string; matched: number; total: number }

export interface FormatRegistry {
  /** Built-in and custom names. */
  readonly names: string[];
  /** Unknown name -> plain text parser. */
  create(format: string, ctx: ParserContext): LineParser;
  /** Custom formats win over built-ins, then the more specific one on a tie. */
  detect(sample: string[], ctx: ParserContext): Detection;
}
export type CreateFormatRegistry = (custom: CustomFormat[]) => FormatRegistry;

// ---- files/ (index.ts exports the functions typed below)

export interface LogFile {
  source: string;
  /** Absolute path of the file or of the archive containing it. */
  absPath: string;
  /** Real path of the source root; opening re-checks the opened file against it. */
  rootReal: string;
  /** Path inside a zip/tar archive. */
  member: string | null;
  /** Relative to the source root with `/`; `a.tar.gz!/dir/x.log` for members. */
  displayPath: string;
  /** Identifies the rotation series: source + path without rotation suffix. */
  series: string;
  container: 'none' | 'zip' | 'tar' | 'tar.gz';
  /** Compression of a plain file (container none). */
  compression: 'none' | 'gz';
  /** container or compression present; only searched when archives=true. */
  archived: boolean;
  labels: Record<string, string>;
  /** On-disk size, or member size. */
  size: number;
  mtimeMs: number;
  /** From {date} in the path incl. one day tolerance; half-open, else null. */
  dateFrom: number | null;
  dateTo: number | null;
  /** `<n>:<hash>` over the first n = min(1024, length) decompressed bytes. */
  fingerprint: string;
}

export interface DiscoverOptions {
  logsRoot: string; // '/logs' in production; sources outside are rejected
  timezone: string; // general.timezone
  archives: boolean; // false: archives are listed (absPath only, member null, fingerprint '') but not opened
  limits: Settings['limits'];
  signal?: AbortSignal;
}
export interface DiscoverResult { files: LogFile[]; problems: Problem[]; /** relative paths no pattern covers */ unmatched: string[] }
export type Discover = (source: Source, opts: DiscoverOptions) => Promise<DiscoverResult>;

/** Decompressed bytes from offset `start` (inclusive) to `end` (exclusive).
 *  Rejects a real path outside rootReal. Compressed input is skipped forward
 *  to `start`. Throws FileProblem (files/problem.ts, has .problem: Problem). */
export type OpenLogFile = (
  file: LogFile,
  opts: { start?: number; end?: number; maxBytes: number; signal?: AbortSignal },
) => AsyncIterable<Buffer>;

export interface RawLine {
  /** Byte offset of the line start in the decompressed file. */
  offset: number;
  /** Bytes including the line terminator, uncut. */
  length: number;
  /** Decoded, without terminator (LF, CRLF), cut to maxLineBytes. */
  text: string;
  truncated: boolean;
  /** false: last line without terminator (possibly half written). */
  complete: boolean;
}
/** Splits on byte level, then decodes. Yields one batch per input chunk.
 *  `rawFilter` sees the undecoded line and can drop it before decoding. */
export type ReadLines = (
  chunks: AsyncIterable<Buffer>,
  opts: { startOffset: number; maxLineBytes: number; encoding: Source['encoding'] },
) => AsyncIterable<RawLine[]>;

/** True if the file starts with the bytes described by the fingerprint, i.e.
 *  also after growing, renaming or compressing. */
export type MatchesFingerprint = (file: LogFile, fingerprint: string) => Promise<boolean>;

// ---- search/service.ts: class SearchService implements SearchApi

export interface SearchApi {
  search(req: SearchRequest, opts: CallOptions): Promise<SearchResponse>;
  related(req: RelatedRequest, opts: CallOptions): Promise<SearchResponse>;
  entry(req: EntryRequest, opts: CallOptions): Promise<EntryResponse>;
  meta(): Promise<MetaResponse>;
  sources(): Promise<SourcesResponse>;
  preview(req: PreviewRequest): Promise<PreviewResponse>;
  /** Returns the unsubscribe function. */
  subscribe(filter: SearchFilter, listener: LiveListener): () => void;
  /** Settings were changed: drop caches, restart the live worker. */
  reload(): void;
  close(): Promise<void>;
}
export interface CallOptions { signal: AbortSignal; onProgress?: (p: SearchProgress) => void }
export type LiveListener = <K extends keyof LiveEvents>(event: K, data: LiveEvents[K]) => void;
export interface SearchServiceDeps { getSettings: () => Settings; logsRoot: string }
// Errors are AppError (lib/errors.ts): 400 INVALID_REGEX, 400 INVALID_CURSOR,
// 404 NOT_FOUND, 422 PATTERN_TOO_SLOW, 429 TOO_MANY_SEARCHES.
