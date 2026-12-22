import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';

export type ExportFormat = 'json' | 'jsonl' | 'csv';

export const EXPORT_FORMATS: readonly ExportFormat[] = ['json', 'jsonl', 'csv'];

export function parseExportFormat(raw: string | undefined): ExportFormat | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalised = raw.trim().toLowerCase();
  if ((EXPORT_FORMATS as readonly string[]).includes(normalised)) {
    return normalised as ExportFormat;
  }
  if (normalised === 'ndjson') {
    return 'jsonl';
  }
  throw new Error('Invalid --format value: ' + raw + '. Expected one of: csv, json, jsonl.');
}

/** Picks the export format from --format, otherwise from the file extension, otherwise JSONL. */
export function resolveExportFormat(filePath: string, explicit?: ExportFormat): ExportFormat {
  if (explicit) {
    return explicit;
  }
  const ext = extname(filePath).toLowerCase();
  if (ext === '.csv') {
    return 'csv';
  }
  if (ext === '.json') {
    return 'json';
  }
  return 'jsonl';
}

export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/[",\r\n]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

export type ExportRow = Record<string, unknown>;

export function toCsv(rows: ExportRow[], columns?: string[]): string {
  const cols = columns ?? Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  const lines = [cols.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(cols.map((col) => csvEscape(row[col])).join(','));
  }
  return lines.join('\n') + '\n';
}

export function toJsonl(rows: ExportRow[]): string {
  return rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length > 0 ? '\n' : '');
}

export function serialiseExport(rows: ExportRow[], format: ExportFormat, columns?: string[], jsonDocument?: unknown): string {
  switch (format) {
    case 'csv':
      return toCsv(rows, columns);
    case 'jsonl':
      return toJsonl(rows);
    case 'json':
      return JSON.stringify(jsonDocument ?? rows, null, 2) + '\n';
  }
}

export function writeExportFile(filePath: string, contents: string): string {
  const absolute = resolve(filePath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, contents, 'utf8');
  return absolute;
}
