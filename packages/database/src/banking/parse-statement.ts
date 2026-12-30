// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHash } from "node:crypto";
import { CalendarDate, parseDate } from "@internationalized/date";
import { XMLParser } from "fast-xml-parser";
import { assertCurrencyDecimals } from "../accounting-currency";
import { SCALE, sumAtScale } from "../precision";
import { currencies } from "../seed-data";
import type { Enums } from "../types";

export type BankStatementFormat = Enums<"bankStatementFormat">;

export type ParsedBankStatementLine = {
  /** Calendar date YYYY-MM-DD */
  transactionDate: string;
  /** Settlement / value date YYYY-MM-DD when provided */
  valueDate: string | null;
  /** Positive for a GL debit (deposit or card payment), negative for a credit (withdrawal or charge). */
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

type RawLine = Omit<ParsedBankStatementLine, "externalLineHash">;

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

/** A posted bank transaction with a stable provider ID. */
export type BankStatementInputLine = Omit<
  LineIdentity,
  "occurrenceIndex" | "externalId"
> & {
  externalId: string;
  valueDate?: string | null;
};

/** Only these fields participate in the importer's replay check. */
export function bankStatementRow(
  line: ParsedBankStatementLine | BankStatementInputLine
) {
  return {
    externalLineHash:
      "externalLineHash" in line
        ? line.externalLineHash
        : computeExternalLineHash(line),
    amount: line.amount,
    transactionDate: line.transactionDate,
    currencyCode: line.currencyCode,
    valueDate: line.valueDate ?? null,
    memo: line.memo ?? null,
    reference: line.reference ?? null,
    checkNumber: line.checkNumber ?? null,
    counterpartyName: line.counterpartyName ?? null
  };
}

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

/** A removal has only the ID. A placeholder ID cannot identify a transaction. */
export function bankTransactionIdHash(externalId: string | null | undefined) {
  const id = bankReference(externalId);
  return id ? createHash("sha256").update(`v2|id|${id}`).digest("hex") : null;
}

/**
 * A stable transaction ID identifies corrections on the same bank account.
 * Compare persisted contents before treating a repeated key as a replay.
 * Without an ID, occurrence numbers distinguish identical fees in a file.
 */
export function computeExternalLineHash(input: LineIdentity): string {
  const hash = bankTransactionIdHash(input.externalId);
  if (hash) return hash;
  const key = `v2|line|${lineContent(input)}|${input.occurrenceIndex ?? 0}`;
  return createHash("sha256").update(key).digest("hex");
}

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

/** Return a bank date as YYYY-MM-DD, or null for an invalid date. */
export function parseStatementDate(
  raw: string | null | undefined,
  format?: CsvDateFormat
): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  // An explicit ISO column must not silently interpret 03/04 as March 4.
  if (format === "ISO" && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;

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

/** A currency symbol can confirm a register's denomination but cannot identify it. */
const currenciesBySymbol = new Map<string, readonly string[]>([
  ["$", ["USD", "CAD", "AUD", "NZD", "HKD", "SGD", "MXN"]],
  ["€", ["EUR"]],
  ["£", ["GBP"]],
  ["¥", ["JPY", "CNY"]],
  ["₹", ["INR"]]
]);

function fromMinorUnits(units: number, decimals: number): number | null {
  if (!Number.isSafeInteger(units)) return null;
  // A safe integer can still lose a cent in the decimal text sent to Postgres.
  const amount = Number(`${units}e-${decimals}`);
  return Number(`${amount}e${decimals}`) === units ? amount : null;
}

/**
 * Return null for ambiguous amounts or amounts that would lose a minor unit.
 * @throws If the currency precision is invalid.
 */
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
  const [whole, fraction = ""] = value.split(".");
  const digits = fraction.replace(/0+$/, "");
  if (digits.length > currencyDecimals || currencyDecimals > SCALE) return null;
  const units = Number(whole + digits.padEnd(currencyDecimals, "0"));
  return fromMinorUnits(negative ? -units : units, currencyDecimals);
}

function finalizeStatement(
  rawLines: RawLine[],
  header: Omit<ParsedBankStatement, "lines">
): ParsedBankStatement {
  const { openingBalance, closingBalance } = header;
  const contentsById = new Map<string, string>();
  const occurrences = new Map<string, number>();
  const lines: ParsedBankStatementLine[] = [];
  let firstDate: string | null = null;
  let lastDate: string | null = null;
  for (const { rawPayload, ...line } of rawLines) {
    const externalId = bankReference(line.externalId);
    const details = {
      ...line,
      externalId,
      reference: bankReference(line.reference),
      checkNumber: bankReference(line.checkNumber)
    };
    let occurrenceIndex = 0;
    if (externalId) {
      // A replay must agree on every stored field, including the value date.
      const content = JSON.stringify(details);
      const previous = contentsById.get(externalId);
      if (previous === content) continue;
      if (previous !== undefined)
        throw new Error("Conflicting transactions share the same bank ID");
      contentsById.set(externalId, content);
    } else {
      const content = lineContent(line);
      occurrenceIndex = occurrences.get(content) ?? 0;
      occurrences.set(content, occurrenceIndex + 1);
    }
    const date = line.transactionDate;
    if (!firstDate || date < firstDate) firstDate = date;
    if (!lastDate || date > lastDate) lastDate = date;
    lines.push({
      ...details,
      rawPayload,
      externalLineHash: computeExternalLineHash({ ...line, occurrenceIndex })
    });
  }
  if (
    openingBalance != null &&
    closingBalance != null &&
    sumAtScale(
      [openingBalance, ...lines.map((line) => line.amount), -closingBalance],
      SCALE
    ) !== 0
  ) {
    throw new Error(
      "The transactions do not reconcile the opening and closing balances."
    );
  }
  // A bank can report a wider period than the days with transactions.
  return {
    ...header,
    startDate: header.startDate ?? firstDate,
    endDate: header.endDate ?? lastDate,
    lines
  };
}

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
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleaned[i + 1] === "\n") i += 1;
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

