import type { ImportFileStatus, ImportStatus } from "@ledgerlens/contracts";

export type StatusTone = "gray" | "blue" | "green" | "amber" | "red";

export interface StatusPresentation {
  label: string;
  tone: StatusTone;
}

const fileStatuses: Record<ImportFileStatus, StatusPresentation> = {
  queued: { label: "Queued", tone: "gray" },
  processing: { label: "Processing", tone: "blue" },
  imported: { label: "Imported", tone: "green" },
  duplicate: { label: "Already exists", tone: "amber" },
  failed: { label: "Failed", tone: "red" },
  conflict: { label: "Conflict", tone: "red" },
};

const packageStatuses: Record<ImportStatus, StatusPresentation> = {
  queued: { label: "Queued", tone: "gray" },
  processing: { label: "Processing", tone: "blue" },
  completed: { label: "Completed", tone: "green" },
  completed_with_errors: { label: "Completed with errors", tone: "amber" },
};

export function getStatusPresentation(kind: "file", status: ImportFileStatus): StatusPresentation;
export function getStatusPresentation(kind: "package", status: ImportStatus): StatusPresentation;
export function getStatusPresentation(kind: "file" | "package", status: ImportFileStatus | ImportStatus): StatusPresentation {
  return kind === "file" ? fileStatuses[status as ImportFileStatus] : packageStatuses[status as ImportStatus];
}
