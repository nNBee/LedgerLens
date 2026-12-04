import "@fontsource/plus-jakarta-sans/latin-400.css";
import "@fontsource/plus-jakarta-sans/latin-ext-400.css";
import "@fontsource/plus-jakarta-sans/latin-600.css";
import "@fontsource/plus-jakarta-sans/latin-ext-600.css";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { InvoiceListResponse, MonthlyReport, PartnerReport } from "@ledgerlens/contracts";
import type { UseQueryResult } from "@tanstack/react-query";
import { InvoiceList } from "../features/invoices/InvoiceList";
import { PartnerTable } from "../features/reports/PartnerTable";
import styles from "./Dashboard.module.css";
import { readJsonWithSignal } from "../shared/api";
import { ImportPanel } from "../features/import/ImportPanel";
import { DashboardRefreshScheduler } from "./dashboardRefresh";
import { queryClient, queryKeys } from "./queryClient";

const MonthlyChart = lazy(() => import("../features/reports/MonthlyChart").then(module => ({ default: module.MonthlyChart })));

function ResourcePanel<T>({
  title, query, isEmpty, children,
}: {
  title: string;
  query: UseQueryResult<T, Error>;
  isEmpty: (data: T) => boolean;
  children: (data: T) => ReactNode;
}) {
  const headingId = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-heading`;
  const data = query.data;
  const hasData = data !== undefined;
  const retry = () => { void query.refetch(); };
  return <section className={styles.panel} aria-labelledby={headingId}>
    <div className={styles.panelHeading}><h2 id={headingId}>{title}</h2></div>
    {!hasData && query.isPending && <p className={styles.state} role="status">Loading…</p>}
    {!hasData && query.isError && <div className={styles.error} role="alert"><p>Could not load data.</p><button onClick={retry} type="button">Retry</button></div>}
    {hasData && <>
      {query.isFetching && <p className={styles.state} role="status">Refreshing…</p>}
      {query.isError && <div className={styles.stale} role="alert"><p>Could not refresh data. Previously loaded data is still shown.</p><button onClick={retry} type="button">Retry</button></div>}
      {data !== undefined && (isEmpty(data) ? <p className={styles.empty}>No data to display.</p> : children(data))}
    </>}
  </section>;
}

function Dashboard() {
  const [invoiceOffset, setInvoiceOffset] = useState(0);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const restoreRefreshFocus = useRef(false);
  const monthly = useQuery({
    queryKey: queryKeys.monthly,
    queryFn: ({ signal }) => readJsonWithSignal<MonthlyReport>("/api/reports/monthly", signal),
  });
  const partners = useQuery({
    queryKey: queryKeys.partners,
    queryFn: ({ signal }) => readJsonWithSignal<PartnerReport>("/api/reports/partners", signal),
  });
  const invoices = useQuery({
    queryKey: queryKeys.invoices.page(20, invoiceOffset),
    queryFn: ({ signal }) => readJsonWithSignal<InvoiceListResponse>(`/api/invoices?limit=20&offset=${invoiceOffset}`, signal),
    placeholderData: previousData => previousData,
  });
  useEffect(() => {
    const page = invoices.data?.page;
    if (!page || invoices.isPlaceholderData) return;
    const validOffset = page.total === 0 ? 0 : invoiceOffset >= page.total
      ? Math.floor((page.total - 1) / page.limit) * page.limit
      : invoiceOffset;
    if (validOffset !== invoiceOffset) setInvoiceOffset(validOffset);
  }, [invoiceOffset, invoices.data, invoices.isPlaceholderData]);

  const scheduler = useMemo(() => new DashboardRefreshScheduler(async scopes => {
    const tasks: Promise<void>[] = [];
    const refresh = async (queryKey: readonly unknown[], exact = true) => {
      await queryClient.cancelQueries({ queryKey, exact });
      await queryClient.invalidateQueries({ queryKey, exact, refetchType: "active" });
    };
    if (scopes.has("invoices")) tasks.push(refresh(queryKeys.invoices.all, false));
    if (scopes.has("reports")) tasks.push(
      refresh(queryKeys.monthly),
      refresh(queryKeys.partners),
    );
    await Promise.allSettled(tasks);
  }), []);
  useEffect(() => () => scheduler.dispose(), [scheduler]);
  const onImportedResult = useCallback(() => { scheduler.enqueue("invoices"); scheduler.enqueue("reports"); }, [scheduler]);
  const onFailedResult = useCallback(() => scheduler.enqueue("invoices"), [scheduler]);
  const onTerminal = useCallback(() => scheduler.enqueueAll(), [scheduler]);
  const refreshAll = () => {
    if (manualRefreshing) return;
    restoreRefreshFocus.current = document.activeElement === refreshButton.current;
    setManualRefreshing(true);
    void scheduler.requestAll().catch(() => undefined).finally(() => setManualRefreshing(false));
  };
  useEffect(() => {
    if (manualRefreshing || !restoreRefreshFocus.current) return;
    if (document.activeElement === document.body) refreshButton.current?.focus();
    restoreRefreshFocus.current = false;
  }, [manualRefreshing]);

  return <main className={styles.shell}>
    <header className={styles.header}>
      <div className={styles.headerCopy}><p className={styles.eyebrow}>LedgerLens · invoice insights</p><h1>Invoices and reports</h1>
        <p className={styles.intro}>An overview of all successfully processed invoices.</p></div>
      <button ref={refreshButton} data-testid="dashboard-refresh" className={styles.primaryRefresh} type="button" disabled={manualRefreshing}
        onClick={refreshAll}>{manualRefreshing ? "Refreshing…" : "Refresh data"}</button>
    </header>
    <ImportPanel onImportedResult={onImportedResult} onFailedResult={onFailedResult} onTerminal={onTerminal} />
    <div className={styles.dashboard}>
      <ResourcePanel title="Monthly overview" query={monthly} isEmpty={data => data.months.length === 0}>
        {data => <Suspense fallback={<p role="status" className={styles.state}>Loading chart…</p>}><MonthlyChart report={data} /></Suspense>}
      </ResourcePanel>
      <ResourcePanel title="Partner summary" query={partners} isEmpty={data => data.partners.length === 0}>
        {data => <PartnerTable report={data} />}
      </ResourcePanel>
      <ResourcePanel title="Invoice list" query={invoices} isEmpty={data => data.items.length === 0}>
        {data => <InvoiceList response={data} onPage={setInvoiceOffset} />}
      </ResourcePanel>
    </div>
  </main>;
}

export function App() {
  return <QueryClientProvider client={queryClient}><Dashboard /></QueryClientProvider>;
}
