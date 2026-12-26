// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure, client-safe bank statement parsers for CSV, OFX/QFX/QBO, ISO 20022
// camt.053, BAI2, and SWIFT MT940.
//
// Sign convention across every format:
//   positive = debit to the linked GL bank/cash/credit-card account
//              (bank deposit/inflow, or credit-card payment/refund)
//   negative = credit to the linked GL account
//              (bank withdrawal/check/fee, or credit-card charge)

import { CalendarDate, parseDate } from "@internationalized/date";
import { assertCurrencyDecimals } from "../accounting-currency";
import { round, SCALE } from "../precision";
import { currencies } from "../seed-data";

export const BANK_STATEMENT_FORMATS = [
  "CSV",
  "OFX",
  "CAMT053",
  "BAI2",
  "MT940",
  "API"
] as const;

export type BankStatementFormat = (typeof BANK_STATEMENT_FORMATS)[number];

export type ParsedBankStatementLine = {
  /** Calendar date YYYY-MM-DD */
  transactionDate: string;
  /** Settlement / value date YYYY-MM-DD when provided */
  valueDate: string | null;
  /** Signed amount normalized to Carbon GL debit/credit convention */
  amount: number;
  currencyCode: string;
  counterpartyName: string | null;
  memo: string | null;
  reference: string | null;
  checkNumber: string | null;
  /** Bank-supplied transaction identifier (FITID, AcctSvcrRef, etc.) */
  externalId: string | null;
  /** Deterministic SHA-256 deduplication key scoped per bank account */
  externalLineHash: string;
  rawPayload: Record<string, unknown>;
};

export type ParsedBankStatement = {
  format: BankStatementFormat;
  accountVerification: "full" | "last4" | "unverified";
  currencyCode: string | null;
  startDate: string | null;
  endDate: string | null;
  openingBalance: number | null;
  closingBalance: number | null;
  lines: ParsedBankStatementLine[];
  warnings: string[];
};

export type CsvDateFormat = "ISO" | "MDY" | "DMY";
export type CsvAmountSignConvention = "standard" | "inverted";

export type CsvColumnMapping = {
  dateColumn: string | number;
  valueDateColumn?: string | number | null;
  amountColumn?: string | number | null;
  debitColumn?: string | number | null;
  creditColumn?: string | number | null;
  descriptionColumn?: string | number | null;
  counterpartyColumn?: string | number | null;
  referenceColumn?: string | number | null;
  checkNumberColumn?: string | number | null;
  externalIdColumn?: string | number | null;
  currencyColumn?: string | number | null;
  accountNumberColumn?: string | number | null;
  dateFormat?: CsvDateFormat;
  /**
   * `"standard"`: positive = inflow/debit to GL, negative = outflow/credit to GL.
   * `"inverted"`: flips sign (common for credit-card CSV exports where charges are positive).
   */
  amountSignConvention?: CsvAmountSignConvention;
  /** Number of leading metadata rows to skip before the header row. */
  skipRows?: number;
  hasHeader?: boolean;
};

