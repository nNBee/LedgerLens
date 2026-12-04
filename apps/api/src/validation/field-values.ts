import { embeddedInvoiceNumberLabel, invoiceNumberPrefix, containsInvoiceNumberLabel } from "./invoice-number-labels.js";
import type { InvoiceField } from "../invoices/fields.js";
import { isValidTaxIdentifier, normalizePrintedTaxIdentifier, sameTaxEntity } from "./tax-identity.js";

export type PrintedField = Exclude<InvoiceField, "direction" | "partner">;
export type NormalizedValue =
  | { status: "PASS"; value: string; dateResolution?: DateResolution }
  | { status: "FAIL" | "UNCERTAIN"; code: string; dateResolution?: DateResolution };
export type DateOrder = "DMY" | "MDY";
export type DateFormatEvidence = { format: string; order: DateOrder; sourceId: string };
export type DateResolution = {
  format: string;
  rule: "DOCUMENT_DMY" | "DOCUMENT_MDY" | "CONFLICTING_DOCUMENT_FORMAT" | "NO_DOCUMENT_FORMAT" | "DUE_NOT_BEFORE_ISSUE_V1";
  issueDate?: string;
  rejectedInterpretation?: string;
  businessInference?: true;
  sourceIds: string[];
};
const pass = (value: string): NormalizedValue => ({ status: "PASS", value });
const fail = (code: string): NormalizedValue => ({ status: "FAIL", code });
const uncertain = (): NormalizedValue => ({ status: "UNCERTAIN", code: "VALUE_AMBIGUOUS" });
const uncertainAmountSign = (): NormalizedValue => ({ status: "UNCERTAIN", code: "UNSUPPORTED_SOURCE_AMOUNT_SIGN" });
const spaces = (value: string) => value.normalize("NFC").trim().replace(/\s+/gu, " ");
const decimal = (value: string) => {
  const [integer, fraction = ""] = value.split(".");
  const stripped = fraction.replace(/0+$/, "");
  return BigInt(integer).toString() + (stripped ? "." + stripped : "");
};

function calendar(year: number, month: number, day: number): string | undefined {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > days[month - 1]) return;
  return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

// Full names plus these explicit abbreviations. Accent folding is restricted to month tokens.
export const monthTokens = [
  ["january", "jan", "január", "januar", "janvier", "janv", "enero", "ene", "gennaio", "gen", "styczeń", "stycznia", "sty"],
  ["february", "feb", "február", "februar", "février", "févr", "febrero", "febbraio", "luty", "lutego", "lut"],
  ["march", "mar", "március", "márc", "märz", "mär", "mars", "marzo", "marzec", "marca"],
  ["april", "apr", "április", "ápr", "avril", "avr", "abril", "abr", "aprile", "kwiecień", "kwietnia", "kwi"],
  ["may", "máj", "május", "mai", "mayo", "maggio", "mag", "maj", "maja"],
  ["june", "jun", "jún", "június", "juni", "juin", "junio", "giugno", "giu", "czerwiec", "czerwca", "cze"],
  ["july", "jul", "júl", "július", "juli", "juillet", "juil", "julio", "luglio", "lug", "lipiec", "lipca", "lip"],
  ["august", "aug", "augusztus", "août", "agosto", "ago", "sierpień", "sierpnia", "sie"],
  ["september", "sep", "sept", "szeptember", "szept", "septembre", "septiembre", "settembre", "set", "wrzesień", "września", "wrz"],
  ["october", "oct", "október", "okt", "oktober", "octobre", "octubre", "ottobre", "ott", "październik", "października", "paź"],
  ["november", "nov", "novembre", "noviembre", "listopad", "listopada", "lis"],
  ["december", "dec", "dezember", "dez", "décembre", "dic", "diciembre", "dicembre", "grudzień", "grudnia", "gru"],
] as const;
const monthKey = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const months = new Map<string, number>();
monthTokens.forEach((tokens, index) => tokens.forEach(token => months.set(monthKey(token), index + 1)));

export function numericYearLast(value: string) {
  const match = /^(\d{1,2})\s*([./-])\s*(\d{1,2})\s*\2\s*(\d{4})\.?$/.exec(spaces(value));
  if (!match) return;
  return {
    format: "year-last:" + match[2],
    dmy: calendar(Number(match[4]), Number(match[3]), Number(match[1])),
    mdy: calendar(Number(match[4]), Number(match[1]), Number(match[3])),
  };
}

