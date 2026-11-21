/**
 * Formula-injection safe CSV utilities (RFC 4180 + OWASP CSV Injection mitigation).
 * Prevents spreadsheet applications (Excel, Google Sheets, LibreOffice Calc) from
 * executing formulas when a cell starts with =, +, -, @, tab, or carriage return.
 */

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/;

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '""';
  }
  let text = String(value);
  if (FORMULA_TRIGGER_RE.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replaceAll('"', '""')}"`;
}

export function buildCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const bodyLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(","));
  return [headerLine, ...bodyLines].join("\r\n");
}

/**
 * RFC-4180 compliant CSV parser for product & order bulk imports.
 * Handles quoted commas, escaped quotes (""), BOM prefix, and CRLF/LF line endings.
 */
export function parseCsv(input: string): {
  headers: string[];
  rows: Array<Record<string, string>>;
} {
  const text = String(input || "").replace(/^\uFEFF/, "");
  if (!text.trim()) return { headers: [], rows: [] };

  const matrix: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim().length > 0)) {
    matrix.push(row);
  }

  if (!matrix.length) return { headers: [], rows: [] };
  const headers = matrix[0].map((h) => h.trim());
  const rows: Array<Record<string, string>> = [];

  for (let r = 1; r < matrix.length; r++) {
    const rawRow = matrix[r];
    if (!rawRow.some((c) => c.trim().length > 0)) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      obj[headers[c]] = (rawRow[c] ?? "").trim();
    }
    rows.push(obj);
  }

  return { headers, rows };
}