// -- Pure FIPS 180-4 SHA-256 (client-safe, zero Node crypto dependency) --

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const paddedLength = ((bytes.length + 9 + 63) >>> 6) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(paddedLength - 8, BigInt(bytes.length) * 8n, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanOptional(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

type StatementAccount = {
  accountNumber?: string;
  accountNumberLast4?: string | null;
  iban?: string | null;
};

type StatementOptions = StatementAccount & {
  defaultCurrencyCode?: string;
  currencyDecimals?: number;
};

function statementCurrency(actual?: string | null, expected?: string): string {
  const destination = cleanOptional(expected)?.toUpperCase();
  const code = cleanOptional(actual)?.toUpperCase() ?? destination;
  if (
    !code ||
    !/^[A-Z]{3}$/.test(code) ||
    (destination && destination !== code)
  ) {
    throw new Error("Missing or conflicting bank statement currency");
  }
  return code;
}

function checkAccount(
  actual: string | null | undefined,
  expected: StatementAccount = {}
): ParsedBankStatement["accountVerification"] {
  const normalize = (value?: string | null) =>
    (value ?? "").replace(/\s+/g, "").toUpperCase();
  const number = normalize(actual);
  const iban = normalize(expected.iban);
  // A domestic account number may differ from the IBAN. Only compare like
  // identifiers, and never let a matching suffix override a full mismatch.
  const masked = /[*•]|^XX|X{4}\d{4}$/.test(number);
  const compareIban =
    iban &&
    (number === iban ||
      (!masked && /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(number)));
  const last4 = expected.accountNumberLast4 ?? (masked ? iban.slice(-4) : null);
  const compareLast4 = last4 && /\d{4}$/.test(number);
  if (
    (expected.accountNumber && number !== normalize(expected.accountNumber)) ||
    (compareIban && number !== iban) ||
    (compareLast4 && number.slice(-4) !== last4)
  ) {
    throw new Error(
      "The statement does not identify the selected bank account"
    );
  }
  if (expected.accountNumber || compareIban) return "full";
  return compareLast4 ? "last4" : "unverified";
}

function requireSingleAccount(multiple: boolean) {
  if (multiple)
    throw new Error(
      "Split multiple statements or bank accounts before importing"
    );
}

function bankReference(value: string | null | undefined) {
  const ref = cleanOptional(value);
  return ref && !/^(NONREF|NOTPROVIDED|N\/A)$/i.test(ref) ? ref : null;
}

type LineIdentity = {
  transactionDate: string;
  amount: number;
  currencyCode: string;
  externalId?: string | null;
  checkNumber?: string | null;
  reference?: string | null;
  counterpartyName?: string | null;
  memo?: string | null;
  occurrenceIndex?: number;
};

function lineContent(line: LineIdentity): string {
  return JSON.stringify([
    line.transactionDate,
    line.amount,
    line.currencyCode.trim().toUpperCase(),
    normalizeText(bankReference(line.checkNumber)),
    normalizeText(bankReference(line.reference)),
    normalizeText(line.counterpartyName),
    normalizeText(line.memo)
  ]);
}

/**
 * A stable transaction ID identifies corrections on the same bank account.
 * Compare persisted contents before treating a repeated key as a replay.
 * Without an ID, occurrence numbers distinguish identical fees in a file.
 */
export function computeExternalLineHash(input: LineIdentity): string {
  const id = bankReference(input.externalId);
  return id
    ? sha256Hex(`v2|id|${id}`)
    : sha256Hex(`v2|line|${lineContent(input)}|${input.occurrenceIndex ?? 0}`);
}

// -- Calendar date parsing via @internationalized/date (never JS Date) --

function toValidCalendarDate(
  year: number,
  month: number,
  day: number
): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > 2999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const candidate = new CalendarDate(year, month, day);
  if (
    candidate.year !== year ||
    candidate.month !== month ||
    candidate.day !== day
  ) {
    return null;
  }
  return candidate.toString();
}

function expandTwoDigitYear(yy: number): number {
  return yy >= 70 ? 1900 + yy : 2000 + yy;
}

export function parseStatementDate(
  raw: string | null | undefined,
  format: CsvDateFormat = "ISO"
): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;

  // ISO YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss...
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(trimmed);
  if (isoMatch) {
    return toValidCalendarDate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3])
    );
  }

  // Compact YYYYMMDD (including OFX YYYYMMDDHHMMSS[-5:EST])
  const compact8 =
    /^(\d{4})(\d{2})(\d{2})(?:\d{4,6})?(?:\.\d+)?(?:\[.*\])?$/.exec(trimmed);
  if (compact8) {
    return toValidCalendarDate(
      Number(compact8[1]),
      Number(compact8[2]),
      Number(compact8[3])
    );
  }

  // Compact YYMMDD (BAI2 / MT940)
  const compact6 = /^(\d{2})(\d{2})(\d{2})$/.exec(trimmed);
  if (compact6) {
    return toValidCalendarDate(
      expandTwoDigitYear(Number(compact6[1])),
      Number(compact6[2]),
      Number(compact6[3])
    );
  }

  // Slash or dash delimited: YYYY/MM/DD, MM/DD/YYYY, DD/MM/YYYY
  const delimited = /^(\d{1,4})[/-](\d{1,2})[/-](\d{1,4})$/.exec(trimmed);
  if (delimited) {
    const a = Number(delimited[1]);
    const b = Number(delimited[2]);
    const c = Number(delimited[3]);
    if (delimited[1]!.length === 4) {
      return toValidCalendarDate(a, b, c);
    }
    const year = delimited[3]!.length === 2 ? expandTwoDigitYear(c) : c;
    if (format === "DMY") {
      return toValidCalendarDate(year, b, a);
    }
    return toValidCalendarDate(year, a, b);
  }

  return null;
}

// A symbol can corroborate a bank's configured denomination, never select it.
// For other currencies require a bare amount or the exact ISO code.
const currenciesBySymbol = new Map<string, readonly string[]>([
  ["$", ["USD", "CAD", "AUD", "NZD", "HKD", "SGD", "MXN"]],
  ["€", ["EUR"]],
  ["£", ["GBP"]],
  ["¥", ["JPY", "CNY"]],
  ["₹", ["INR"]]
]);

/** Parse unambiguous amounts without losing non-USD minor units. */
export function parseStatementAmount(
  raw: string | null | undefined,
  currencyDecimals = SCALE,
  currencyCode?: string
): number | null {
  assertCurrencyDecimals(currencyDecimals);
  let value = raw?.trim();
  if (!value) return null;
  let negative = false;
  if (value.startsWith("(") && value.endsWith(")")) {
    negative = true;
    value = value.slice(1, -1).trim();
  } else if (value.endsWith("-")) {
    negative = true;
    value = value.slice(0, -1).trim();
  } else if (/^[+-]/.test(value)) {
    negative = value.startsWith("-");
    value = value.slice(1).trim();
  }

  // Allow currency labels only at the edges. Never strip an unknown sign or
  // letters inside the amount (for example, "100 DR" or "12x34").
  const label = /^([A-Z]{3}|[$€£¥₹])\s*|\s*([A-Z]{3}|[$€£¥₹])$/.exec(value);
  if (label) {
    const token = label[1] ?? label[2]!;
    if (token.length === 3) {
      if (
        currencyCode
          ? token !== currencyCode
          : !currencies.some(({ code }) => code === token)
      )
        return null;
    } else if (
      currencyCode &&
      !currenciesBySymbol.get(token)?.includes(currencyCode)
    ) {
      return null;
    }
    value = value.replace(label[0], "");
  }

  if (
    /^\d{1,3}(?:,\d{3})+\.\d+$/.test(value) ||
    /^\d{1,3}(?:,\d{3}){2,}$/.test(value)
  ) {
    value = value.replace(/,/g, "");
  } else if (/^\d{1,3}(?:\.\d{3})+,\d+$/.test(value)) {
    value = value.replace(/\./g, "").replace(",", ".");
  } else if (/^\d+,\d+$/.test(value)) {
    // A single comma followed by three digits could denote a thousands group.
    if (/^\d{1,3},\d{3}$/.test(value)) return null;
    value = value.replace(",", ".");
  }
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
  const parsed = Number(value);
  if (
    !Number.isSafeInteger(Number(value.replace(".", ""))) ||
    round(parsed, currencyDecimals) !== parsed
  )
    return null;
  return negative && parsed !== 0 ? -parsed : parsed;
}