export function parseSourceDate(value: string, evidence?: readonly DateFormatEvidence[]): NormalizedValue {
  const text = spaces(value);
  const yearFirst = /^(\d{4})\s*([./-])\s*(\d{1,2})\s*\2\s*(\d{1,2})\.?$/.exec(text);
  if (yearFirst) {
    const date = calendar(Number(yearFirst[1]), Number(yearFirst[3]), Number(yearFirst[4]));
    return date ? pass(date) : fail("INVALID_SOURCE_DATE");
  }
  const yearLast = numericYearLast(text);
  if (yearLast) {
    const dates = new Set([yearLast.dmy, yearLast.mdy].filter((date): date is string => date !== undefined));
    if (dates.size > 1) {
      if (!evidence) return uncertain();
      const matching = evidence.filter(entry => entry.format === yearLast.format);
      const orders = new Set(matching.map(entry => entry.order));
      const sourceIds = [...new Set(matching.map(entry => entry.sourceId))].sort();
      if (orders.size === 1) {
        const order = [...orders][0];
        return { status: "PASS", value: order === "DMY" ? yearLast.dmy! : yearLast.mdy!,
          dateResolution: { format: yearLast.format, rule: order === "DMY" ? "DOCUMENT_DMY" : "DOCUMENT_MDY", sourceIds } };
      }
      return { status: "UNCERTAIN", code: "VALUE_AMBIGUOUS", dateResolution: {
        format: yearLast.format, rule: orders.size > 1 ? "CONFLICTING_DOCUMENT_FORMAT" : "NO_DOCUMENT_FORMAT", sourceIds,
      } };
    }
    return dates.size === 1 ? pass([...dates][0]) : fail("INVALID_SOURCE_DATE");
  }
  const tokens = text.replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
  if (tokens.length !== 3) return fail("UNSUPPORTED_SOURCE_DATE");
  const monthIndex = tokens.findIndex(token => months.has(monthKey(token)));
  const month = months.get(monthKey(tokens[monthIndex] ?? ""));
  const yearIndex = tokens.findIndex(token => /^\d{4}$/.test(token));
  const dayIndex = tokens.findIndex((token, index) => index !== yearIndex && /^\d{1,2}$/.test(token));
  if (!month || yearIndex < 0 || dayIndex < 0) return fail("UNSUPPORTED_SOURCE_DATE");
  const date = calendar(Number(tokens[yearIndex]), month, Number(tokens[dayIndex]));
  return date ? pass(date) : fail("INVALID_SOURCE_DATE");
}

function groupedInteger(text: string, separator: string) {
  const groups = text.split(separator);
  return /^[1-9]\d{0,2}$/.test(groups[0]) && groups.length > 1 && groups.slice(1).every(group => /^\d{3}$/.test(group));
}

export function parseSourceAmount(value: string): NormalizedValue {
  const signedText = spaces(value);
  const sign = /^[-−]/u.test(signedText) ? "-" : "";
  const text = sign ? signedText.slice(1) : signedText;
  if (!/^[\d .,]+$/.test(text)) return fail("INVALID_SOURCE_AMOUNT");
  const interpretations = new Set<string>();
  if (/^\d+$/.test(text)) interpretations.add(decimal(text));
  // Try every supported decimal convention, independently of the candidate.
  for (const separator of [".", ","]) {
    if (text.split(separator).length !== 2) continue;
    const [whole, fraction] = text.split(separator);
    if (!/^\d+$/.test(fraction)) continue;
    const other = separator === "." ? "," : ".";
    if (/^\d+$/.test(whole) || groupedInteger(whole, other) || groupedInteger(whole, " ")) {
      interpretations.add(decimal(whole.replace(/[ .,]/g, "") + "." + fraction));
    }
  }
  for (const separator of [".", ",", " "]) {
    if (groupedInteger(text, separator)) interpretations.add(decimal(text.split(separator).join("")));
  }
  if (interpretations.size > 1) return uncertain();
  if (interpretations.size !== 1) return fail("INVALID_SOURCE_AMOUNT");
  const amount = [...interpretations][0];
  return pass(sign && amount !== "0" ? "-" + amount : amount);
}

