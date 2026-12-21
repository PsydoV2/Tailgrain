import type { ParsedLine } from '../contracts.ts';
import { coerce, collectPairs, setField, unquote, type Fields } from './fields.ts';
import { flatten, parseObject } from './json.ts';
import { normalizeLevel } from './level.ts';
import { matchTime, parseTime, timeEnd, type TimeContext } from './time.ts';

export type Parse = (line: string) => ParsedLine | null;

const entry = (time: number | null, level: string | null, message: string, fields: Fields): ParsedLine => ({
  time, level, message, fields,
});

function add(fields: Fields, key: string, value: string | undefined): void {
  if (value !== undefined && value !== '' && value !== '-') fields[key] = coerce(value);
}

// ---- logfmt

const LOGFMT_PAIR = /([^\s="]+)=("[^"\\]*(?:\\.[^"\\]*)*"|[^\s"]*)(?:\s+|$)/y;

export function logfmt(ctx: TimeContext): Parse {
  return (line) => {
    if (line.indexOf('=') < 0) return null;
    const fields: Fields = {};
    let count = 0;
    LOGFMT_PAIR.lastIndex = 0;
    let end = 0;
    let m: RegExpExecArray | null;
    while ((m = LOGFMT_PAIR.exec(line))) {
      end = LOGFMT_PAIR.lastIndex;
      count++;
      setField(fields, m[1]!, coerce(unquote(m[2]!)));
    }
    if (count < 2 || end !== line.length) return null;
    let time: number | null = null;
    let level: string | null = null;
    let message: string | null = null;
    for (const key of ['time', 'ts', 'timestamp', 't']) {
      if (fields[key] === undefined) continue;
      time = parseTime(String(fields[key]), ctx);
      if (time !== null) {
        delete fields[key];
        break;
      }
    }
    for (const key of ['level', 'lvl', 'severity']) {
      if (fields[key] === undefined) continue;
      level = normalizeLevel(fields[key]);
      delete fields[key];
      break;
    }
    for (const key of ['msg', 'message']) {
      if (fields[key] === undefined) continue;
      message = String(fields[key]);
      delete fields[key];
      break;
    }
    // Without any of the usual keys, two pairs are too weak a signal.
    if (count < 3 && time === null && level === null && message === null) return null;
    return entry(time, level, message ?? line, fields);
  };
}

// ---- web servers

