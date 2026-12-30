import type { OutputFormat, QueryResult, ResultFormatters, SourceCatalog, SourceSummary } from './nouns.ts';

export const listSources = (catalog: SourceCatalog): readonly SourceSummary[] =>
  catalog.sources.map((source) => ({
    name: source.name,
    aliases: source.aliases,
    auth: source.auth,
    endpointCount: source.endpoints.length,
  }));

export const formatJson = (result: QueryResult<unknown>): string =>
  JSON.stringify({
    source: result.source,
    endpoint: result.endpoint,
    data: result.data,
    meta: result.meta,
  });

const isPlainRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringifyCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
};

const collectColumns = (rows: readonly Readonly<Record<string, unknown>>[]): readonly string[] => {
  const seen = new Set<string>();
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  return columns;
};

const escapeMarkdownCell = (text: string): string =>
  text
    .replace(/(\\*)\|/g, '$1$1\\|')
    .replaceAll('\r\n', '<br>')
    .replaceAll('\r', '<br>')
    .replaceAll('\n', '<br>');

const escapeCsvCell = (text: string): string => {
  if (/[,"\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
};

const formatMarkdownDefault = (result: QueryResult<unknown>): string => {
  if (Array.isArray(result.data)) {
    if (result.data.length === 0) return 'No results found.';
    const recordRows = result.data.filter(isPlainRecord);
    if (recordRows.length === result.data.length) {
      const columns = collectColumns(recordRows);
      if (columns.length > 0) {
        const header = `| ${columns.map(escapeMarkdownCell).join(' | ')} |`;
        const divider = `| ${columns.map(() => '---').join(' | ')} |`;
        const body = recordRows.map(
          (row) =>
            `| ${columns
              .map((col) => escapeMarkdownCell(stringifyCell(Object.hasOwn(row, col) ? row[col] : undefined)))
              .join(' | ')} |`,
        );
        return [header, divider, ...body].join('\n');
      }
    }
    const body = result.data.map((item) => `| ${escapeMarkdownCell(stringifyCell(item))} |`);
    return ['| value |', '| --- |', ...body].join('\n');
  }

  if (isPlainRecord(result.data)) {
    const record = result.data;
    const keys = Object.keys(record);
    if (keys.length === 0) return 'No results found.';
    const rows = keys.map(
      (key) => `| ${escapeMarkdownCell(key)} | ${escapeMarkdownCell(stringifyCell(record[key]))} |`,
    );
    return ['| Field | Value |', '| --- | --- |', ...rows].join('\n');
  }

  if (result.data === null || result.data === undefined) return 'No results found.';
  return escapeMarkdownCell(stringifyCell(result.data));
};

const formatCsvDefault = (result: QueryResult<unknown>): string => {
  if (Array.isArray(result.data)) {
    if (result.data.length === 0) return '';
    const recordRows = result.data.filter(isPlainRecord);
    if (recordRows.length === result.data.length) {
      const columns = collectColumns(recordRows);
      if (columns.length > 0) {
        const header = columns.map(escapeCsvCell).join(',');
        const body = recordRows.map((row) =>
          columns.map((col) => escapeCsvCell(stringifyCell(Object.hasOwn(row, col) ? row[col] : undefined))).join(','),
        );
        return [header, ...body].join('\n');
      }
    }
    return ['value', ...result.data.map((item) => escapeCsvCell(stringifyCell(item)))].join('\n');
  }

  if (isPlainRecord(result.data)) {
    const record = result.data;
    const keys = Object.keys(record);
    if (keys.length === 0) return '';
    const header = keys.map(escapeCsvCell).join(',');
    const row = keys.map((key) => escapeCsvCell(stringifyCell(record[key]))).join(',');
    return `${header}\n${row}`;
  }

  if (result.data === null || result.data === undefined) return '';
  return escapeCsvCell(stringifyCell(result.data));
};

const formatSummaryDefault = (result: QueryResult<unknown>): string => {
  const label = `${result.source}.${result.endpoint}`;
  if (Array.isArray(result.data)) {
    if (result.data.length === 0) return `${label}: 0 results`;
    const count = result.data.length;
    const noun = count === 1 ? 'result' : 'results';
    const totalSuffix = result.meta.totalCount !== undefined ? ` (total: ${result.meta.totalCount})` : '';
    const truncatedSuffix = result.meta.truncated ? ' [truncated]' : '';
    return `${label}: ${count} ${noun}${totalSuffix}${truncatedSuffix}`;
  }
  if (result.data === null || result.data === undefined) return `${label}: 0 results`;
  if (isPlainRecord(result.data) && Object.keys(result.data).length === 0) return `${label}: 0 results`;
  return `${label}: 1 result`;
};

export const formatResult = (
  result: QueryResult<unknown>,
  format: OutputFormat,
  formatters?: ResultFormatters,
): string => {
  switch (format) {
    case 'json':
      return formatJson(result);
    case 'markdown':
      if (Array.isArray(result.data) && result.data.length === 0) return 'No results found.';
      if (formatters?.markdown !== undefined) return formatters.markdown(result);
      return formatMarkdownDefault(result);
    case 'csv':
      if (Array.isArray(result.data) && result.data.length === 0) return '';
      if (formatters?.csv !== undefined) return formatters.csv(result);
      return formatCsvDefault(result);
    case 'summary':
      if (Array.isArray(result.data) && result.data.length === 0)
        return `${result.source}.${result.endpoint}: 0 results`;
      if (formatters?.summary !== undefined) return formatters.summary(result);
      return formatSummaryDefault(result);
    default:
      return format satisfies never;
  }
};