const isName = (field: PrintedField) => field === "issuerName" || field === "buyerName";
const isDate = (field: PrintedField) => field === "issueDate" || field === "performanceDate" || field === "dueDate";
const isTax = (field: PrintedField) => field === "issuerTaxId" || field === "buyerTaxId";
function printedTaxFormat(value: string, field?: PrintedField) {
  if (/^\d{2}-\d{7}$/.test(value)) return field === "issuerTaxId";
  if (value.startsWith("AT")) return /^ATU\d{8}$/.test(value);
  if (value.startsWith("FR")) return /^FR[A-Z0-9]{2}\d{9}$/.test(value);
  if (value.startsWith("ES")) return /^ES[A-Z0-9]\d{7}[A-Z0-9]$/.test(value);
  return isValidTaxIdentifier(value);
}

export function normalizeCandidate(field: PrintedField, value: string): NormalizedValue {
  if (!value || value !== value.normalize("NFC").trim()) return fail("INVALID_CANDIDATE_FORMAT");
  if (isName(field)) return value === spaces(value) ? pass(value.toLowerCase()) : fail("INVALID_CANDIDATE_FORMAT");
  if (field === "invoiceNumber") return containsInvoiceNumberLabel(value)
    ? fail("INVOICE_NUMBER_CONTAINS_LABEL") : pass(value);
  if (field === "issuerTaxId" && /^\d{2}-\d{7}$/.test(value)) return pass(value);
  if (isDate(field)) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return match && calendar(Number(match[1]), Number(match[2]), Number(match[3])) === value
      ? pass(value) : fail("INVALID_CANDIDATE_FORMAT");
  }
  if (field === "grossAmount") {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return fail("INVALID_CANDIDATE_FORMAT");
    const negative = value.startsWith("-");
    const amount = decimal(negative ? value.slice(1) : value);
    return pass(negative && amount !== "0" ? "-" + amount : amount);
  }
  if (field === "currency") return /^[A-Z]{3}$/.test(value) ? pass(value) : fail("INVALID_CANDIDATE_FORMAT");
  return isTax(field) && value === normalizePrintedTaxIdentifier(value) && printedTaxFormat(value, field)
    ? pass(value) : fail("INVALID_CANDIDATE_FORMAT");
}

export function normalizeSource(field: PrintedField, value: string, evidence?: readonly DateFormatEvidence[]): NormalizedValue {
  if (isName(field)) return spaces(value) ? pass(spaces(value).toLowerCase()) : fail("EMPTY_SOURCE");
  if (field === "invoiceNumber") return value.trim() ? pass(value.normalize("NFC").trim()) : fail("EMPTY_SOURCE");
  if (isDate(field)) return parseSourceDate(value, evidence);
  if (field === "grossAmount") return parseSourceAmount(value);
  if (field === "currency") {
    const code = value.trim().toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? pass(code) : fail("UNSUPPORTED_SOURCE_CURRENCY");
  }
  if (field === "issuerTaxId" && /^\d{2}-\d{7}$/.test(value.trim())) return pass(value.trim());
  const tax = normalizePrintedTaxIdentifier(value);
  return printedTaxFormat(tax, field) ? pass(tax) : fail("INVALID_SOURCE_TAX_ID");
}

export type EmbeddedSourceCandidate = {
  value?: string;
  status: NormalizedValue["status"];
  code?: string;
  start: number;
  end: number;
  dateResolution?: DateResolution;
};
export type EmbeddedSourceResult =
  | { status: "PASS"; value: string; candidates: EmbeddedSourceCandidate[] }
  | { status: "FAIL" | "UNCERTAIN"; code: string; candidates: EmbeddedSourceCandidate[] };

const embeddedTaxPattern = /(?<![\p{L}\p{N}])(?:HU\s*\d{8}|\d{8}\s*-\s*\d\s*-\s*\d{2}|AT\s*U\s*\d{8}|FR\s*[A-Z0-9]{2}\s*\d{9}|ES\s*[A-Z0-9]\s*\d{7}\s*[A-Z0-9]|[A-Z]{2}\s*\d{8,14})(?![\p{L}\p{N}])/giu;
const embeddedAmountPattern = /(?<![\p{L}\p{N}()+−+.,-])[-−]?(?:\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)(?![\p{L}\p{N}()+−+.,-])/gu;
const invoiceNumberToken = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}._/:-]*[\p{L}\p{N}])?/u;

function unsupportedAmountSign(text: string, start: number, end: number) {
  const before = text.slice(0, start);
  const after = text.slice(end);
  return /[+\-−]\s*$/u.test(before) || /\(\s*$/u.test(before) || /^\s*[+\-−)]/u.test(after);
}

