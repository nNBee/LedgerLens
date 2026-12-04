import { FileError } from "../import/FileError";
import type { InvoiceListResponse } from "@ledgerlens/contracts";
import { formatMoney, monthLabel } from "../../shared/format";
import { StatusPill } from "../../shared/StatusPill";
import styles from "./InvoiceList.module.css";

function Amount({ amount, currency }: { amount: string; currency: string }) {
  return <span className={styles.amount}>{formatMoney(amount, currency)}</span>;
}

export function InvoiceList({ response, onPage }: { response: InvoiceListResponse; onPage: (offset: number) => void }) {
  const { page } = response;
  const start = page.total === 0 ? 0 : page.offset + 1;
  const end = Math.min(page.offset + response.items.length, page.total);
  return <>
    <div className={styles.cards}>
      {response.items.map((item) => item.kind === "failed_file" ? <article className={`${styles.card} ${styles.failed}`} key={item.fileId}>
        <div className={styles.cardHead}><h3>{item.filename}</h3><StatusPill kind="file" status="failed" /></div>
        <FileError className={styles.errorText} error={item.error} />
        <p className={styles.meta}>Recorded: <time dateTime={item.recordedAt}>{new Date(item.recordedAt).toLocaleString("en-GB")}</time></p>
      </article> : <article className={styles.card} key={item.invoiceId}>
        <div className={styles.cardHead}><div><h3>{item.fields.invoiceNumber}</h3><p>{item.fields.partner} · {item.fields.direction === "incoming" ? "Incoming" : "Outgoing"}</p></div><span className={styles.conversionBadge}>{item.conversion.status === "not_applicable" ? "HUF" : "Converted"}</span></div>
        <dl className={styles.fields}>
          <div><dt>Issuer</dt><dd>{item.fields.issuerName}</dd></div><div><dt>Issuer tax ID</dt><dd>{item.fields.issuerTaxId}</dd></div>
          <div><dt>Buyer</dt><dd>{item.fields.buyerName}</dd></div><div><dt>Buyer tax ID</dt><dd>{item.fields.buyerTaxId}</dd></div>
          <div><dt>Issue date</dt><dd>{item.fields.issueDate}</dd></div><div><dt>Performance date</dt><dd>{item.fields.performanceDate}</dd></div>
          <div><dt>Due date</dt><dd>{item.fields.dueDate}</dd></div><div><dt>Gross amount</dt><dd><Amount amount={item.fields.grossAmount} currency={item.fields.currency} /></dd></div>
          <div><dt>Exchange rate</dt><dd>{item.conversion.rate === null ? "N/A" : item.conversion.rate}</dd></div>
          <div><dt>Rate unit</dt><dd>{item.conversion.unit === null ? "N/A" : item.conversion.unit}</dd></div>
          <div><dt>Rate date</dt><dd>{item.conversion.effectiveRateDate ?? "N/A"}</dd></div>
          <div><dt>Reporting month</dt><dd>{monthLabel(item.conversion.reportingMonth)}</dd></div>
          <div><dt>Reported HUF</dt><dd><Amount amount={item.conversion.grossHuf} currency="HUF" /></dd></div>
        </dl>
        <details className={styles.details}>
          <summary>Evidence and processing details</summary>
          <p className={styles.meta}>Recorded: <time dateTime={item.recordedAt}>{new Date(item.recordedAt).toLocaleString("en-GB")}</time></p>
          <p className={styles.meta}>Processing version: {item.processing.version} · Model: {item.processing.model} · Provider: {item.processing.provider}</p>
          <ul className={styles.evidence}>{item.evidence.map((entry, index) => <li key={`${entry.sourceId}-${entry.start}-${index}`}><strong>{fieldLabels[entry.field]}</strong> · {entry.kind === "context" ? "context" : "value"} · Page {entry.page} · {entry.sourceId} · “{entry.quote}”</li>)}</ul>
        </details>
      </article>)}
    </div>
    <nav className={styles.pagination} aria-label="Invoice list pagination">
      <span>{start}–{end} / {page.total} rows</span>
      <div>
        <button type="button" disabled={page.offset === 0} onClick={() => onPage(Math.max(0, page.offset - page.limit))}>Previous</button>
        <button type="button" disabled={page.nextOffset === null} onClick={() => page.nextOffset !== null && onPage(page.nextOffset)}>Next</button>
      </div>
    </nav>
  </>;
}

const fieldLabels: Record<string, string> = {
  invoiceNumber: "Invoice number", issuerName: "Issuer name", issuerTaxId: "Issuer tax ID", buyerName: "Buyer name", buyerTaxId: "Buyer tax ID",
  issueDate: "Issue date", performanceDate: "Performance date", dueDate: "Due date", grossAmount: "Gross amount", currency: "Currency",
  direction: "Direction", partner: "Partner",
};