function finalizeLines(
  rawLines: Omit<ParsedBankStatementLine, "externalLineHash">[]
): ParsedBankStatementLine[] {
  const contentsById = new Map<string, string>();
  const occurrences = new Map<string, number>();
  const lines: ParsedBankStatementLine[] = [];
  for (const line of rawLines) {
    const externalId = bankReference(line.externalId);
    const content = lineContent(line);
    let occurrenceIndex = 0;
    if (externalId) {
      const previous = contentsById.get(externalId);
      if (previous === content) continue;
      if (previous !== undefined)
        throw new Error("Conflicting transactions share the same bank ID");
      contentsById.set(externalId, content);
    } else {
      occurrenceIndex = occurrences.get(content) ?? 0;
      occurrences.set(content, occurrenceIndex + 1);
    }
    lines.push({
      ...line,
      externalId,
      reference: bankReference(line.reference),
      checkNumber: bankReference(line.checkNumber),
      externalLineHash: computeExternalLineHash({ ...line, occurrenceIndex })
    });
  }
  return lines;
}

function computeDateSpan(lines: readonly ParsedBankStatementLine[]): {
  startDate: string | null;
  endDate: string | null;
} {
  if (lines.length === 0) return { startDate: null, endDate: null };
  let start = lines[0]!.transactionDate;
  let end = lines[0]!.transactionDate;
  for (const line of lines) {
    if (line.transactionDate < start) start = line.transactionDate;
    if (line.transactionDate > end) end = line.transactionDate;
  }
  return { startDate: start, endDate: end };
}

// -- 1. CSV Parser (RFC 4180) --