const ACCESS =
  /^(?:([\w.-]+:\d+) )?([\w.:%-]+) (\S+) ([^[]*?) \[(\d\d\/[A-Z][a-z]{2}\/\d{4}:\d\d:\d\d:\d\d(?: [+-]\d{4})?)\] "([^"\\]*(?:\\.[^"\\]*)*)" (\d{3}) (\d+|-)(?: "([^"\\]*(?:\\.[^"\\]*)*)" "([^"\\]*(?:\\.[^"\\]*)*)")?(.*)$/;

export function apacheAccess(ctx: TimeContext): Parse {
  return (line) => {
    const m = ACCESS.exec(line);
    if (!m) return null;
    const request = m[6]!;
    const fields: Fields = {};
    add(fields, 'vhost', m[1]);
    add(fields, 'ip', m[2]);
    add(fields, 'ident', m[3]);
    add(fields, 'user', m[4]);
    const a = request.indexOf(' ');
    const b = request.lastIndexOf(' ');
    if (a > 0 && b > a) {
      fields.method = request.slice(0, a);
      fields.path = request.slice(a + 1, b);
      fields.protocol = request.slice(b + 1);
    }
    fields.status = Number(m[7]);
    add(fields, 'bytes', m[8]);
    add(fields, 'referer', m[9]);
    add(fields, 'user_agent', m[10]);
    if (m[11]) collectPairs(m[11], fields);
    return entry(parseTime(m[5]!, ctx), null, request, fields);
  };
}

const NGINX_ERROR = /^(\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d) \[([a-z]+)\] (\d+)#(\d+): (?:\*(\d+) )?(.*)$/;
const NGINX_CONTEXT = /, (client|server|request|upstream|host|referrer): ("[^"]*"|[^,]*)/g;

export function nginxError(ctx: TimeContext): Parse {
  return (line) => {
    const m = NGINX_ERROR.exec(line);
    if (!m) return null;
    const message = m[6]!;
    const fields: Fields = { pid: Number(m[3]), tid: Number(m[4]) };
    add(fields, 'connection', m[5]);
    if (message.includes(', client: ')) {
      for (const c of message.matchAll(NGINX_CONTEXT)) add(fields, c[1]!, unquote(c[2]!));
    }
    return entry(parseTime(m[1]!, ctx), normalizeLevel(m[2]), message, fields);
  };
}

const APACHE_ERROR =
  /^\[([A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d(?:\.\d+)? \d{4})\] \[(?:([\w-]*):)?([a-z]+\d?)\] (?:\[pid (\d+)(?::tid (\d+))?\] )?(?:\[client ([^\]]+)\] )?(.*)$/;

export function apacheError(ctx: TimeContext): Parse {
  return (line) => {
    const m = APACHE_ERROR.exec(line);
    if (!m) return null;
    const fields: Fields = {};
    add(fields, 'module', m[2]);
    add(fields, 'pid', m[4]);
    add(fields, 'tid', m[5]);
    add(fields, 'client', m[6]);
    return entry(parseTime(m[1]!, ctx), normalizeLevel(m[3]), m[7]!, fields);
  };
}

export function iisW3c(ctx: TimeContext, headerLines: string[]): Parse {
  const header = headerLines.findLast((l) => l.startsWith('#Fields:'));
  const columns = header?.slice(8).trim().split(/\s+/);
  // W3C extended logs are written in UTC.
  const utc: TimeContext = { zone: { toUtc: (t) => t }, referenceTime: ctx.referenceTime };
  return (line) => {
    if (!columns || line.startsWith('#')) return null;
    const values = line.split(' ');
    if (values.length !== columns.length) return null;
    const fields: Fields = {};
    let date = '';
    let clock = '';
    for (let i = 0; i < columns.length; i++) {
      const name = columns[i]!;
      if (name === 'date') date = values[i]!;
      else if (name === 'time') clock = values[i]!;
      else if (values[i] !== '-') setField(fields, name, coerce(values[i]!));
    }
    const time = date && clock ? matchTime(`${date} ${clock}`, 0, utc) : null;
    if ((date || clock) && time === null) return null;
    const message = [fields['cs-method'], fields['cs-uri-stem'], fields['cs-uri-query'], fields['sc-status']]
      .filter((v) => v !== undefined)
      .join(' ');
    return entry(time, null, message || line, fields);
  };
}

// ---- syslog

const SYSLOG_3164 =
  /^(?:<(\d{1,3})>)?([A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d(?:\.\d+)?|\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?) ([^\s:[\]]+) (?:([^\s:[\]]+)(?:\[(\d+)\])?: ?)?(.*)$/;
const LEVEL_WORD = /^(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL)$/i;

export function syslog3164(ctx: TimeContext): Parse {
  return (line) => {
    const m = SYSLOG_3164.exec(line);
    if (!m) return null;
    // ISO times also start plenty of application logs.
    if (m[2]!.charCodeAt(4) === 45 && (LEVEL_WORD.test(m[3]!) || (!m[1] && !m[4]))) return null;
    const fields: Fields = { host: m[3]! };
    let level: string | null = null;
    if (m[1]) {
      fields.facility = Number(m[1]) >> 3;
      level = normalizeLevel(Number(m[1]) & 7);
    }
    add(fields, 'program', m[4]);
    add(fields, 'pid', m[5]);
    collectPairs(m[6]!, fields);
    return entry(parseTime(m[2]!, ctx), level, m[6]!, fields);
  };
}

const SYSLOG_5424 = /^<(\d{1,3})>\d{1,2} (\S+) (\S+) (\S+) (\S+) (\S+) (.*)$/;
const SD_ELEMENT = /\[([^\s\]="]+)((?: [^\s\]="]+="[^"\\]*(?:\\.[^"\\]*)*")*)\] ?/y;
const SD_PARAM = / ([^\s\]="]+)="([^"\\]*(?:\\.[^"\\]*)*)"/g;

export function syslog5424(ctx: TimeContext): Parse {
  return (line) => {
    const m = SYSLOG_5424.exec(line);
    if (!m) return null;
    const time = m[2] === '-' ? null : parseTime(m[2]!, ctx);
    if (time === null && m[2] !== '-') return null;
    const fields: Fields = { facility: Number(m[1]) >> 3 };
    add(fields, 'host', m[3]);
    add(fields, 'program', m[4]);
    add(fields, 'pid', m[5]);
    add(fields, 'msgid', m[6]);
    let rest = m[7]!;
    if (rest.startsWith('[')) {
      let end = 0;
      SD_ELEMENT.lastIndex = 0;
      let element: RegExpExecArray | null;
      while ((element = SD_ELEMENT.exec(rest))) {
        end = SD_ELEMENT.lastIndex;
        for (const p of element[2]!.matchAll(SD_PARAM)) {
          setField(fields, `${element[1]}.${p[1]}`, coerce(p[2]!.replace(/\\(["\\\]])/g, '$1')));
        }
      }
      rest = rest.slice(end);
    } else if (rest === '-' || rest.startsWith('- ')) rest = rest.slice(2);
    if (rest.charCodeAt(0) === 0xfeff) rest = rest.slice(1);
    return entry(time, normalizeLevel(Number(m[1]) & 7), rest, fields);
  };
}

// ---- frameworks

const LVL = '(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL|SEVERE)';
const PY_TS = '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d,\\d{3}';
const PY_DASH = new RegExp(`^(${PY_TS}) - (?:([\\w.]+) - )?${LVL} - (.*)$`);
const PY_PLAIN = new RegExp(`^(${PY_TS}) ${LVL} ([\\w.]+): (.*)$`);
const PY_FLASK = new RegExp(`^\\[(${PY_TS})\\] ${LVL} in ([\\w.]+): (.*)$`);
const PY_BASIC = new RegExp(`^${LVL}:([\\w.]+):(.*)$`);

export function python(ctx: TimeContext): Parse {
  return (line) => {
    const first = line.charCodeAt(0);
    let m: RegExpExecArray | null;
    let time: string | null = null;
    if (first >= 48 && first <= 57) m = PY_DASH.exec(line) ?? PY_PLAIN.exec(line);
    else if (first === 91) m = PY_FLASK.exec(line);
    else m = PY_BASIC.exec(line);
    if (!m) return null;
    const basic = first !== 91 && !(first >= 48 && first <= 57);
    if (!basic) time = m[1]!;
    const logger = basic ? m[2] : m[0].startsWith(`${m[1]} - `) ? m[2] : m[3];
    const level = basic ? m[1]! : m[0].startsWith(`${m[1]} - `) ? m[3]! : m[2]!;
    const message = basic ? m[3]! : m[4]!;
    const fields: Fields = {};
    add(fields, 'logger', logger);
    collectPairs(message, fields);
    return entry(time === null ? null : parseTime(time, ctx), normalizeLevel(level), message, fields);
  };
}

const JAVA_TS = '(?:\\d{4}-\\d\\d-\\d\\d[ T])?\\d\\d:\\d\\d:\\d\\d(?:[.,]\\d+)?(?:Z|[+-]\\d\\d:?\\d\\d)?';
const SPRING = new RegExp(
  `^(${JAVA_TS}) +${LVL} +(?:(\\d+) )?--- ((?:\\[[^\\]]*\\] *)+)([^ :[]+) *: ?(.*)$`,
);
const THREAD_FIRST = new RegExp(`^(${JAVA_TS}) +\\[([^\\]]*)\\] +${LVL} +([\\w.$]+) +-+ ?(.*)$`);
const LEVEL_FIRST = new RegExp(`^(${JAVA_TS}) +${LVL} +\\[([^\\]]*)\\] +([\\w.$]+)(?::\\d+)? +(?:- )?(.*)$`);
const NO_THREAD = new RegExp(`^(${JAVA_TS}) +${LVL} +([\\w$]+(?:\\.[\\w$]+)+) +- (.*)$`);

export function logback(ctx: TimeContext): Parse {
  return (line) => {
    const first = line.charCodeAt(0);
    if (!(first >= 48 && first <= 57)) return null;
    const fields: Fields = {};
    let level: string;
    let message: string;
    let m: RegExpExecArray | null;
    if (line.includes('--- ') && (m = SPRING.exec(line))) {
      level = m[2]!;
      add(fields, 'pid', m[3]);
      // Spring Boot 3 prints `[app] [thread]`, older versions only the thread.
      const groups = m[4]!.trim().slice(1, -1).split(/\] *\[/);
      if (groups.length > 1) add(fields, 'app', groups[0]!.trim());
      add(fields, 'thread', groups.at(-1)!.trim());
      fields.logger = m[5]!;
      message = m[6]!;
    } else if ((m = THREAD_FIRST.exec(line))) {
      add(fields, 'thread', m[2]);
      level = m[3]!;
      fields.logger = m[4]!;
      message = m[5]!;
    } else if ((m = LEVEL_FIRST.exec(line))) {
      level = m[2]!;
      add(fields, 'thread', m[3]);
      fields.logger = m[4]!;
      message = m[5]!;
    } else if ((m = NO_THREAD.exec(line))) {
      level = m[2]!;
      fields.logger = m[3]!;
      message = m[4]!;
    } else return null;
    collectPairs(message, fields);
    // A bare clock time has no date: left to the caller's estimate.
    return entry(parseTime(m[1]!, ctx), normalizeLevel(level), message, fields);
  };
}

const MONOLOG =
  /^\[(\d{4}-\d\d-\d\d[ T][\d:.]+(?:Z|[+-]\d\d:?\d\d)?)\] ([\w.-]+)\.(DEBUG|INFO|NOTICE|WARNING|ERROR|CRITICAL|ALERT|EMERGENCY): (.*)$/;

export function monolog(ctx: TimeContext): Parse {
  return (line) => {
    const m = MONOLOG.exec(line);
    if (!m) return null;
    const message = m[4]!.trimEnd();
    const fields: Fields = { channel: m[2]! };
    let tail = message;
    while (tail.endsWith(' []')) tail = tail.slice(0, -3).trimEnd();
    if (tail.endsWith('}')) {
      const start = tail.indexOf(' {"');
      const context = start < 0 ? null : parseObject(tail.slice(start + 1));
      if (context) {
        const flat: Fields = {};
        flatten(context, flat);
        for (const key in flat) if (key !== 'channel') setField(fields, key, flat[key]!);
      }
    }
    collectPairs(message, fields);
    return entry(parseTime(m[1]!, ctx), normalizeLevel(m[3]), message, fields);
  };
}

// ---- generic and text

const HEAD_LEVEL =
  /^[\s|:\]-]*(\[[^\]]{0,64}\]\s*)??(?:[[<(]\s*([A-Za-z]{3,11})\s*[\]>)]|(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL|SEVERE)\b|([A-Za-z]{3,11})(?=:))[\s|:-]*/;
const HEAD_WORD = /^(?:trace|debug|info|notice|warn|warning|err|error|fatal|critical|severe)$/i;

export function generic(ctx: TimeContext): Parse {
  return (line) => {
    const bracket = line.charCodeAt(0) === 91 ? 1 : 0;
    const time = matchTime(line, bracket, ctx);
    if (time === null) return null;
    let pos = timeEnd;
    if (bracket && line.charCodeAt(pos) === 93) pos++;
    let message = line.slice(pos);
    let level: string | null = null;
    const m = HEAD_LEVEL.exec(message);
    const word = m && (m[2] ?? m[3] ?? m[4]);
    if (word && HEAD_WORD.test(word)) {
      level = normalizeLevel(word);
      message = (m[1] ?? '') + message.slice(m[0].length);
    } else message = message.replace(/^[\s|:\]-]+/, '');
    const fields: Fields = {};
    collectPairs(message, fields);
    return entry(time, level, message, fields);
  };
}

export const text: Parse = (line) => entry(null, null, line, {});
