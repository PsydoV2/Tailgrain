// HTTP contract between apps/api and apps/web (KONZEPT.md 9).
// All times are epoch milliseconds. Errors: { error: { code, message } }.
import { z } from 'zod';
import {
  customFormatSchema, searchFilterSchema, settingsSchema, sourceSchema,
  type Preset, type Settings, type View,
} from './settings.js';

export interface ApiError { error: { code: string; message: string } }

// ---- setup & auth ---------------------------------------------------------
export const usernameSchema = z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9._-]+$/);
export const passwordSchema = z.string().min(12).max(1024);

/** step 'check' only validates the code (wizard step 1); 'finish' creates the
 *  account and logs in. Afterwards the endpoint is closed for good. */
export const setupRequestSchema = z.discriminatedUnion('step', [
  z.object({ step: z.literal('check'), code: z.string().max(64) }),
  z.object({
    step: z.literal('finish'),
    code: z.string().max(64),
    username: usernameSchema,
    password: passwordSchema,
    timezone: z.string().max(64).optional(),
    language: z.enum(['auto', 'en', 'de']).optional(),
  }),
]);
export const loginRequestSchema = z.object({ username: z.string().max(64), password: z.string().max(1024) });
export const passwordRequestSchema = z.object({ current: z.string().max(1024), next: passwordSchema });

/** GET /api/session — public; tells the UI which screen to show. */
export interface SessionInfo {
  setupRequired: boolean;
  authenticated: boolean;
  username: string | null;
  authDisabled: boolean;
  language: 'auto' | 'en' | 'de';
  /** Only filled when authenticated. */
  warnings: Warning[];
  /** A newer release; null without one or when not authenticated. */
  update: UpdateInfo | null;
}
export interface UpdateInfo { version: string; current: string; url: string }
export type WarningCode =
  | 'AUTH_DISABLED' | 'INSECURE_HTTP' | 'UNKNOWN_PROXY' | 'DATA_NOT_PERSISTENT'
  | 'DATA_NOT_WRITABLE' | 'SETTINGS_INVALID' | 'SETTINGS_UNKNOWN_KEYS';
/** detail: e.g. proxy address, chown command, line and error. */
export interface Warning { code: WarningCode; detail?: string }

// ---- entries --------------------------------------------------------------
export type FieldValue = string | number | boolean | null;

export interface Entry {
  /** Opaque signed reference, used by /api/entry and as React key. */
  ref: string;
  time: number;
  /** Entry has no own timestamp; time was inferred. */
  timeEstimated: boolean;
  /** One of LEVELS (lowercase), a custom level (uppercase) or null. */
  level: string | null;
  source: string;
  /** Path relative to the source root, `a.tar.gz!/b.log` inside archives. */
  file: string;
  labels: Record<string, string>;
  /** Preview, at most PREVIEW_CHARS characters, ANSI codes removed. */
  message: string;
  fields: Record<string, FieldValue>;
  /** message, fields or raw were shortened. */
  truncated: boolean;
}
export const PREVIEW_CHARS = 2000;
export const PAGE_SIZE = 200;

export const searchRequestSchema = searchFilterSchema.extend({
  from: z.number().nullable().default(null), // inclusive
  to: z.number().nullable().default(null), // exclusive
  archives: z.boolean().default(false),
  order: z.enum(['desc', 'asc']).default('desc'),
  cursor: z.string().max(4096).nullable().default(null),
  limit: z.int().min(1).max(PAGE_SIZE).default(PAGE_SIZE),
});
export type SearchRequest = z.infer<typeof searchRequestSchema>;
export type SearchRequestInput = z.input<typeof searchRequestSchema>;

export interface SearchResponse {
  entries: Entry[];
  /** Next page, or continuation after a timeout; null = nothing left. */
  cursor: string | null;
  /** true = time limit hit: result is complete only up to completeUntil. */
  timedOut: boolean;
  completeUntil: number | null;
  /** Archived files overlap the range but were not searched (archives=false). */
  archivesAvailable: boolean;
  problems: Problem[];
  stats: { files: number; bytes: number; ms: number };
}
export interface SearchProgress { files: number; filesTotal: number; bytes: number; matches: number }

/** /api/search and /api/related answer with application/x-ndjson, one JSON
 *  object per line. The last line is always `result` or `error`. */
export type SearchStreamLine =
  | { type: 'progress'; progress: SearchProgress }
  | { type: 'result'; result: SearchResponse }
  | { type: 'error'; error: ApiError['error'] };