function splitCsvRows(content: string): string[][] {
  const cleaned = content.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          if (cleaned[i + 1] && !/[,\r\n]/.test(cleaned[i + 1]!)) {
            throw new Error("Unexpected data after a quoted CSV field");
          }
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (field) throw new Error("Unexpected quote inside a CSV field");
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (cleaned[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error("Unclosed quoted CSV field");
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function resolveColumnIndex(
  column: string | number | null | undefined,
  headers: readonly string[]
): number {
  if (column === null || column === undefined) return -1;
  if (typeof column === "number") return column;
  const target = normalizeText(column);
  const index = headers.indexOf(target);
  if (index !== headers.lastIndexOf(target)) {
    throw new Error(`Duplicate CSV column "${column}"`);
  }
  return index;
}

export function parseCsvStatement(
  content: string,
  options: StatementAccount & {
    currencyCode: string;
    currencyDecimals?: number;
    mapping: CsvColumnMapping;
  }
): ParsedBankStatement {
  const warnings: string[] = [];
  const allRows = splitCsvRows(content);
  const skipRows = options.mapping.skipRows ?? 0;
  const rows = allRows.slice(skipRows);
  const hasHeader = options.mapping.hasHeader ?? true;

  if (rows.length === 0) {
    return {
      format: "CSV",
      accountVerification: "unverified",
      currencyCode: options.currencyCode.toUpperCase(),
      startDate: null,
      endDate: null,
      openingBalance: null,
      closingBalance: null,
      lines: [],
      warnings: ["CSV statement contains no data rows"]
    };
  }

  const headers = hasHeader ? rows[0]! : [];
  const normalizedHeaders = headers.map(normalizeText);
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const col = (spec: string | number | null | undefined) => {
    if (spec === null || spec === undefined) return -1;
    const index = resolveColumnIndex(spec, normalizedHeaders);
    if (!Number.isSafeInteger(index) || index < 0 || index >= rows[0]!.length) {
      throw new Error(`CSV column "${spec}" was not found`);
    }
    return index;
  };

  const dateIdx = col(options.mapping.dateColumn);
  const valueDateIdx = col(options.mapping.valueDateColumn);
  const amountIdx = col(options.mapping.amountColumn);
  const debitIdx = col(options.mapping.debitColumn);
  const creditIdx = col(options.mapping.creditColumn);
  if (amountIdx < 0 && debitIdx < 0 && creditIdx < 0) {
    throw new Error(
      "CSV mapping must specify either amountColumn or debitColumn/creditColumn"
    );
  }

  const descIdx = col(options.mapping.descriptionColumn);
  const counterpartyIdx = col(options.mapping.counterpartyColumn);
  const referenceIdx = col(options.mapping.referenceColumn);
  const checkIdx = col(options.mapping.checkNumberColumn);
  const externalIdIdx = col(options.mapping.externalIdColumn);
  const currencyIdx = col(options.mapping.currencyColumn);
  const accountIdx = col(options.mapping.accountNumberColumn);
  if (options.accountNumber && accountIdx < 0) {
    throw new Error("Map the CSV account number to verify the destination");
  }

  const dateFormat = options.mapping.dateFormat ?? "MDY";
  const signMultiplier =
    options.mapping.amountSignConvention === "inverted" ? -1 : 1;
  const defaultCurrency = statementCurrency(options.currencyCode);
  const account = accountIdx >= 0 ? dataRows[0]?.[accountIdx] : undefined;
  const accountVerification = checkAccount(account, options);

  const rawLines: Omit<ParsedBankStatementLine, "externalLineHash">[] = [];
  for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex++) {
    const cells = dataRows[rowIndex]!;
    const rowNumber = rowIndex + (hasHeader ? 2 : 1) + skipRows;
    if (cells.length !== rows[0]!.length) {
      throw new Error(
        `CSV row ${rowNumber} has an unexpected number of columns`
      );
    }
    if (accountIdx >= 0) {
      if (!account?.trim()) throw new Error("Missing CSV account number");
      checkAccount(cells[accountIdx], { accountNumber: account });
    }
    const currencyCode = statementCurrency(cells[currencyIdx], defaultCurrency);
    const rawDate = cells[dateIdx] ?? "";
    const transactionDate = parseStatementDate(rawDate, dateFormat);
    if (!transactionDate) {
      warnings.push(`Row ${rowNumber}: skipped invalid date "${rawDate}"`);
      continue;
    }

    const parseAmount = (index: number) =>
      parseStatementAmount(
        cells[index],
        options.currencyDecimals,
        defaultCurrency
      );
    let amount: number | null = null;
    if (amountIdx >= 0) {
      amount = parseAmount(amountIdx);
    } else {
      const debit = parseAmount(debitIdx);
      const credit = parseAmount(creditIdx);
      const invalid =
        (cells[debitIdx]?.trim() && debit === null) ||
        (cells[creditIdx]?.trim() && credit === null);
      if (
        !invalid &&
        (debit !== null || credit !== null) &&
        !(debit && credit)
      ) {
        amount = Math.abs(credit ?? 0) - Math.abs(debit ?? 0);
      }
    }
    if (amount !== null) amount *= signMultiplier;

    if (amount === null) {
      warnings.push(`Row ${rowNumber}: skipped missing or invalid amount`);
      continue;
    }

    const valueDate =
      valueDateIdx >= 0
        ? parseStatementDate(cells[valueDateIdx], dateFormat)
        : null;
    const rawPayload: Record<string, unknown> = {};
    for (let i = 0; i < cells.length; i++) {
      rawPayload[headers[i] || `col_${i}`] = cells[i];
    }

    rawLines.push({
      transactionDate,
      valueDate,
      amount: Object.is(amount, -0) ? 0 : amount,
      currencyCode,
      counterpartyName: cleanOptional(
        counterpartyIdx >= 0 ? cells[counterpartyIdx] : null
      ),
      memo: cleanOptional(descIdx >= 0 ? cells[descIdx] : null),
      reference: cleanOptional(referenceIdx >= 0 ? cells[referenceIdx] : null),
      checkNumber: cleanOptional(checkIdx >= 0 ? cells[checkIdx] : null),
      externalId: cleanOptional(
        externalIdIdx >= 0 ? cells[externalIdIdx] : null
      ),
      rawPayload
    });
  }

  const lines = finalizeLines(rawLines);
  const { startDate, endDate } = computeDateSpan(lines);
  return {
    format: "CSV",
    accountVerification,
    currencyCode: defaultCurrency,
    startDate,
    endDate,
    openingBalance: null,
    closingBalance: null,
    lines,
    warnings
  };
}

// -- 2. OFX / QFX / QBO Parser (SGML v1 & XML v2) --

function extractOfxTag(block: string, tag: string): string | null {
  const xmlRegex = new RegExp(`<${tag}>([^<]*)</${tag}>`, "i");
  const xmlMatch = xmlRegex.exec(block);
  if (xmlMatch) return decodeXmlEntities(xmlMatch[1]!.trim());

  const sgmlRegex = new RegExp(`<${tag}>([^<\\r\\n]*)`, "i");
  const sgmlMatch = sgmlRegex.exec(block);
  if (sgmlMatch) return decodeXmlEntities(sgmlMatch[1]!.trim());
  return null;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function parseOfxStatement(
  content: string,
  options?: StatementOptions & { invertSign?: boolean }
): ParsedBankStatement {
  const warnings: string[] = [];
  requireSingleAccount(
    (content.match(/<(?:CC)?STMTRS>/gi)?.length ?? 0) > 1 ||
      (content.match(/<(?:BANK|CC)ACCTFROM>/gi)?.length ?? 0) > 1 ||
      (content.match(/<BANKTRANLIST>/gi)?.length ?? 0) > 1 ||
      (content.match(/<CURDEF>/gi)?.length ?? 0) > 1
  );
  if (/<CORRECT(?:FITID|ACTION)>/i.test(content)) {
    throw new Error("Review OFX corrections before importing the statement");
  }
  const accountVerification = checkAccount(
    extractOfxTag(content.split(/<BANKTRANLIST>/i)[0]!, "ACCTID"),
    options
  );
  const currencyCode = statementCurrency(
    extractOfxTag(content, "CURDEF"),
    options?.defaultCurrencyCode
  );
  const signMultiplier = options?.invertSign ? -1 : 1;

  const dtStart = parseStatementDate(extractOfxTag(content, "DTSTART"));
  const dtEnd = parseStatementDate(extractOfxTag(content, "DTEND"));
  const ledgerBlock =
    /<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>|<\/CCSTMTRS>|$)/i.exec(
      content
    )?.[1];
  const rawClosing = ledgerBlock
    ? parseStatementAmount(
        extractOfxTag(ledgerBlock, "BALAMT"),
        options?.currencyDecimals
      )
    : null;
  if (ledgerBlock && rawClosing === null)
    throw new Error("Invalid OFX ledger balance");
  const closingBalance =
    rawClosing !== null ? rawClosing * signMultiplier : null;

  const rawLines: Omit<ParsedBankStatementLine, "externalLineHash">[] = [];
  const trnRegex =
    /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi;
  let match: RegExpExecArray | null;
  while ((match = trnRegex.exec(content)) !== null) {
    const block = match[1]!;
    const rawDate = extractOfxTag(block, "DTPOSTED");
    const transactionDate = parseStatementDate(rawDate);
    const rawAmount = parseStatementAmount(
      extractOfxTag(block, "TRNAMT"),
      options?.currencyDecimals
    );
    const currencyBlock = /<CURRENCY>([\s\S]*?)<\/CURRENCY>/i.exec(block)?.[1];
    if (currencyBlock)
      statementCurrency(extractOfxTag(currencyBlock, "CURSYM"), currencyCode);
    if (!transactionDate || rawAmount === null) {
      warnings.push("Skipped OFX <STMTTRN> with missing date or amount");
      continue;
    }

    const amount = rawAmount * signMultiplier;
    const valueDate = parseStatementDate(extractOfxTag(block, "DTUSER"));
    const fitId = cleanOptional(extractOfxTag(block, "FITID"));
    const name = cleanOptional(extractOfxTag(block, "NAME"));
    const memo = cleanOptional(extractOfxTag(block, "MEMO"));
    const checkNumber = cleanOptional(extractOfxTag(block, "CHECKNUM"));
    const reference = cleanOptional(extractOfxTag(block, "REFNUM"));
    const trnType = cleanOptional(extractOfxTag(block, "TRNTYPE"));

    rawLines.push({
      transactionDate,
      valueDate,
      amount: Object.is(amount, -0) ? 0 : amount,
      currencyCode,
      counterpartyName: name,
      memo: memo ?? name,
      reference,
      checkNumber,
      externalId: fitId,
      rawPayload: {
        trnType,
        fitId,
        dtPosted: rawDate,
        name,
        memo,
        checkNumber,
        reference
      }
    });
  }

  const lines = finalizeLines(rawLines);
  const span = computeDateSpan(lines);
  return {
    format: "OFX",
    accountVerification,
    currencyCode,
    startDate: dtStart ?? span.startDate,
    endDate: dtEnd ?? span.endDate,
    openingBalance: null,
    closingBalance,
    lines,
    warnings
  };
}

// -- 3. ISO 20022 camt.053 XML Parser --

function extractXmlBlocks(xml: string, localTag: string): string[] {
  const regex = new RegExp(
    `<(?:[A-Za-z0-9_-]+:)?${localTag}\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${localTag}>`,
    "g"
  );
  const blocks: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(xml)) !== null) {
    blocks.push(m[1]!);
  }
  return blocks;
}

