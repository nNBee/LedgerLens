import { SaxesParser } from "saxes";

type Element = {
  name: string;
  attributes: Record<string, string>;
  children: Element[];
  text: string;
};

function parseXml(xml: string): Element {
  const root: Element = { name: "", attributes: {}, children: [], text: "" };
  const stack = [root];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new Error("DTD is not supported"); });
  parser.on("opentag", (tag) => {
    const element: Element = {
      name: tag.local,
      attributes: Object.fromEntries(Object.values(tag.attributes)
        .filter((attribute) => !attribute.uri)
        .map(({ local, value }) => [local, value])),
      children: [],
      text: "",
    };
    stack.at(-1)!.children.push(element);
    stack.push(element);
  });
  parser.on("text", (text) => { stack.at(-1)!.text += text; });
  parser.on("closetag", () => { stack.pop(); });
  parser.write(xml).close();
  return root.children[0];
}

function onlyChild(parent: Element, name: string): Element {
  const matches = parent.children.filter((child) => child.name === name);
  if (matches.length !== 1) throw new Error("Invalid SOAP response");
  return matches[0];
}

function isDate(value: string) {
  const time = Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 10) === value;
}

export function selectRate(soap: string, currency: string, performanceDate: string) {
  const envelope = parseXml(soap);
  if (envelope.name !== "Envelope") throw new Error("Invalid SOAP response");
  const body = onlyChild(envelope, "Body");
  const response = onlyChild(body, "GetExchangeRatesResponse");
  const result = onlyChild(response, "GetExchangeRatesResult");
  if (result.children.length) throw new Error("Expected escaped rate XML");
  const rates = parseXml(result.text.trim());
  if (rates.name !== "MNBExchangeRates") throw new Error("Invalid rate document");

  const candidates = rates.children.flatMap((day) => {
    if (day.name !== "Day") return [];
    const date = day.attributes.date;
    const matching = day.children.filter((rate) => rate.name === "Rate" && rate.attributes.curr === currency);
    if (matching.length && !isDate(date)) throw new Error("Invalid rate date");
    if (date > performanceDate) return [];
    return matching.map((rate) => ({ date, rate }));
  }).sort((a, b) => b.date.localeCompare(a.date));

  const latest = candidates[0];
  if (!latest) throw new Error("Applicable rate is missing");
  const { date, rate } = latest;
  const quote = rate.text.trim().replace(",", ".");
  const unit = rate.attributes.unit ?? "";
  if (candidates[1]?.date === date || rate.children.length ||
      !/^\d+(?:\.\d+)?$/.test(quote) || !/[1-9]/.test(quote) || !/^[1-9]\d*$/.test(unit)) {
    throw new Error("Applicable rate is invalid or ambiguous");
  }
  return { date, rate: quote, unit };
}

function decimalParts(value: string, allowNegative = false) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match || (match[1] === "-" && !allowNegative)) throw new Error("Invalid decimal");
  const fraction = match[3] ?? "";
  return { negative: match[1] === "-", integer: BigInt(match[2] + fraction), scale: 10n ** BigInt(fraction.length) };
}

export function convertToHuf(gross: string, rate: string, unit: string): string {
  const amount = decimalParts(gross, true);
  const quote = decimalParts(rate);
  const numerator = amount.integer * quote.integer;
  const denominator = amount.scale * quote.scale * BigInt(unit);
  const rounded = numerator / denominator + (2n * (numerator % denominator) >= denominator ? 1n : 0n);
  return amount.negative && rounded !== 0n ? "-" + rounded.toString() : rounded.toString();
}