/**
 * Read a CSV using named columns or zero-based indexes and report skipped rows.
 * @throws If the layout, mapping or statement identifiers are inconsistent or a row is pending.
 */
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
    if (spec == null) return -1;
    let index: number;
    if (typeof spec === "number") {
      index = spec;
    } else {
      const name = normalizeText(spec);
      index = normalizedHeaders.indexOf(name);
      if (index !== normalizedHeaders.lastIndexOf(name))
        throw new Error(`Duplicate CSV column "${spec}"`);
    }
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
  const statusIdx = normalizedHeaders.includes("status") ? col("Status") : -1;
  if (options.accountNumber && accountIdx < 0) {
    throw new Error("Map the CSV account number to verify the destination");
  }

  const dateFormat = options.mapping.dateFormat ?? "MDY";
  const signMultiplier =
    options.mapping.amountSignConvention === "inverted" ? -1 : 1;
  const defaultCurrency = statementCurrency(options.currencyCode);
  const account = accountIdx >= 0 ? dataRows[0]?.[accountIdx] : undefined;
  const accountVerification = checkAccount(account, options);

  const rawLines: RawLine[] = [];
  for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex++) {
    const cells = dataRows[rowIndex]!;
    const rowNumber = rowIndex + (hasHeader ? 2 : 1) + skipRows;
    if (cells.length !== rows[0]!.length) {
      throw new Error(
        `CSV row ${rowNumber} has an unexpected number of columns`
      );
    }
    if (normalizeText(cells[statusIdx]) === "pending") {
      throw new Error(
        `CSV row ${rowNumber} is pending. Export only booked transactions and try again.`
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

    const valueDate = parseStatementDate(cells[valueDateIdx], dateFormat);
    if (cells[valueDateIdx]?.trim() && !valueDate) {
      warnings.push(`Row ${rowNumber}: skipped invalid value date`);
      continue;
    }
    const rawPayload: Record<string, unknown> = {};
    for (let i = 0; i < cells.length; i++) {
      rawPayload[headers[i] || `col_${i}`] = cells[i];
    }

    rawLines.push({
      transactionDate,
      valueDate,
      amount: Object.is(amount, -0) ? 0 : amount,
      currencyCode,
      counterpartyName: cleanOptional(cells[counterpartyIdx]),
      memo: cleanOptional(cells[descIdx]),
      reference: cleanOptional(cells[referenceIdx]),
      checkNumber: cleanOptional(cells[checkIdx]),
      externalId: cleanOptional(cells[externalIdIdx]),
      rawPayload
    });
  }

  return finalizeStatement(rawLines, {
    format: "CSV",
    accountVerification,
    currencyCode: defaultCurrency,
    startDate: null,
    endDate: null,
    openingBalance: null,
    closingBalance: null,
    warnings
  });
}

/** Repeated elements retain document order. Identifiers such as 0007 must stay strings. */
type XmlNode = { [tag: string]: XmlNode[] } & {
  "#text"?: string;
  "@_Ccy"?: string;
};

function child(parent: XmlNode | undefined, tag: string, alternative?: string) {
  const nodes = parent?.[tag];
  const other = alternative ? parent?.[alternative] : undefined;
  requireSingleAccount((nodes?.length ?? 0) + (other?.length ?? 0) > 1);
  return nodes?.[0] ?? other?.[0];
}

function field(parent: XmlNode | undefined, tag: string) {
  return cleanOptional(child(parent, tag)?.["#text"]);
}

const unknownEntity = /&(?!(?:amp|apos|quot|lt|gt|#\d+|#x[\da-fA-F]+);)/g;
const xmlLiterals =
  /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)/g;

function statementXml(content: string, entry: "Ntry" | "STMTTRN") {
  // Enable numeric references without admitting HTML entities or custom DTDs.
  const markup = content.replace(xmlLiterals, " ");
  if (
    /<!\s*(DOCTYPE|ENTITY)\b/i.test(markup) ||
    markup.search(unknownEntity) >= 0
  )
    throw new Error("Unsupported XML declaration or entity in bank statement.");

  // Only legacy fragments can contain multiple root elements.
  const fragment =
    !/^<(?:\?(?:xml|OFX)\s|(?:[\w.-]+:)?(?:OFX|Document)\b)/i.test(content);
  const scopes: Record<string, string>[] = [];
  let namespace: string | undefined;
  let count = 0;
  let pending = false;
  const parser = new XMLParser({
    ignoreAttributes: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
    jPath: false,
    transformTagName(tag) {
      const local = tag.replace(/^[^:]+:/, "");
      return entry === "STMTTRN" ? local.toUpperCase() : local;
    },
    parseTagValue: false,
    alwaysCreateTextNode: true,
    trimValues: false,
    htmlEntities: true,
    isArray: (_name, _path, _leaf, attribute) => !attribute,
    maxNestedTags: 64,
    updateTag(name, path, attrs) {
      // A foreign element with the same local name cannot supply a bank field.
      if (typeof path !== "string") {
        const depth = path.getDepth();
        const prefix = path.getCurrentNamespace();
        scopes.length = depth - 1;
        scopes.push(attrs);
        const key = prefix ? `@_xmlns:${prefix}` : "@_xmlns";
        const uri = scopes.findLast((scope) => key in scope)?.[key];
        if (depth === (fragment ? 2 : 1)) namespace = uri;
        if (uri !== namespace) throw new Error("Mixed statement namespaces");
      }
      if (name === "STMTTRNP" || name === "BANKTRANLISTP") pending = true;
      if (name === entry) count++;
      return name;
    }
  });
  const document = fragment ? `<FRAGMENT>${content}</FRAGMENT>` : content;
  let root: XmlNode;
  try {
    root = parser.parse(document, true);
  } catch {
    throw new Error("Invalid or incomplete bank statement XML.");
  }
  if (pending)
    throw new Error(
      "Pending OFX transactions found. Export only booked transactions and try again."
    );
  return {
    root: fragment ? root.FRAGMENT![0]! : root,
    entries(parent: XmlNode) {
      const lines = parent[entry] ?? [];
      if (lines.length !== count)
        throw new Error(
          "Unexpected bank statement entry outside the transaction list."
        );
      return lines;
    }
  };
}

function ofxXml(content: string) {
  const header = /^OFXHEADER:\s*1/i.test(content);
  const fragment =
    /^<(?:OFX|CURDEF|(?:BANK|CC)ACCTFROM|(?:CC)?STMTRS|BANKTRANLIST|STMTTRN)\b/i.test(
      content
    );
  if (
    !header &&
    (!fragment ||
      /<\/(?:CURDEF|TRNAMT|ACCTID|DTPOSTED)\s*>/i.test(
        content.replace(xmlLiterals, "")
      ))
  )
    return content;
  // Only SGML permits omitted leaf end tags. Never retry broken XML as SGML.
  const leaf = /<([\w.-]+)\s*>([^<]*)(?=<|$)(?!<\/\1\s*>)/;
  return content
    .slice(content.indexOf("<"))
    .replace(
      new RegExp(`${xmlLiterals.source}|${leaf.source}`, "gi"),
      (match, tag: string, text: string) =>
        text?.trim()
          ? `<${tag}>${text.replace(unknownEntity, "&amp;")}</${tag}>`
          : match
    );
}

/**
 * Read a single OFX, QFX or QBO statement, including legacy SGML exports.
 * @throws If the file is incomplete, includes pending transactions or corrections, or conflicts with the register.
 */
export function parseOfxStatement(
  content: string,
  options?: StatementOptions & { invertSign?: boolean }
): ParsedBankStatement {
  const warnings: string[] = [];
  const { root, entries } = statementXml(ofxXml(content.trim()), "STMTTRN");
  const ofx = child(root, "OFX") ?? root;
  const messages = child(ofx, "BANKMSGSRSV1", "CREDITCARDMSGSRSV1") ?? ofx;
  const response = child(messages, "STMTTRNRS", "CCSTMTTRNRS") ?? messages;
  const statement = child(response, "STMTRS", "CCSTMTRS") ?? response;
  const account = child(statement, "BANKACCTFROM", "CCACCTFROM") ?? statement;
  const list = child(statement, "BANKTRANLIST");
  if (root.OFX && !list) throw new Error("Missing OFX transaction list.");
  const accountVerification = checkAccount(field(account, "ACCTID"), options);
  const currencyCode = statementCurrency(
    field(statement, "CURDEF"),
    options?.defaultCurrencyCode
  );
  const signMultiplier = options?.invertSign ? -1 : 1;
  const dtStart = parseStatementDate(field(list, "DTSTART"));
  const dtEnd = parseStatementDate(field(list, "DTEND"));
  const ledger = child(statement, "LEDGERBAL");
  const rawClosing = parseStatementAmount(
    field(ledger, "BALAMT"),
    options?.currencyDecimals,
    currencyCode
  );
  if (ledger && rawClosing === null)
    throw new Error("Invalid OFX ledger balance");
  const closingBalance =
    rawClosing !== null ? rawClosing * signMultiplier : null;

  const rawLines: RawLine[] = [];
  for (const block of entries(list ?? statement)) {
    if (block.CORRECTFITID || block.CORRECTACTION)
      throw new Error("Review OFX corrections before importing the statement");
    const rawDate = field(block, "DTPOSTED");
    const transactionDate = parseStatementDate(rawDate);
    const rawAmount = parseStatementAmount(
      field(block, "TRNAMT"),
      options?.currencyDecimals,
      currencyCode
    );
    statementCurrency(field(child(block, "CURRENCY"), "CURSYM"), currencyCode);
    if (!transactionDate || rawAmount === null) {
      warnings.push("Skipped OFX <STMTTRN> with missing date or amount");
      continue;
    }

    const amount = rawAmount * signMultiplier;
    const valueDate = parseStatementDate(field(block, "DTUSER"));
    const fitId = field(block, "FITID");
    const name = field(block, "NAME");
    const memo = field(block, "MEMO");
    const checkNumber = field(block, "CHECKNUM");
    const reference = field(block, "REFNUM");
    const trnType = field(block, "TRNTYPE");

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

  return finalizeStatement(rawLines, {
    format: "OFX",
    accountVerification,
    currencyCode,
    startDate: dtStart,
    endDate: dtEnd,
    openingBalance: null,
    closingBalance,
    warnings
  });
}

function camtSignedAmount(amount: number, indicator: string | null): number {
  const direction = indicator?.toUpperCase();
  if (amount < 0 || (direction !== "DBIT" && direction !== "CRDT")) {
    throw new Error("Invalid camt.053 debit or credit amount");
  }
  return direction === "DBIT" && amount !== 0 ? -amount : amount;
}

function camtDate(parent: XmlNode | undefined) {
  return parseStatementDate(field(parent, "Dt") ?? field(parent, "DtTm"));
}

/**
 * Read booked entries and balances from a single camt.053 statement.
 * @throws If the statement is incomplete, inconsistent or includes unbooked entries.
 */
export function parseCamt053Statement(
  content: string,
  options?: StatementOptions
): ParsedBankStatement {
  const warnings: string[] = [];
  const { root, entries } = statementXml(content.trim(), "Ntry");
  const document = child(root, "Document") ?? root;
  const message = child(document, "BkToCstmrStmt") ?? document;
  const statement = child(message, "Stmt") ?? message;
  const account = child(statement, "Acct");
  const accountId = child(account, "Id") ?? account;
  const accountNumber =
    field(accountId, "IBAN") ?? field(child(accountId, "Othr"), "Id");
  const accountVerification = checkAccount(accountNumber, options);
  const balances = statement.Bal ?? [];
  const transactions = entries(statement);
  for (const page of [
    child(child(message, "GrpHdr"), "MsgPgntn"),
    child(statement, "StmtPgntn")
  ]) {
    if (
      page &&
      (field(page, "PgNb") !== "1" ||
        !["true", "1"].includes(field(page, "LastPgInd") ?? ""))
    )
      throw new Error("Upload a complete single-page camt.053 statement.");
  }
  const summary = child(child(statement, "TxsSummry"), "TtlNtries");
  const count = field(summary, "NbOfNtries");
  if (
    count !== null &&
    (!/^\d+$/.test(count) || Number(count) !== transactions.length)
  )
    throw new Error("The camt.053 entry count does not match the statement.");
  const defaultCurrency = statementCurrency(
    field(account, "Ccy") ??
      child(balances[0] ?? transactions[0], "Amt")?.["@_Ccy"],
    options?.defaultCurrencyCode
  );
  function amountOf(node: XmlNode) {
    const amount = child(node, "Amt");
    statementCurrency(amount?.["@_Ccy"], defaultCurrency);
    return parseStatementAmount(
      amount?.["#text"],
      options?.currencyDecimals,
      defaultCurrency
    );
  }
  let openingBalance: number | null = null;
  let closingBalance: number | null = null;
  for (const balance of balances) {
    const type = child(balance, "Tp") ?? balance;
    const code = field(child(type, "CdOrPrtry") ?? type, "Cd")?.toUpperCase();
    // Available funds (CLAV) can differ from the booked closing balance.
    if (code !== "OPBD" && code !== "PRCD" && code !== "CLBD") continue;
    const amt = amountOf(balance);
    const ind = field(balance, "CdtDbtInd");
    if (amt === null) throw new Error("Invalid camt.053 booked balance");
    if (code === "OPBD" || (code === "PRCD" && openingBalance === null)) {
      openingBalance = camtSignedAmount(amt, ind);
    } else if (code === "CLBD") {
      requireSingleAccount(closingBalance !== null);
      closingBalance = camtSignedAmount(amt, ind);
    }
  }

  const rawLines: RawLine[] = [];
  for (const ntry of transactions) {
    // Older camt versions use Sts directly, newer ones nest Sts/Cd.
    const status = child(ntry, "Sts");
    if (status && (field(status, "Cd") ?? status["#text"]?.trim()) !== "BOOK")
      throw new Error("Import only booked camt.053 entries.");
    const rawAmount = amountOf(ntry);
    const cdtDbtInd = field(ntry, "CdtDbtInd");
    const valueDate = camtDate(child(ntry, "ValDt"));
    const transactionDate = camtDate(child(ntry, "BookgDt")) ?? valueDate;
    if (!transactionDate || rawAmount === null) {
      warnings.push("Skipped camt.053 <Ntry> with missing date or amount");
      continue;
    }

    const amount = camtSignedAmount(rawAmount, cdtDbtInd);
    const tx = (ntry.NtryDtls?.[0] ?? ntry).TxDtls?.[0] ?? ntry;
    const refs = child(tx, "Refs") ?? tx;
    const acctSvcrRef = bankReference(
      field(ntry, "AcctSvcrRef") ?? field(refs, "AcctSvcrRef")
    );
    const ntryRef = bankReference(field(ntry, "NtryRef"));
    const endToEndId = field(refs, "EndToEndId");
    const checkNumber = field(refs, "ChqNb");
    const memo =
      cleanOptional(
        (child(tx, "RmtInf") ?? tx).Ustrd?.map((line) => line["#text"]?.trim())
          .filter(Boolean)
          .join(" ")
      ) ?? field(ntry, "AddtlNtryInf");
    const parties = child(tx, "RltdPties");
    const debtor = child(parties, "Dbtr");
    const creditor = child(parties, "Cdtr");
    const party =
      cdtDbtInd?.toUpperCase() === "CRDT"
        ? (debtor ?? creditor)
        : (creditor ?? debtor);
    const counterpartyName = field(child(party, "Pty") ?? party, "Nm");
    const currencyCode = defaultCurrency;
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
      memo,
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
        memo
      }
    });
  }

  return finalizeStatement(rawLines, {
    format: "CAMT053",
    accountVerification,
    currencyCode: defaultCurrency,
    startDate: null,
    endDate: null,
    openingBalance,
    closingBalance,
    warnings
  });
}

