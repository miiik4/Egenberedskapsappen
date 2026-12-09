/**
 * Reads the stores' download reports into daily totals. Pure functions, no network: fetching
 * is in stores.ts. Only totals per day are kept; the reports hold nothing about users anyway.
 */

/** Days are UTC calendar days written YYYY-MM-DD, as both stores report them. */
export type Day = string;

/** The first day worth asking for: a few days before the Android launch on 2026-10-23. */
export const FIRST_DAY: Day = '2026-10-20';

/**
 * App Store product types that are a first-time download of an app: 1 iPhone, 1F universal,
 * 1T iPad, F1 Mac, 1E… custom apps. Updates (7…) and re-downloads (3…) don't count.
 */
const FIRST_DOWNLOAD = /^(1|1F|1T|1E|1EP|1EU|F1)$/;

/** Reports come as UTF-8, or (Play) UTF-16 little-endian with a byte-order mark. */
export function decodeReport(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '');
}

function table(text: string, separator: string): { header: string[]; rows: string[][] } {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  // Cells may be quoted, with the separator or "" inside.
  const split = (line: string) => {
    const cells: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted && c === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = !quoted;
      } else if (c === separator && !quoted) {
        cells.push(cell.trim());
        cell = '';
      } else {
        cell += c;
      }
    }
    cells.push(cell.trim());
    return cells;
  };
  const [first, ...rest] = lines;
  return { header: first ? split(first).map((h) => h.toLowerCase()) : [], rows: rest.map(split) };
}

function column(header: string[], name: string): number {
  const index = header.indexOf(name.toLowerCase());
  if (index < 0) throw new Error(`report-column-missing: ${name}`);
  return index;
}

const toNumber = (cell: string | undefined) => {
  const n = Number((cell ?? '').replace(/[\s,]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** MM/DD/YYYY (App Store) to YYYY-MM-DD. */
function usDate(cell: string | undefined): Day | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cell ?? '');
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

/**
 * First-time downloads per day from an App Store Connect daily SALES/SUMMARY report (tab
 * separated). With appleId, rows for other apps on the account are left out.
 */
export function appStoreDownloads(tsv: string, appleId?: string): Map<Day, number> {
  const { header, rows } = table(tsv, '\t');
  const result = new Map<Day, number>();
  if (header.length === 0) return result;
  const type = column(header, 'Product Type Identifier');
  const units = column(header, 'Units');
  const begin = column(header, 'Begin Date');
  const id = column(header, 'Apple Identifier');
  for (const row of rows) {
    if (!FIRST_DOWNLOAD.test(row[type] ?? '')) continue;
    if (appleId && row[id] !== appleId) continue;
    const day = usDate(row[begin]);
    if (!day) continue;
    result.set(day, (result.get(day) ?? 0) + toNumber(row[units]));
  }
  return result;
}

/**
 * Installs per day from a Play «installs_<package>_<YYYYMM>_overview.csv» report. Uses Daily
 * User Installs: users installing on their first device, the nearest to Apple's first-time
 * downloads.
 */
export function playInstalls(csv: string, packageName?: string): Map<Day, number> {
  const { header, rows } = table(csv, ',');
  const result = new Map<Day, number>();
  if (header.length === 0) return result;
  const date = column(header, 'Date');
  const installs = column(header, 'Daily User Installs');
  const pkg = header.indexOf('package name');
  for (const row of rows) {
    if (packageName && pkg >= 0 && row[pkg] !== packageName) continue;
    const day = row[date] ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    result.set(day, (result.get(day) ?? 0) + toNumber(row[installs]));
  }
  return result;
}

/** Every day from first to last, both included. */
export function daysBetween(first: Day, last: Day): Day[] {
  const days: Day[] = [];
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`); t += 86_400_000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

/** YYYYMM for every month from first to last, as Play names its report files. */
export function monthsBetween(first: Day, last: Day): string[] {
  const months = new Set(daysBetween(first, last).map((day) => day.slice(0, 7).replace('-', '')));
  return [...months];
}

/** The day n days before the given time, in UTC. */
export function dayBefore(now: Date, n: number): Day {
  return new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);
}