export const entryRequestSchema = z.object({
  ref: z.string().max(4096),
  /** Number of entries before and after in the same file. */
  context: z.int().min(0).max(100).default(0),
});
export type EntryRequest = z.infer<typeof entryRequestSchema>;
export interface FullEntry extends Entry { raw: string }
export interface EntryResponse { entry: FullEntry; before: Entry[]; after: Entry[] }

export const relatedRequestSchema = z.object({
  field: z.string().min(1).max(128),
  value: z.string().min(1).max(1024),
  scope: z.enum(['field', 'text']).default('field'),
  archives: z.boolean().default(false),
  cursor: z.string().max(4096).nullable().default(null),
});
export type RelatedRequest = z.infer<typeof relatedRequestSchema>;

// ---- meta & sources -------------------------------------------------------
export interface MetaResponse {
  sources: string[];
  labels: Record<string, string[]>;
  levels: string[];
  fields: string[];
  linkFields: string[];
  range: { from: number | null; to: number | null };
  presets: Preset[];
  views: View[];
  timezone: string;
  formats: string[]; // built-in + custom names
}

export type ProblemCode =
  | 'NOT_READABLE' | 'SYMLINK_SKIPPED' | 'BINARY_SKIPPED' | 'DUPLICATE_SKIPPED'
  | 'ARCHIVE_DAMAGED' | 'ARCHIVE_TOO_LARGE' | 'LIMIT_FILES' | 'LIMIT_DEPTH'
  | 'ROOT_MISSING' | 'ROOT_NOT_ALLOWED' | 'FORMAT_TOO_SLOW' | 'FORMAT_UNKNOWN' | 'READ_ERROR';
export interface Problem {
  code: ProblemCode;
  source: string;
  file?: string;
  /** e.g. gid for LOG_GROUP with NOT_READABLE */
  detail?: string;
}
export interface FileInfo {
  file: string;
  labels: Record<string, string>;
  size: number;
  modified: number;
  archived: boolean;
  format: string;
  /** 0..1, share of sample lines the format matched; continuation lines such
   *  as stack traces do not count. Meaningless while format is '' (archives
   *  which were not opened). */
  hitRate: number;
  from: number | null;
  to: number | null;
}
export interface SourceInfo {
  name: string;
  root: string;
  files: FileInfo[]; // at most 500
  filesTotal: number;
  problems: Problem[];
}
export interface SourcesResponse {
  sources: SourceInfo[];
  /** Mounted directories below /logs offered as source roots. */
  directories: string[];
}

// ---- settings -------------------------------------------------------------
export interface SettingsResponse {
  settings: Settings;
  revision: string;
  /** Dotted path -> name of the environment variable which fixes the value. */
  locked: Record<string, string>;
  /** settings.json is mounted read-only. */
  readOnly: boolean;
}
export const settingsSaveSchema = z.object({ settings: settingsSchema, revision: z.string().max(128) });
// 409 SETTINGS_CHANGED when the revision is outdated.

export const previewRequestSchema = z.object({
  source: sourceSchema,
  /** Unsaved custom formats to test; replaces the saved list. */
  formats: z.array(customFormatSchema).max(256).optional(),
  limit: z.int().min(1).max(100).default(20),
});
export type PreviewRequest = z.infer<typeof previewRequestSchema>;
export interface PreviewResponse {
  filesMatched: number;
  filesUnmatched: number;
  files: FileInfo[]; // at most 20
  /** Examples of paths no pattern covers. */
  unmatched: string[]; // at most 20
  lines: PreviewLine[];
  labels: Record<string, string[]>;
  problems: Problem[];
}
export interface PreviewLine {
  file: string;
  raw: string;
  matched: boolean;
  /** Not matched, but belongs to the entry above (e.g. a stack trace). */
  continuation: boolean;
  time: number | null;
  level: string | null;
  message: string;
  fields: Record<string, FieldValue>;
}
export interface SettingsHistoryItem { id: string; savedAt: number; sources: number; formats: number }
export interface SettingsHistoryResponse { items: SettingsHistoryItem[] }
export const historyRestoreSchema = z.object({ id: z.string().max(128), revision: z.string().max(128) });

// ---- live -----------------------------------------------------------------
export const liveRequestSchema = searchFilterSchema;
export interface LiveResponse { stream: string }
/** SSE event names -> JSON data. */
export interface LiveEvents {
  entries: { entries: Entry[] };
  skipped: { count: number };
  problem: Problem;
}