function extractXmlTagWithAttrs(
  xml: string,
  localTag: string
): { attrs: string; value: string } | null {
  const regex = new RegExp(
    `<(?:[A-Za-z0-9_-]+:)?${localTag}\\b([^>]*)>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${localTag}>`
  );
  const m = regex.exec(xml);
  if (!m) return null;
  return { attrs: m[1] ?? "", value: decodeXmlEntities(m[2]!.trim()) };
}

function extractXmlText(xml: string, localTag: string): string | null {
  const found = extractXmlTagWithAttrs(xml, localTag);
  return found ? cleanOptional(found.value) : null;
}

function camtSignedAmount(amount: number, indicator: string | null): number {
  const direction = indicator?.toUpperCase();
  if (amount < 0 || (direction !== "DBIT" && direction !== "CRDT")) {
    throw new Error("Invalid camt.053 debit or credit amount");
  }
  return direction === "DBIT" && amount !== 0 ? -amount : amount;
}

function camtCurrency(attributes?: string) {
  return attributes && /\bCcy\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1];
}

export function parseCamt053Statement(
  content: string,
  options?: StatementOptions
): ParsedBankStatement {
  const warnings: string[] = [];
  const accounts = extractXmlBlocks(content, "Acct");
  requireSingleAccount(
    accounts.length > 1 || extractXmlBlocks(content, "Stmt").length > 1
  );
  const acctBlock = accounts[0] ?? "";
  const accountNumber =
    extractXmlText(acctBlock, "IBAN") ??
    extractXmlText(extractXmlBlocks(acctBlock, "Othr")[0] ?? "", "Id");
  const accountVerification = checkAccount(accountNumber, options);
  const defaultCurrency = statementCurrency(
    extractXmlText(acctBlock, "Ccy") ??
      camtCurrency(extractXmlTagWithAttrs(content, "Amt")?.attrs),
    options?.defaultCurrencyCode
  );

  let openingBalance: number | null = null;
  let closingBalance: number | null = null;
  for (const balBlock of extractXmlBlocks(content, "Bal")) {
    const code = extractXmlText(balBlock, "Cd")?.toUpperCase();
    // Available funds (CLAV) can differ from the booked closing balance.
    if (code !== "OPBD" && code !== "PRCD" && code !== "CLBD") continue;
    const amtTag = extractXmlTagWithAttrs(balBlock, "Amt");
    statementCurrency(camtCurrency(amtTag?.attrs), defaultCurrency);
    const amt = parseStatementAmount(amtTag?.value, options?.currencyDecimals);
    const ind = extractXmlText(balBlock, "CdtDbtInd");
    if (amt === null) throw new Error("Invalid camt.053 booked balance");
    if (code === "OPBD" || (code === "PRCD" && openingBalance === null)) {
      openingBalance = camtSignedAmount(amt, ind);
    } else if (code === "CLBD") {
      requireSingleAccount(closingBalance !== null);
      closingBalance = camtSignedAmount(amt, ind);
    }
  }

  const rawLines: Omit<ParsedBankStatementLine, "externalLineHash">[] = [];
  for (const ntry of extractXmlBlocks(content, "Ntry")) {
    // Older camt versions use Sts directly, newer ones nest Sts/Cd.
    const status = extractXmlText(ntry, "Sts");
    if (status && (extractXmlText(status, "Cd") ?? status) !== "BOOK") {
      throw new Error("Import only booked camt.053 entries.");
    }
    const amtTag = extractXmlTagWithAttrs(ntry, "Amt");
    const rawAmount = parseStatementAmount(
      amtTag?.value,
      options?.currencyDecimals
    );
    const currencyCode = statementCurrency(
      camtCurrency(amtTag?.attrs),
      defaultCurrency
    );
    const cdtDbtInd = extractXmlText(ntry, "CdtDbtInd");

    const bookgBlock = extractXmlBlocks(ntry, "BookgDt")[0] ?? "";
    const valBlock = extractXmlBlocks(ntry, "ValDt")[0] ?? "";
    const transactionDate =
      parseStatementDate(
        extractXmlText(bookgBlock, "Dt") ?? extractXmlText(bookgBlock, "DtTm")
      ) ??
      parseStatementDate(
        extractXmlText(valBlock, "Dt") ?? extractXmlText(valBlock, "DtTm")
      );
    const valueDate = parseStatementDate(
      extractXmlText(valBlock, "Dt") ?? extractXmlText(valBlock, "DtTm")
    );

    if (!transactionDate || rawAmount === null) {
      warnings.push("Skipped camt.053 <Ntry> with missing date or amount");
      continue;
    }

    const amount = camtSignedAmount(rawAmount, cdtDbtInd);
    const acctSvcrRef = bankReference(extractXmlText(ntry, "AcctSvcrRef"));
    const ntryRef = bankReference(extractXmlText(ntry, "NtryRef"));
    const txBlock = extractXmlBlocks(ntry, "TxDtls")[0] ?? ntry;
    const endToEndId = extractXmlText(txBlock, "EndToEndId");
    const checkNumber = extractXmlText(txBlock, "ChqNb");
    const ustrd = extractXmlBlocks(txBlock, "Ustrd")
      .map((s) => decodeXmlEntities(s.trim()))
      .filter(Boolean)
      .join(" ");
    const addtlInfo = extractXmlText(ntry, "AddtlNtryInf");

    const rltdPties = extractXmlBlocks(txBlock, "RltdPties")[0] ?? "";
    const partyBlock =
      cdtDbtInd?.toUpperCase() === "CRDT"
        ? (extractXmlBlocks(rltdPties, "Dbtr")[0] ??
          extractXmlBlocks(rltdPties, "Cdtr")[0] ??
          "")
        : (extractXmlBlocks(rltdPties, "Cdtr")[0] ??
          extractXmlBlocks(rltdPties, "Dbtr")[0] ??
          "");
    const counterpartyName = extractXmlText(partyBlock, "Nm");

    const reference =
      cleanOptional(
        endToEndId && endToEndId !== "NOTPROVIDED" ? endToEndId : null
      ) ??
      ntryRef ??
      acctSvcrRef;

    rawLines.push({
      transactionDate,
      valueDate,
      amount,
      currencyCode,
      counterpartyName,
      memo: cleanOptional(ustrd) ?? addtlInfo,
      reference,
      checkNumber,
      externalId: acctSvcrRef ?? ntryRef,
      rawPayload: {
        cdtDbtInd,
        acctSvcrRef,
        ntryRef,
        endToEndId,
        checkNumber,
        counterpartyName,
        memo: cleanOptional(ustrd) ?? addtlInfo
      }
    });
  }

  const lines = finalizeLines(rawLines);
  const span = computeDateSpan(lines);
  return {
    format: "CAMT053",
    accountVerification,
    currencyCode: defaultCurrency,
    startDate: span.startDate,
    endDate: span.endDate,
    openingBalance,
    closingBalance,
    lines,
    warnings
  };
}

