import { pathToFileURL } from "node:url";
import { fetchMnbRate } from "./client.js";

function argument(args: string[], name: string, fallback: string) {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1] ?? fallback;
}

function budapestDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export async function runMnbLiveCheck(args = process.argv.slice(2)) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: mnb-live-check [--currency EUR] [--date YYYY-MM-DD]");
    return;
  }

  const currency = argument(args, "--currency", "EUR");
  const date = argument(args, "--date", budapestDate());
  try {
    const result = await fetchMnbRate(currency, date);
    console.log(JSON.stringify({
      connectivity: "PASS",
      parsed: "PASS",
      quoteFound: true,
      currency,
      requestedDate: date,
      quoteDate: result.date,
      unit: result.unit,
    }));
  } catch (error) {
    console.error(JSON.stringify({
      connectivity: "FAIL",
      error: error instanceof Error ? error.message : "MNB_ERROR",
    }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMnbLiveCheck();
}
