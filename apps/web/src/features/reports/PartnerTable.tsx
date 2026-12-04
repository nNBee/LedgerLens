import type { PartnerReport } from "@ledgerlens/contracts";
import { formatMoney } from "../../shared/format";
import styles from "./PartnerTable.module.css";

export function PartnerTable({ report }: { report: PartnerReport }) {
  return <div className={styles.scroll} tabIndex={0} aria-label="Partner summary table, horizontally scrollable">
    <p className={styles.scrollHint}>Scroll horizontally to view the table on narrow screens.</p>
    <table className={styles.table}>
      <caption>Partner totals by direction</caption>
      <thead><tr><th scope="col">Direction</th>{report.partners.map((partner) => <th scope="col" key={partner.partnerId}>{partner.displayName}</th>)}</tr></thead>
      <tbody>
        <tr><th scope="row">Total incoming</th>{report.partners.map((partner) => <td className={styles.amount} key={partner.partnerId + "-in"}>{formatMoney(partner.incomingHuf, "HUF")}</td>)}</tr>
        <tr><th scope="row">Total outgoing</th>{report.partners.map((partner) => <td className={styles.amount} key={partner.partnerId + "-out"}>{formatMoney(partner.outgoingHuf, "HUF")}</td>)}</tr>
      </tbody>
    </table>
  </div>;
}
