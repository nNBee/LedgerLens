import { FileError } from "./FileError";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ImportStatusResponse } from "@ledgerlens/contracts";
import { HttpError, readJsonWithSignal } from "../../shared/api";
import { queryKeys } from "../../app/queryClient";
import { StatusPill } from "../../shared/StatusPill";
import {
  ACTIVE_IMPORT_STORAGE_KEY, countImportResults, formatImportResultSummary,
  isImportId, isTerminalImport, postImport, validateImportFiles,
} from "./importUpload";
import styles from "./ImportPanel.module.css";

function readStoredImportId(): { id: string | null; failed: boolean } {
  try {
    const stored = localStorage.getItem(ACTIVE_IMPORT_STORAGE_KEY);
    if (stored === null) return { id: null, failed: false };
    if (isImportId(stored)) return { id: stored, failed: false };
    localStorage.removeItem(ACTIVE_IMPORT_STORAGE_KEY);
    return { id: null, failed: false };
  } catch { return { id: null, failed: true }; }
}

function saveImportId(id: string | null): boolean {
  try {
    if (id) localStorage.setItem(ACTIVE_IMPORT_STORAGE_KEY, id);
    else localStorage.removeItem(ACTIVE_IMPORT_STORAGE_KEY);
    return true;
  } catch { return false; }
}

function connectionPollError(): string {
  return "Connection interrupted. The last status was kept; checking will continue.";
}

