import type { MonthlyReport } from "@ledgerlens/contracts";
import { formatMoney } from "../../shared/format";

const COORDINATE_UNITS = 1_000_000_000n;
export function monthlyChartModel(report: MonthlyReport) {
  const amounts = report.months.flatMap(month => [BigInt(month.incomingHuf), BigInt(month.outgoingHuf)]);
  let min = 0n, max = 0n;
  for (const value of amounts) { if (value < min) min = value; if (value > max) max = value; }
  if (min === max) max = min + 1n;
  const desiredStep = (max - min + 3n) / 4n;
  const magnitude = 10n ** BigInt(desiredStep.toString().length - 1);
  const step = [1n, 2n, 5n, 10n].map(factor => factor * magnitude).find(value => value >= desiredStep)!;
  const floorDiv = (value: bigint, unit: bigint) => value >= 0n ? value / unit : -((-value + unit - 1n) / unit);
  const lower = floorDiv(min, step) * step;
  const upper = -floorDiv(-max, step) * step;
  const span = upper - lower;
  // Only this bounded, dimensionless ratio becomes Number. Original amounts never do.
  const coordinate = (value: bigint) => Number(((value - lower) * COORDINATE_UNITS) / span) / Number(COORDINATE_UNITS);
  const ticks: { coordinate: number; amount: string }[] = [];
  for (let value = lower; value <= upper; value += step) ticks.push({ coordinate: coordinate(value), amount: value.toString() });
  const axisWidth = Math.ceil(Math.max(48, ...ticks.map(tick => {
    const label = formatMoney(tick.amount);
    return (label.match(/\d/g)?.length ?? 0) * 7.5 + (label.match(/\s/g)?.length ?? 0) * 4 + (label.startsWith("-") ? 5 : 0) + 16;
  })));
  return {
    lower: lower.toString(), upper: upper.toString(), step: step.toString(), ticks, axisWidth,
    minimumWidth: axisWidth + 110,
    zero: coordinate(0n), hasNegative: min < 0n,
    data: report.months.map(month => ({ ...month, incomingCoordinate: coordinate(BigInt(month.incomingHuf)), outgoingCoordinate: coordinate(BigInt(month.outgoingHuf)) })),
    tickLabel: (value: number) => {
      const tick = ticks.find(item => Math.abs(item.coordinate - value) < 1e-10);
      return tick ? formatMoney(tick.amount) : "";
    },
  };
}
export type MonthlyChartDatum = ReturnType<typeof monthlyChartModel>["data"][number];
