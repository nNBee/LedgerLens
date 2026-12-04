export type TaxIdentifier = Readonly<{
  printed: string;
  country: string;
  type: "HU_VAT" | "VAT" | "EIN";
  entityKey: string;
  base: string;
}>;

/** Normalize presentation whitespace/case only; retain separators and significant characters. */
export function normalizePrintedTaxIdentifier(value: string) {
  return value.normalize("NFC").replace(/[\s\p{Z}]+/gu, "").toUpperCase();
}

export function parseTaxIdentifier(value: string): TaxIdentifier | undefined {
  const printed = normalizePrintedTaxIdentifier(value);
  const domesticHu = /^(\d{8})-(\d)-(\d{2})$/u.exec(printed);
  if (domesticHu) return { printed, country: "HU", type: "HU_VAT", base: domesticHu[1], entityKey: `HU:VAT:${domesticHu[1]}` };
  const communityHu = /^HU(\d{8})$/u.exec(printed);
  if (communityHu) return { printed, country: "HU", type: "HU_VAT", base: communityHu[1], entityKey: `HU:VAT:${communityHu[1]}` };
  if (/^\d{2}-\d{7}$/u.test(printed)) return { printed, country: "US", type: "EIN", base: printed, entityKey: `US:EIN:${printed}` };
  const vat = /^(ATU\d{8}|FR[A-Z0-9]{2}\d{9}|ES[A-Z0-9]\d{7}[A-Z0-9])$/u.exec(printed);
  if (vat) {
    const country = printed.slice(0, 2);
    return { printed, country, type: "VAT", base: printed.slice(2), entityKey: `${country}:VAT:${printed.slice(2)}` };
  }
  // Preserve the existing explicit country-scoped VAT grammar. HU is deliberately
  // excluded here so malformed Hungarian forms cannot fall through generically.
  const foreign = /^(?!HU)([A-Z]{2})(?=[A-Z0-9-]{6,20}$)(?=[A-Z0-9-]*\d)([A-Z0-9-]+)$/u.exec(printed);
  if (foreign) return { printed, country: foreign[1], type: "VAT", base: foreign[2], entityKey: `${foreign[1]}:VAT:${foreign[2]}` };
  return undefined;
}

export function isValidTaxIdentifier(value: string) { return parseTaxIdentifier(value) !== undefined; }

export function taxEntityKey(value: string) {
  const parsed = parseTaxIdentifier(value);
  if (!parsed) throw new Error("ISSUER_TAX_ID_UNSUPPORTED");
  return parsed.entityKey;
}

export function sameTaxEntity(first: string, second: string) {
  const left = parseTaxIdentifier(first);
  const right = parseTaxIdentifier(second);
  return !!left && !!right && left.entityKey === right.entityKey;
}