// -- 4. BAI2 Parser --

function bai2Amount(
  raw: string | undefined,
  impliedDecimals: number
): number | null {
  const trimmed = (raw ?? "").trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return null;
  return round(parsed / 10 ** impliedDecimals, impliedDecimals);
}

function stripBai2TrailingSlash(record: string): string {
  return record.endsWith("/") ? record.slice(0, -1) : record;
}

export function parseBai2Statement(
  content: string,
  options?: StatementOptions & { impliedDecimals?: number }
): ParsedBankStatement {
  const warnings: string[] = [];
  let asOfDate: string | null = null;
  let openingBalance: number | null = null;
  let closingBalance: number | null = null;

  // Combine 88 continuation lines onto their preceding logical record
  const rawRecords = content
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  type LogicalRecord = {
    code: string;
    fields: string[];
    continuations: string[];
  };
  const logical: LogicalRecord[] = [];
  for (const line of rawRecords) {
    const clean = stripBai2TrailingSlash(line);
    const commaIdx = clean.indexOf(",");
    const code = commaIdx >= 0 ? clean.slice(0, commaIdx) : clean;
    const rest = commaIdx >= 0 ? clean.slice(commaIdx + 1) : "";
    if (code === "88" && logical.length > 0) {
      logical[logical.length - 1]!.continuations.push(rest);
    } else {
      logical.push({
        code,
        fields: [code, ...rest.split(",")],
        continuations: []
      });
    }
  }

  const groups = logical.filter((rec) => rec.code === "02");
  const accounts = logical.filter((rec) => rec.code === "03");
  requireSingleAccount(groups.length > 1 || accounts.length > 1);
  const accountVerification = checkAccount(accounts[0]?.fields[1], options);
  const currencyCode = statementCurrency(
    cleanOptional(accounts[0]?.fields[2]) ?? groups[0]?.fields[6],
    options?.defaultCurrencyCode
  );
  const impliedDecimals =
    options?.impliedDecimals ??
    options?.currencyDecimals ??
    currencies.find((currency) => currency.code === currencyCode)
      ?.decimalPlaces;
  if (impliedDecimals === undefined || impliedDecimals > SCALE)
    throw new Error("Invalid BAI2 implied decimals");
  assertCurrencyDecimals(impliedDecimals);

  const rawLines: Omit<ParsedBankStatementLine, "externalLineHash">[] = [];
  for (const rec of logical) {
    if (rec.code === "02") {
      // 02,receiver,originator,groupStatus,asOfDate(YYMMDD),asOfTime,currencyCode,...
      asOfDate = parseStatementDate(rec.fields[4]) ?? asOfDate;
    } else if (rec.code === "03") {
      // 03,accountNumber,currencyCode,typeCode,amount,itemCount,fundsType,...
      const summaryFields = [
        ...rec.fields.slice(3),
        ...rec.continuations.flatMap((c) => c.split(","))
      ];
      // Walk summary quadruples (typeCode, amount, itemCount, fundsType)
      for (let i = 0; i + 1 < summaryFields.length; i += 4) {
        const typeCode = summaryFields[i]?.trim();
        const amt = bai2Amount(summaryFields[i + 1], impliedDecimals);
        if (amt === null) continue;
        if (typeCode === "010") openingBalance = amt;
        if (typeCode === "015") closingBalance = amt;
      }
    } else if (rec.code === "16") {
      // 16,typeCode,amount,fundsType,[funds fields...],bankRef,customerRef,text
      const typeCodeNum = Number(rec.fields[1]);
      const baseAmount = bai2Amount(rec.fields[2], impliedDecimals);
      if (
        !Number.isInteger(typeCodeNum) ||
        typeCodeNum < 100 ||
        typeCodeNum >= 700 ||
        baseAmount === null ||
        baseAmount < 0
      ) {
        warnings.push(`Skipped invalid BAI2 16 record`);
        continue;
      }
      if (!asOfDate) {
        warnings.push("Skipped BAI2 16 record with no preceding 02 as-of date");
        continue;
      }

      // Advance past variable-length funds type fields
      const fundsType = (rec.fields[3] ?? "").trim().toUpperCase();
      let idx = 4;
      if (fundsType === "S") idx += 3;
      else if (fundsType === "V") idx += 2;
      else if (fundsType === "D") {
        const distCount = Number(rec.fields[idx] ?? 0);
        idx += 1 + (Number.isFinite(distCount) ? distCount * 2 : 0);
      }

      const bankRef = bankReference(rec.fields[idx]);
      const customerRef = bankReference(rec.fields[idx + 1]);
      const inlineText = rec.fields.slice(idx + 2).join(",");
      const fullMemo = cleanOptional(
        [inlineText, ...rec.continuations].filter(Boolean).join(" ")
      );

      // BAI2 type codes: 100-399 are credits (inflows +), 400-699 are debits (outflows -)
      const isDebit = typeCodeNum >= 400 && typeCodeNum < 700;
      const signed = isDebit ? -Math.abs(baseAmount) : Math.abs(baseAmount);
      const checkNumber =
        typeCodeNum === 475 || typeCodeNum === 395
          ? (customerRef ?? bankRef)
          : null;

      rawLines.push({
        transactionDate: asOfDate,
        valueDate: asOfDate,
        amount: Object.is(signed, -0) ? 0 : signed,
        currencyCode,
        counterpartyName: null,
        memo: fullMemo,
        reference: customerRef ?? bankRef,
        checkNumber,
        externalId: bankRef,
        rawPayload: {
          typeCode: rec.fields[1],
          fundsType,
          bankRef,
          customerRef,
          memo: fullMemo
        }
      });
    }
  }

  const lines = finalizeLines(rawLines);
  const span = computeDateSpan(lines);
  return {
    format: "BAI2",
    accountVerification,
    currencyCode,
    startDate: span.startDate ?? asOfDate,
    endDate: span.endDate ?? asOfDate,
    openingBalance,
    closingBalance,
    lines,
    warnings
  };
}

