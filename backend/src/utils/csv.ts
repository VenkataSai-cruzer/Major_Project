export type CsvValue = string | number | boolean | null | undefined;

/** RFC-4180 CSV output with a UTF-8 BOM so spreadsheet tools read it correctly. */
export function toCsv(headers: string[], rows: CsvValue[][]): string {
  const escape = (value: CsvValue): string => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };

  const lines = [headers.map(escape).join(',')];
  for (const row of rows) lines.push(row.map(escape).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface CsvRow {
  line: number;
  values: string[];
}

export interface CsvTable {
  headers: string[];
  rows: CsvRow[];
  error?: string;
}

/**
 * Minimal RFC-4180-style CSV parser (quoted fields, escaped quotes, CRLF).
 * Avoids adding a dependency for a single controlled import format.
 */
export function parseCsv(text: string): CsvTable {
  const input = text.replace(/^\uFEFF/, '');
  const records: CsvRow[] = [];

  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;

  const finishRecord = () => {
    record.push(field);
    field = '';
    const isBlank = record.every((value) => value.trim() === '');
    if (!isBlank) records.push({ line: recordStartLine, values: record });
    record = [];
    recordStartLine = line;
  };

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];

    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === '\n') line += 1;
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      record.push(field);
      field = '';
    } else if (char === '\r') {
      // Ignore CR; LF ends the record.
    } else if (char === '\n') {
      line += 1;
      finishRecord();
    } else {
      field += char;
    }
  }

  if (inQuotes) return { headers: [], rows: [], error: 'CSV contains an unterminated quoted field.' };
  if (field.length > 0 || record.length > 0) finishRecord();
  if (records.length === 0) return { headers: [], rows: [], error: 'CSV file is empty.' };

  const headerRow = records.shift()!;
  const headers = headerRow.values.map((header) => header.trim().toLowerCase().replace(/\s+/g, ''));
  if (headers.some((header) => header === '')) {
    return { headers: [], rows: [], error: 'CSV contains an empty column header.' };
  }
  if (new Set(headers).size !== headers.length) {
    return { headers: [], rows: [], error: 'CSV contains duplicate column headers.' };
  }

  return { headers, rows: records };
}