/** Find source-shaped tax IDs or amounts in a single full text item without consulting a candidate/reference. */
export function extractEmbeddedSourceCandidates(
  field: PrintedField, text: string, evidence?: readonly DateFormatEvidence[],
): EmbeddedSourceResult | undefined {
  if (field === "invoiceNumber") {
    const labels = [...text.matchAll(new RegExp(embeddedInvoiceNumberLabel.source, embeddedInvoiceNumberLabel.flags))];
    if (labels.length === 0) return;
    if (labels.length > 2) {
      return { status: "UNCERTAIN", code: "MULTIPLE_INVOICE_NUMBER_CANDIDATES", candidates: [] };
    }
    const prefix = invoiceNumberPrefix.exec(text);
    if (!prefix) return { status: "UNCERTAIN", code: "INVOICE_NUMBER_LABEL_NOT_AT_START", candidates: [] };
    if (labels.some(label => label.index === undefined || label.index + label[0].length > prefix[0].length)) {
      return { status: "UNCERTAIN", code: "MULTIPLE_INVOICE_NUMBER_CANDIDATES", candidates: [] };
    }
    const remainder = text.slice(prefix[0].length);
    const token = invoiceNumberToken.exec(remainder);
    if (!token || remainder.slice(token[0].length).trim()) {
      return { status: "UNCERTAIN", code: "INVOICE_NUMBER_VALUE_NOT_UNAMBIGUOUS", candidates: [] };
    }
    const start = prefix[0].length;
    const normalized = normalizeSource(field, token[0]);
    const candidate = { ...(normalized.status === "PASS" ? { value: normalized.value } : {}),
      status: normalized.status, ...("code" in normalized ? { code: normalized.code } : {}),
      start, end: start + token[0].length };
    if (normalized.status === "PASS") return { status: "PASS", value: normalized.value, candidates: [candidate] };
    return { status: normalized.status, code: "code" in normalized ? normalized.code : "INVOICE_NUMBER_SOURCE_INVALID",
      candidates: [candidate] };
  }
  if (!isTax(field) && field !== "grossAmount") return;
  if (field === "issuerTaxId" && /\bEIN\b/i.test(text)) {
    const matches = [...text.matchAll(/(?<!\d)\d{2}-\d{7}(?!\d)/g)];
    if (matches.length) {
      const candidates = matches.map(m => ({value:m[0],status:"PASS" as const,start:m.index!,end:m.index!+m[0].length}));
      return candidates.length === 1 ? {status:"PASS" as const,value:candidates[0].value,candidates} :
        {status:"UNCERTAIN" as const,code:"MULTIPLE_SOURCE_VALUES",candidates};
    }
  }
  const pattern = isTax(field) ? embeddedTaxPattern : embeddedAmountPattern;
  const rawMatches = [...text.matchAll(new RegExp(pattern.source, pattern.flags))];
  const candidates = rawMatches.flatMap(match => {
    const start = match.index;
    const end = start + match[0].length;
    const normalized = field === "grossAmount" && unsupportedAmountSign(text, start, end)
      ? uncertainAmountSign() : normalizeSource(field, match[0], evidence);
    return [{ ...(normalized.status === "PASS" ? { value: normalized.value } : {}), status: normalized.status,
      ...("code" in normalized ? { code: normalized.code } : {}), start, end,
      ...(normalized.dateResolution ? { dateResolution: normalized.dateResolution } : {}) }];
  });
  const values = new Set(candidates.flatMap(candidate => candidate.status === "PASS" && candidate.value !== undefined
    ? [candidate.value] : []));
  if (candidates.some(candidate => candidate.status === "UNCERTAIN")) {
    const uncertaintyCodes = new Set(candidates.filter(candidate => candidate.status === "UNCERTAIN")
      .map(candidate => candidate.code ?? "SOURCE_VALUE_AMBIGUOUS"));
    return { status: "UNCERTAIN", code: uncertaintyCodes.size === 1
      ? [...uncertaintyCodes][0] : "SOURCE_VALUE_AMBIGUOUS", candidates };
  }
  if (values.size > 1) return { status: "UNCERTAIN", code: "MULTIPLE_SOURCE_VALUES", candidates };
  if (values.size === 1) return { status: "PASS", value: [...values][0], candidates };
  return { status: "FAIL", code: isTax(field) ? "INVALID_SOURCE_TAX_ID" : "INVALID_SOURCE_AMOUNT", candidates };
}

export function sameCompanyIdentity(candidate: string, source: string) {
  return isValidTaxIdentifier(candidate) && isValidTaxIdentifier(source) &&
    sameTaxEntity(candidate, source);
}