// -- 5. SWIFT MT940 Parser --

function parseMt940BalanceTag(
  body: string,
  currencyDecimals?: number
): {
  balance: number;
  date: string | null;
  currencyCode: string;
} | null {
  const m = /^([CD])(\d{6})([A-Z]{3})([0-9,]+)$/.exec(body.trim());
  if (!m) return null;
  const amount = parseStatementAmount(
    m[4]!.replace(",", "."),
    currencyDecimals
  );
  if (amount === null) return null;
  const signed = m[1] === "D" ? -Math.abs(amount) : Math.abs(amount);
  return {
    balance: Object.is(signed, -0) ? 0 : signed,
    date: parseStatementDate(m[2]),
    currencyCode: m[3]!
  };
}

function parseMt940Subfields(text: string): {
  counterpartyName: string | null;
  memo: string | null;
} {
  if (!text.includes("?")) {
    return { counterpartyName: null, memo: cleanOptional(text) };
  }
  const fields = new Map<string, string>();
  const matches = text.matchAll(/\?(\d{2})([^?]*)/g);
  for (const m of matches) {
    fields.set(m[1]!, (m[2] ?? "").trim());
  }
  const counterparty = cleanOptional(
    [fields.get("32"), fields.get("33")].filter(Boolean).join(" ")
  );
  const memoParts: string[] = [];
  for (let code = 20; code <= 29; code++) {
    const val = fields.get(String(code));
    if (val) memoParts.push(val);
  }
  return {
    counterpartyName: counterparty,
    memo: cleanOptional(memoParts.join(" ")) ?? cleanOptional(text)
  };
}