function bai2Units(raw: string | undefined) {
  const value = raw?.trim() ?? "";
  if (!/^[+-]?\d{1,24}$/.test(value)) throw new Error("Invalid BAI2 amount.");
  return BigInt(value);
}

function afterBai2Funds(fields: string[], index: number) {
  // Variable funds allocations are separate from the control total.
  switch (fields[index]?.trim().toUpperCase()) {
    case "S":
      return index + 4;
    case "V":
      return index + 3;
    case "D": {
      const count = Number(fields[index + 1]);
      if (
        !Number.isSafeInteger(count) ||
        count < 0 ||
        index + 2 + count * 2 > fields.length
      )
        throw new Error("Invalid BAI2 funds distribution.");
      return index + 2 + count * 2;
    }
    default:
      return index + 1;
  }
}

function stripBai2TrailingSlash(record: string): string {
  return record.endsWith("/") ? record.slice(0, -1) : record;
}

/**
 * Read one BAI2 account using the currency's implied decimals.
 * @throws If the account, record counts, control totals or balances disagree.
 */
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
    if (code === "88") {
      const previous = logical.at(-1);
      if (previous?.code !== "03" && previous?.code !== "16")
        throw new Error("Unexpected BAI2 continuation.");
      previous.continuations.push(rest);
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
  // A bare account record can identify a destination. A statement needs
  // all three trailers. Their counts include physical 88 continuations.
  let expectedTotal: bigint | undefined;
  if (logical.length !== 1 || accounts.length !== 1) {
    const codes = logical.map((record) => record.code).join(",");
    if (
      !/^01,02,03(?:,16)*,49,98,99$/.test(codes) ||
      !rawRecords.at(-1)?.endsWith("/")
    )
      throw new Error("Incomplete or invalid BAI2 statement.");
    const account = logical.at(-3)!.fields;
    const group = logical.at(-2)!.fields;
    const file = logical.at(-1)!.fields;
    const count = rawRecords.length;
    expectedTotal = bai2Units(account[1]);
    if (
      Number(account[2]) !== count - 4 ||
      Number(group[2]) !== 1 ||
      Number(group[3]) !== count - 2 ||
      Number(file[2]) !== 1 ||
      Number(file[3]) !== count ||
      bai2Units(group[1]) !== expectedTotal ||
      bai2Units(file[1]) !== expectedTotal
    )
      throw new Error("Inconsistent BAI2 record counts or control totals.");
  }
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

  // Record 49 sums raw 03 and 16 amount fields, before applying debit signs.
  let controlTotal = 0n;
  const rawLines: RawLine[] = [];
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
      for (
        let i = 0;
        i < summaryFields.length;
        i = afterBai2Funds(summaryFields, i + 3)
      ) {
        const typeCode = summaryFields[i]?.trim();
        if (!typeCode && !summaryFields[i + 1]?.trim()) continue;
        const units = bai2Units(summaryFields[i + 1]);
        controlTotal += units;
        if (typeCode !== "010" && typeCode !== "015") continue;
        const amt = fromMinorUnits(Number(units), impliedDecimals);
        if (amt === null) throw new Error("Invalid BAI2 balance.");
        if (typeCode === "010") openingBalance = amt;
        if (typeCode === "015") closingBalance = amt;
      }
    } else if (rec.code === "16") {
      // 16,typeCode,amount,fundsType,[funds fields...],bankRef,customerRef,text
      const typeCodeNum = Number(rec.fields[1]);
      const units = bai2Units(rec.fields[2]);
      controlTotal += units;
      const baseAmount = fromMinorUnits(Number(units), impliedDecimals);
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
      const idx = afterBai2Funds(rec.fields, 3);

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

  if (expectedTotal !== undefined && controlTotal !== expectedTotal)
    throw new Error("The BAI2 amounts do not match the account control total.");
  return finalizeStatement(rawLines, {
    format: "BAI2",
    accountVerification,
    currencyCode,
    startDate: asOfDate,
    endDate: asOfDate,
    openingBalance,
    closingBalance,
    warnings
  });
}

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

/**
 * Read signed MT940 entries and the statement dates from the balance tags.
 * @throws If the statement has multiple accounts or inconsistent balances.
 */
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
  const rawLines: RawLine[] = [];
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

  return finalizeStatement(rawLines, {
    format: "MT940",
    accountVerification,
    currencyCode,
    startDate: opening?.date ?? null,
    endDate: closing?.date ?? null,
    openingBalance: opening?.balance ?? null,
    closingBalance: closing?.balance ?? null,
    warnings
  });
}

/**
 * Parse one register's statement. Check warnings before importing any lines.
 * @throws If a file cannot be read safely with the selected format and account.
 */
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
