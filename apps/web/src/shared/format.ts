const integerFormatter = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

export function formatMoney(value: string, currency?: string): string {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  if (!match) return `${value}${currency ? ` ${currency}` : ""}`;
  const [, sign, whole, fraction] = match;
  const grouped = integerFormatter.format(BigInt(whole));
  const result = `${sign}${grouped}${fraction ? `.${fraction}` : ""}`;
  return currency ? `${result} ${currency}` : result;
}

export function monthLabel(month: string): string {
  const [year, numericMonth] = month.split("-");
  return new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(Number(year), Number(numericMonth) - 1, 1)));
}
