import type { ImportFileStatus, ImportStatus } from "@ledgerlens/contracts";
import { getStatusPresentation } from "./statusPresentation";
import styles from "./StatusPill.module.css";

export function StatusPill({ kind, status }: {
  kind: "file";
  status: ImportFileStatus;
} | {
  kind: "package";
  status: ImportStatus;
}) {
  const presentation = kind === "file"
    ? getStatusPresentation("file", status as ImportFileStatus)
    : getStatusPresentation("package", status as ImportStatus);
  return <span className={`${styles.pill} ${styles[presentation.tone]}`} data-status-kind={kind} data-status={status}>
    {presentation.label}
  </span>;
}
