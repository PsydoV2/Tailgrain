// Schema of /data/settings.json (KONZEPT.md 6.4). Missing keys get defaults,
// unknown keys are dropped here and reported as warnings by the settings store.
import { z } from 'zod';

export const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
export type KnownLevel = (typeof LEVELS)[number];

const name = z.string().trim().min(1).max(64);
const fieldName = z.string().trim().min(1).max(128);

/** JavaScript regex source. `(?P<name>` is converted to `(?<name>`. */
export const regexSource = z
  .string()
  .max(4096)
  .transform((s) => s.replaceAll('(?P<', '(?<'))
  .superRefine((s, ctx) => {
    try {
      new RegExp(s);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: (e as Error).message });
    }
  });

export const timezoneSchema = z.string().max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Unknown time zone');

/** A path is accepted; only the origin is ever compared. */
function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\/[^/\s]+/i.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

const publicUrl = z
  .string()
  .max(512)
  .refine((s) => s === '' || isHttpUrl(s), 'Must be empty or an http(s) URL');

export const generalSchema = z.object({
  public_url: publicUrl.default(''),
  timezone: timezoneSchema.default('UTC'),
  language: z.enum(['auto', 'en', 'de']).default('auto'),
  /** IPs or CIDR ranges. */
  trusted_proxies: z.array(z.string().trim().min(1).max(64)).max(64).default([]),
  /** Ask GitHub once a day for a new release. */
  update_check: z.boolean().default(true),
});

/** Duration such as `500ms`, `30s`, `2m`. */
export const durationSchema = z.string().regex(/^\d{1,6}(ms|s|m)$/, 'Use a duration such as 30s or 2m');

export function durationMs(value: string): number {
  const match = /^(\d+)(ms|s|m)$/.exec(value);
  if (!match) throw new Error(`Invalid duration: ${value}`);
  return Number(match[1]) * { ms: 1, s: 1000, m: 60_000 }[match[2] as 'ms' | 's' | 'm'];
}

export const limitsSchema = z.object({
  search_timeout: durationSchema.default('30s'),
  concurrent_searches: z.int().min(1).max(8).default(2),
  /** Upper bound for decompressed bytes read per archive or compressed file. */
  archive_bytes: z.int().min(1_048_576).default(2_147_483_648),
  max_files: z.int().min(1).max(1_000_000).default(20_000),
  max_depth: z.int().min(1).max(64).default(16),
  /** Longer lines are cut and marked as truncated. */
  max_line_bytes: z.int().min(1024).max(16_777_216).default(262_144),
  /** Longer entries (e.g. stack traces) are cut and marked as truncated. */
  max_entry_bytes: z.int().min(1024).max(16_777_216).default(1_048_576),
});

export const sourceSchema = z.object({
  name,
  /** Must be `/logs` or below; the API enforces it against the real path. */
  root: z.string().min(1).max(1024),
  /** Path patterns (KONZEPT.md 4.2). Empty = every file, labels folder + file. */
  paths: z.array(z.string().min(1).max(1024)).max(64).default([]),
  exclude_paths: z.array(z.string().min(1).max(1024)).max(64).default([]),
  /** `auto`, a built-in format name or the name of a custom format. */
  format: z.string().min(1).max(64).default('auto'),
  /** null = general.timezone */
  timezone: timezoneSchema.nullable().default(null),
  encoding: z.enum(['auto', 'utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-15']).default('auto'),
});

const keyValuesSchema = z.object({
  separator: z.string().min(1).max(16).default(' '),
  /** Stop at the first segment which is not key=value-like trailing the head. */
  only_head: z.boolean().default(false),
});

const extractSchema = z.object({ field: fieldName, regex: regexSource });

const formatBase = {
  name,
  /** strftime pattern; empty = detect automatically. */
  time_format: z.string().max(128).default(''),
  key_values: keyValuesSchema.nullable().default(null),
  /** Capture group 1 becomes `field`. First matching rule per field wins. */
  extract: z.array(extractSchema).max(64).default([]),
};

export const customFormatSchema = z.discriminatedUnion('type', [
  z.object({ ...formatBase, type: z.literal('regex'), regex: regexSource }),
  z.object({
    ...formatBase,
    type: z.literal('delimiter'),
    delimiter: z.string().min(1).max(16),
    /** Column names; time, level, message, id are special, '' skips a column.
     *  The last column receives the rest of the line. */
    columns: z.array(z.string().max(128)).min(2).max(64),
  }),
]);

/** All conditions must match (AND) for an entry to be hidden. Keys other than
 *  level/text/regex are fields; values: `200`, `200-399`, `>=500`, `!=x`,
 *  `~part` (contains), `a,b`. */
export const presetExcludeSchema = z
  .object({
    level: z.array(z.string().max(64)).optional(),
    text: z.string().max(1024).optional(),
    regex: regexSource.optional(),
  })
  .catchall(z.string().max(1024));

export const presetSchema = z.object({
  name,
  default: z.boolean().default(false),
  exclude: presetExcludeSchema,
});

export const fieldFilterSchema = z.object({
  field: fieldName,
  op: z.enum(['=', '!=', '>', '>=', '<', '<=', '~']), // ~ = contains
  value: z.string().max(1024),
});

/** Shared by search, live mode and saved views. */
export const searchFilterSchema = z.object({
  sources: z.array(name).max(256).default([]), // empty = all
  /** Label -> accepted values (OR inside a label, AND between labels). */
  labels: z.record(z.string().max(128), z.array(z.string().max(1024)).max(256)).default({}),
  levels: z.array(z.string().max(64)).max(64).default([]), // empty = all
  fields: z.array(fieldFilterSchema).max(32).default([]), // AND
  q: z.string().max(1024).default(''),
  regex: z.boolean().default(false),
  case: z.boolean().default(false),
  exclude: z.string().max(1024).default(''), // plain text
  /** Names of active presets. */
  presets: z.array(name).max(64).default([]),
});

export const viewSchema = z.object({
  name,
  filter: searchFilterSchema,
  /** Relative range such as `24h`, `7d`; empty = all time. */
  range: z.string().regex(/^(\d+[mhd])?$/).default('24h'),
  columns: z.array(fieldName).max(32).default([]),
});

function unique<T extends { name: string }>(items: T[]): boolean {
  return new Set(items.map((i) => i.name)).size === items.length;
}

export const settingsSchema = z.object({
  version: z.literal(1).default(1),
  general: generalSchema.prefault({}),
  sources: z.array(sourceSchema).max(256).refine(unique, 'Names must be unique').default([]),
  formats: z.array(customFormatSchema).max(256).refine(unique, 'Names must be unique').default([]),
  link_fields: z.array(fieldName).max(64).default(['id', 'trace_id', 'request_id', 'correlation_id']),
  presets: z.array(presetSchema).max(256).refine(unique, 'Names must be unique').default([]),
  views: z.array(viewSchema).max(256).refine(unique, 'Names must be unique').default([]),
  limits: limitsSchema.prefault({}),
});

export type Settings = z.infer<typeof settingsSchema>;
export type SettingsInput = z.input<typeof settingsSchema>;
export type General = z.infer<typeof generalSchema>;
export type Limits = z.infer<typeof limitsSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type CustomFormat = z.infer<typeof customFormatSchema>;
export type Preset = z.infer<typeof presetSchema>;
export type FieldFilter = z.infer<typeof fieldFilterSchema>;
export type SearchFilter = z.infer<typeof searchFilterSchema>;
export type View = z.infer<typeof viewSchema>;