export function parseMt940Statement(
  content: string,
  options?: StatementOptions
): ParsedBankStatement {
  const warnings: string[] = [];

  // Tokenize SWIFT tags (:XX: or :XXY:) preserving multi-line bodies
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const tagRegex = /^:(\d{2}[A-Z]?):(.*)$/;
  const tags: { tag: string; body: string }[] = [];
  for (const line of normalized.split("\n")) {
    if (line.trim() === "-") continue;
    const m = tagRegex.exec(line);
    if (m) {
      tags.push({ tag: m[1]!, body: m[2]! });
    } else if (tags.length > 0) {
      tags[tags.length - 1]!.body += `\n${line}`;
    }
  }

  const accounts = tags.filter(({ tag }) => tag === "25");
  requireSingleAccount(accounts.length > 1);
  const accountVerification = checkAccount(accounts[0]?.body, options);
  const balance = (code: string) => {
    const matches = tags.filter(
      ({ tag }) => tag === code + "F" || tag === code + "M"
    );
    requireSingleAccount(matches.length > 1);
    if (!matches[0]) return null;
    const parsed = parseMt940BalanceTag(
      matches[0].body,
      options?.currencyDecimals
    );
    if (!parsed) throw new Error("Invalid MT940 balance");
    return parsed;
  };
  const opening = balance("60");
  const closing = balance("62");
  const currencyCode = statementCurrency(
    opening?.currencyCode ?? closing?.currencyCode,
    options?.defaultCurrencyCode
  );
  statementCurrency(closing?.currencyCode, currencyCode);
  const rawLines: Omit<ParsedBankStatementLine, "externalLineHash">[] = [];
  for (let i = 0; i < tags.length; i++) {
    const current = tags[i]!;
    if (current.tag === "61") {
      const firstLine = current.body.split("\n")[0]!.trim();
      const extraInfo = current.body.split("\n").slice(1).join(" ").trim();
      // :61:YYMMDD[MMDD](C|D|RC|RD)[fundsChar]amount(N|F|S)xxxReference[//BankRef]
      const m =
        /^(\d{6})(\d{4})?(RC|RD|C|D)([A-Z])?([0-9,]+)([NFS][A-Z0-9]{3})(.*)$/.exec(
          firstLine
        );
      if (!m) {
        warnings.push(`Skipped unparseable MT940 :61: line "${firstLine}"`);
        continue;
      }
      const valueDate = parseStatementDate(m[1]);
      if (!valueDate) {
        warnings.push(`Skipped MT940 :61: with invalid value date "${m[1]}"`);
        continue;
      }
      let transactionDate = valueDate;
      if (m[2]) {
        const valCal = parseDate(valueDate);
        const entryMonth = Number(m[2].slice(0, 2));
        const entryDay = Number(m[2].slice(2, 4));
        // Handle year boundary (e.g. value date Jan 02, entry date Dec 31)
        let entryYear = valCal.year;
        if (entryMonth === 12 && valCal.month === 1) entryYear -= 1;
        else if (entryMonth === 1 && valCal.month === 12) entryYear += 1;
        transactionDate =
          toValidCalendarDate(entryYear, entryMonth, entryDay) ?? valueDate;
      }

      const rawAmount = parseStatementAmount(
        m[5]!.replace(",", "."),
        options?.currencyDecimals
      );
      if (rawAmount === null) {
        warnings.push(`Skipped MT940 :61: with invalid amount "${m[5]}"`);
        continue;
      }
      const dcMark = m[3]!;
      // D (debit) and RC (reversal of credit) are outflows (-); C and RD are inflows (+)
      const isOutflow = dcMark === "D" || dcMark === "RC";
      const amount = isOutflow ? -Math.abs(rawAmount) : Math.abs(rawAmount);

      const refParts = m[7]!.split("//");
      const customerRef = cleanOptional(
        refParts[0] !== "NONREF" ? refParts[0] : null
      );
      const bankRef = cleanOptional(refParts[1]);

      // Attach immediately following :86: narrative tag if present
      let counterpartyName: string | null = null;
      let memo: string | null = cleanOptional(extraInfo);
      if (tags[i + 1]?.tag === "86") {
        const parsed86 = parseMt940Subfields(
          tags[i + 1]!.body.replace(/\n/g, " ")
        );
        counterpartyName = parsed86.counterpartyName;
        memo = parsed86.memo ?? memo;
        i += 1;
      }

      rawLines.push({
        transactionDate,
        valueDate,
        amount: Object.is(amount, -0) ? 0 : amount,
        currencyCode,
        counterpartyName,
        memo,
        reference: customerRef ?? bankRef,
        checkNumber: m[6] === "NCHK" ? customerRef : null,
        externalId: bankRef,
        rawPayload: {
          dcMark,
          transactionCode: m[6],
          customerRef,
          bankRef,
          memo
        }
      });
    }
  }

  const lines = finalizeLines(rawLines);
  const span = computeDateSpan(lines);
  return {
    format: "MT940",
    accountVerification,
    currencyCode,
    startDate: opening?.date ?? span.startDate,
    endDate: closing?.date ?? span.endDate,
    openingBalance: opening?.balance ?? null,
    closingBalance: closing?.balance ?? null,
    lines,
    warnings
  };
}

export function parseBankStatement(
  args: StatementAccount & {
    format: Exclude<BankStatementFormat, "API">;
    content: string;
    currencyCode: string;
    /** The destination bank currency's decimalPlaces. */
    currencyDecimals?: number;
    csvMapping?: CsvColumnMapping;
    invertSign?: boolean;
    impliedDecimals?: number;
  }
): ParsedBankStatement {
  const options = {
    defaultCurrencyCode: args.currencyCode,
    currencyDecimals: args.currencyDecimals,
    accountNumber: args.accountNumber,
    accountNumberLast4: args.accountNumberLast4,
    iban: args.iban
  };
  switch (args.format) {
    case "CSV":
      if (!args.csvMapping) {
        throw new Error("csvMapping is required when format is CSV");
      }
      return parseCsvStatement(args.content, {
        ...options,
        currencyCode: args.currencyCode,
        mapping: args.csvMapping
      });
    case "OFX":
      return parseOfxStatement(args.content, {
        ...options,
        invertSign: args.invertSign
      });
    case "CAMT053":
      return parseCamt053Statement(args.content, options);
    case "BAI2":
      return parseBai2Statement(args.content, {
        ...options,
        impliedDecimals: args.impliedDecimals
      });
    case "MT940":
      return parseMt940Statement(args.content, options);
  }
}
