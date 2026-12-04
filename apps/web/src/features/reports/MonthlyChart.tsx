import { useEffect, useId, useState } from "react";
import type { MonthlyReport } from "@ledgerlens/contracts";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { monthlyChartModel, type MonthlyChartDatum } from "./chartScale";
import { formatMoney, monthLabel } from "../../shared/format";
import styles from "./MonthlyChart.module.css";

const INCOMING = "#009B83";
const OUTGOING = "#008ED6";
function MonthValues({ month }: { month: MonthlyChartDatum | MonthlyReport["months"][number] }) {
  return <>
    <p className={styles.tooltipTitle}>{monthLabel(month.month)}</p>
    <dl className={styles.values}>
      <div><dt>Incoming</dt><dd>{formatMoney(month.incomingHuf, "HUF")}</dd></div>
      <div><dt>Outgoing</dt><dd>{formatMoney(month.outgoingHuf, "HUF")}</dd></div>
    </dl>
  </>;
}
function ExactTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: MonthlyChartDatum }[] }) {
  const month = payload?.[0]?.payload;
  return active && month ? <div className={styles.tooltip} data-testid="monthly-tooltip"><MonthValues month={month} /></div> : null;
}

export function MonthlyChart({ report }: { report: MonthlyReport }) {
  const model = monthlyChartModel(report);
  const instructionsId = useId();
  const selectId = useId();
  const [tooltipPortal, setTooltipPortal] = useState<HTMLDivElement | null>(null);
  const [selectedMonth, setSelectedMonth] = useState("");
  const [touchPointer, setTouchPointer] = useState(() => window.matchMedia("(hover: none), (pointer: coarse)").matches);
  useEffect(() => {
    const media = window.matchMedia("(hover: none), (pointer: coarse)");
    const update = () => setTouchPointer(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const selected = report.months.find(month => month.month === selectedMonth);
  return <div className={styles.wrap}>
    <div className={styles.legend} aria-label="Chart legend">
      <span><i className={styles.outgoingKey} aria-hidden="true" />Outgoing</span>
      <span><i className={styles.incomingKey} aria-hidden="true" />Incoming</span>
    </div>
    <p className={styles.axisTitle}>Amount (HUF)</p>
    <p id={instructionsId} className={styles.hint}>Hover over or tap a data point to see exact monthly values. Use the chart arrow keys or the month selector to navigate with a keyboard.</p>
    <div className={styles.plotArea}>
    <div className={styles.chartScroll} data-testid="monthly-chart-scroll">
      <div className={styles.chartFrame} style={{ minWidth: model.minimumWidth }}>
        <ResponsiveContainer width="100%" height={320} debounce={20}>
          <LineChart data={model.data} margin={{ top: 14, right: 18, bottom: 24, left: 0 }} accessibilityLayer
            aria-label="Monthly incoming and outgoing amounts" aria-describedby={instructionsId}>
            <CartesianGrid vertical={false} stroke="#e5edf1" />
            <XAxis dataKey="month" tickFormatter={monthLabel} tickLine={false} axisLine={false} minTickGap={24}
              interval="preserveStartEnd" tickMargin={12} height={35} tick={{ className: "monthly-x-tick", fill: "#536671", fontSize: 12 }}
              label={{ value: "Month", position: "insideBottomRight", offset: -18, fill: "#536671", fontSize: 12 }} padding={{ left: 12, right: 12 }} />
            <YAxis type="number" domain={[0, 1]} ticks={model.ticks.map(tick => tick.coordinate)} interval={0}
              tickFormatter={model.tickLabel} width={model.axisWidth} tickLine={false} axisLine={false}
              tick={{ className: "monthly-y-tick", fill: "#536671", fontSize: 12 }} />
            {model.hasNegative && <ReferenceLine y={model.zero} stroke="#536671" strokeWidth={1.5} data-testid="monthly-zero-line" />}
            <Tooltip content={<ExactTooltip />} portal={tooltipPortal ?? undefined}
              wrapperStyle={{ position: "absolute", top: 12, right: 8, maxWidth: "calc(100% - 16px)", pointerEvents: "none", zIndex: 2 }} trigger={touchPointer ? "click" : "hover"} isAnimationActive={false}
              cursor={{ stroke: "#a7bbc7", strokeDasharray: "3 3" }} />
            <Line name="Outgoing" type="linear" dataKey="outgoingCoordinate" stroke={OUTGOING} strokeWidth={2.5}
              dot={model.data.length === 1 ? { r: 3, fill: "#fff", strokeWidth: 2 } : false} activeDot={{ r: 6, fill: OUTGOING, stroke: "#fff", strokeWidth: 2 }} isAnimationActive={false} />
            <Line name="Incoming" type="linear" dataKey="incomingCoordinate" stroke={INCOMING} strokeWidth={2.5} strokeDasharray="6 4"
              dot={model.data.length === 1 ? { r: 3, fill: "#fff", strokeWidth: 2 } : false} activeDot={{ r: 6, fill: INCOMING, stroke: "#fff", strokeWidth: 2 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
    <div className={styles.tooltipHost} ref={setTooltipPortal} />
    </div>
    <p className={styles.scrollHint}>Scroll horizontally to view long chart labels.</p>
    <div className={styles.monthPicker}>
      <label htmlFor={selectId}>Exact monthly values</label>
      <select id={selectId} value={selected?.month ?? ""} onChange={event => setSelectedMonth(event.target.value)}>
        <option value="">Select a month</option>
        {report.months.map(month => <option key={month.month} value={month.month}>{monthLabel(month.month)}</option>)}
      </select>
      <div className={styles.selectedValues} role="status" aria-live="polite">{selected && <MonthValues month={selected} />}</div>
    </div>
    <details className={styles.alternative}>
      <summary>View chart data as a table</summary>
      <div className={styles.tableScroll}><table>
        <caption>Monthly totals by direction</caption>
        <thead><tr><th scope="col">Month</th><th scope="col">Incoming HUF</th><th scope="col">Outgoing HUF</th></tr></thead>
        <tbody>{report.months.map(month => <tr key={month.month}><th scope="row">{monthLabel(month.month)}</th><td className={styles.amount}>{formatMoney(month.incomingHuf, "HUF")}</td><td className={styles.amount}>{formatMoney(month.outgoingHuf, "HUF")}</td></tr>)}</tbody>
      </table></div>
    </details>
  </div>;
}
