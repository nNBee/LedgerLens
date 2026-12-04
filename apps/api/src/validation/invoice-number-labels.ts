export const invoiceNumberRoleLabels = ["Invoice No.", "Invoice Number", "Számlaszám", "Nº de factura", "N° de factura"] as const;
/** Bounded grammar shared by source interpretation and candidate-format validation. */
export const invoiceNumberLabelSource = String.raw`(?:invoice\s+number\.?|invoice\s+no\.?|sz(?:á|a\u0301)mlasz(?:á|a\u0301)m\.?|n[º°]\s+de\s+factur(?:a|e)|fattura\s+n\.?|rechnungsnummer)`;
export const embeddedInvoiceNumberLabel = new RegExp(String.raw`(?<![\p{L}\p{N}._-])${invoiceNumberLabelSource}(?=$|[\s:/.])`, "giu");
export const invoiceNumberPrefix = new RegExp(String.raw`^\s*${invoiceNumberLabelSource}(?:\s*\/\s*${invoiceNumberLabelSource})?(?:[ \t]*:[ \t]*|[ \t]+)`, "iu");

export function containsInvoiceNumberLabel(value: string) {
  return invoiceNumberPrefix.test(value);
}