export function ImportPanel({ onImportedResult, onFailedResult, onTerminal }: {
  onImportedResult: () => void;
  onFailedResult: () => void;
  onTerminal: () => void;
}) {
  const uploadLock = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [initialStorage] = useState(readStoredImportId);
  const [activeImportId, setActiveImportId] = useState<string | null>(initialStorage.id);
  const [phase, setPhase] = useState<"idle" | "uploading" | "tracking">(initialStorage.id ? "tracking" : "idle");
  const [files, setFiles] = useState<File[]>([]);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [storageWarning, setStorageWarning] = useState(initialStorage.failed);
  const [packageResult, setPackageResult] = useState<ImportStatusResponse | null>(null);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [trackingStopped, setTrackingStopped] = useState(false);
  const observedStatuses = useRef<{ importId: string | null; files: Map<string, string> }>({ importId: null, files: new Map() });
  const terminalHandledFor = useRef<string | null>(null);
  const uploadBusy = phase === "uploading";
  const trackingBusy = activeImportId !== null;
  const busy = uploadBusy || trackingBusy;
  const statusQuery = useQuery({
    queryKey: queryKeys.imports.status(activeImportId ?? ""),
    queryFn: ({ signal }) => readJsonWithSignal<ImportStatusResponse>(
      `/api/imports/${encodeURIComponent(activeImportId ?? "")}`, signal,
    ),
    enabled: Boolean(activeImportId) && !trackingStopped,
    retry: false,
    refetchInterval: query => {
      if (!activeImportId || trackingStopped || (query.state.data && isTerminalImport(query.state.data.status))) return false;
      if (query.state.error) {
        const error = query.state.error;
        return error instanceof TypeError || (error instanceof HttpError && error.status >= 500) ? 5_000 : false;
      }
      return 2_000;
    },
  });

  useEffect(() => {
    if (!activeImportId || !statusQuery.data) return;
    setTrackingError(null);
    const observed = observedStatuses.current;
    if (observed.importId !== activeImportId) {
      observed.importId = activeImportId;
      observed.files = new Map();
    }
    for (const file of statusQuery.data.files) {
      const previous = observed.files.get(file.fileId);
      if (file.status === "imported" && previous !== "imported") onImportedResult();
      if (file.status === "failed" && previous !== "failed") onFailedResult();
      observed.files.set(file.fileId, file.status);
    }
  }, [activeImportId, onFailedResult, onImportedResult, statusQuery.data, statusQuery.error]);

  useEffect(() => {
    if (!activeImportId || !statusQuery.data || !isTerminalImport(statusQuery.data.status)) return;
    if (terminalHandledFor.current === activeImportId) return;
    terminalHandledFor.current = activeImportId;
    setPackageResult(statusQuery.data);
    setActiveImportId(null);
    setPhase("idle");
    setTrackingStopped(false);
    setTrackingError(null);
    if (!saveImportId(null)) setStorageWarning(true);
    onTerminal();
  }, [activeImportId, onTerminal, statusQuery.data]);

  useEffect(() => {
    if (!activeImportId || !statusQuery.error) return;
    const error = statusQuery.error;
    if (error instanceof HttpError && error.status === 404) {
      setActiveImportId(null);
      setPhase("idle");
      setPackageResult(null);
      setTrackingError("This import could not be found. Tracking has stopped.");
      if (!saveImportId(null)) setStorageWarning(true);
      return;
    }
    if (error instanceof TypeError || (error instanceof HttpError && error.status >= 500)) {
      setTrackingError(connectionPollError());
      return;
    }
    setTrackingStopped(true);
    setTrackingError(error instanceof HttpError
      ? "Could not retrieve import status. Tracking has stopped; you can retry manually."
      : "Could not read the import response. Tracking has stopped; you can retry manually.");
  }, [activeImportId, statusQuery.error]);

  const onFilesChange = (selected: FileList | null) => {
    const next = selected ? Array.from(selected) : [];
    setFiles(next);
    setSelectionError(next.length ? validateImportFiles(next) : null);
    setUploadError(null);
  };

  const startUpload = async () => {
    const validation = validateImportFiles(files);
    setSelectionError(validation);
    if (validation || busy || uploadLock.current) return;
    uploadLock.current = true;
    setUploadError(null);
    setUploadProgress(0);
    setPhase("uploading");
    try {
      const accepted = await postImport(files, setUploadProgress);
      setPackageResult(null);
      if (!saveImportId(accepted.importId)) setStorageWarning(true);
      else setStorageWarning(false);
      setActiveImportId(accepted.importId);
      setPhase("tracking");
      setTrackingStopped(false);
      setTrackingError(null);
      setFiles([]);
      setSelectionError(null);
      const input = document.getElementById("invoice-pdf-files") as HTMLInputElement | null;
      if (input) input.value = "";
    } catch (error) {
      setPhase("idle");
      setUploadError(error instanceof Error ? error.message : "Upload failed.");
    } finally { uploadLock.current = false; }
  };

  const retryTracking = () => {
    setTrackingError(null);
    setTrackingStopped(false);
  };

  const displayed = statusQuery.data ?? packageResult;
  const finished = displayed?.files.filter(file => ["imported", "duplicate", "conflict", "failed"].includes(file.status)).length ?? 0;
  const resultCounts = displayed && isTerminalImport(displayed.status) ? countImportResults(displayed.files) : null;
  const allDuplicates = Boolean(resultCounts && displayed && displayed.files.length > 0 && resultCounts.duplicate === displayed.files.length);

  return <section className={styles.panel} aria-labelledby="upload-heading">
    <div className={styles.header}><div><h2 id="upload-heading">Upload invoices</h2>
      <p id="upload-limits">PDF only · Up to 100 files · 25 MiB per file · 500 MiB total</p></div></div>
    <div className={styles.form}>
      <input ref={fileInput} hidden className={styles.nativeInput} tabIndex={-1} aria-hidden="true" id="invoice-pdf-files" type="file" accept="application/pdf,.pdf" multiple disabled={busy}
        aria-label="Select PDF files" aria-describedby={selectionError ? "upload-limits upload-selection-error" : "upload-limits"} onChange={event => onFilesChange(event.currentTarget.files)} />
      <div className={styles.fileSelection}>
      <button type="button" className={styles.chooseFiles} disabled={busy} onClick={() => fileInput.current?.click()}
        aria-describedby={`file-selection-status upload-limits${selectionError ? " upload-selection-error" : ""}`}>Browse files</button>
      <p id="file-selection-status" className={styles.selection} role="status">{files.length
        ? `${files.length.toLocaleString("en-GB")} files · ${(files.reduce((sum, file) => sum + file.size, 0) / (1024 * 1024)).toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MiB`
        : "No files selected"}</p>
      </div>
      {selectionError && <p className={styles.error} id="upload-selection-error" role="alert">{selectionError}</p>}
      <button type="button" className={styles.submit} disabled={busy || files.length === 0 || Boolean(selectionError)} onClick={() => void startUpload()}>
        {uploadBusy ? "Uploading…" : trackingBusy ? "Processing…" : "Start upload"}
      </button>
    </div>

    {uploadBusy && <div className={styles.progress} aria-live="polite">
      <p role="status">Uploading: {uploadProgress}%</p><progress max="100" value={uploadProgress} aria-label="Upload progress" />
      <p className={styles.hint}>Track processing progress below after the upload.</p>
    </div>}
    {uploadError && <p className={styles.error} role="alert">{uploadError}</p>}
    {storageWarning && <p className={styles.warning} role="status">Browser storage is unavailable. Import tracking will continue in this session but may not survive a page refresh.</p>}
    {activeImportId && !displayed && <p className={styles.progress} role="status">Upload received. Loading processing status…</p>}
    {activeImportId && displayed && !isTerminalImport(displayed.status) && <p className={styles.hint} role="status">Processing… — reports include invoices imported so far.</p>}
    {trackingError && <div className={styles.errorBox} role="alert"><p>{trackingError}</p>
      {activeImportId && trackingStopped && <button type="button" onClick={retryTracking}>Retry status check</button>}
    </div>}
    {trackingError && !activeImportId && <p className={styles.notice} role="status">The import ID was cleared. You can start a new upload.</p>}
    {displayed && <div className={styles.results}>
      <div className={styles.resultHeading}><h3>{packageResult ? "Latest import result" : "Import processing"}</h3>
        <StatusPill kind="package" status={displayed.status} /></div>
      <p className={styles.hint}>{finished} / {displayed.files.length} files completed</p>
      {resultCounts && allDuplicates && <div className={styles.duplicateSummary} role="status" aria-live="polite" aria-atomic="true">
        <strong>{displayed.files.length === 1
          ? "This invoice is already in the database."
          : "These invoices are already in the database."}</strong>
        <p>{displayed.files.length === 1
          ? "No new copy was saved; reports are unchanged."
          : "No new copies were saved; reports are unchanged."}</p>
      </div>}
      {resultCounts && !allDuplicates && <p className={styles.resultSummary} role="status" aria-live="polite" aria-atomic="true">
        {formatImportResultSummary(resultCounts)}
      </p>}
      <ul className={styles.fileResults}>{displayed.files.map(file => <li key={file.fileId}>
        <div className={styles.fileRow}><span className={styles.filename}>{file.filename}</span><StatusPill kind="file" status={file.status} /></div>
        {file.status === "duplicate" && <p className={styles.duplicateExplanation}>The existing invoice was kept; no new record was created.</p>}
        {(file.status === "conflict" || file.status === "failed") && file.error && <FileError className={styles.error} error={file.error} />}
      </li>)}</ul>
    </div>}
  </section>;
}
