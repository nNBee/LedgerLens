import { randomUUID, createHash } from "node:crypto";
import { appendFile, chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type MeasurementIdentity = { importId?: string; fileId?: string };
export type LlmUsageMeasurement = {
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  costUsd: number | null;
};

export type MeasurementEvent = Record<string, unknown> & {
  type: string;
  at: string;
  runId: string;
};

export type MnbObservation = {
  statusCode: number | null;
  responseBody: string | null;
  outcome: "success" | "error";
  errorCode?: string;
  elapsedMs: number;
};

/** Small append-only local evidence log. Write failures are visible but never escape into invoice processing. */
export class LocalRunMeasurement {
  readonly runId: string;
  private failed = false;
  private failureReported = false;
  private importRun: { importId: string; expectedFileIds: Set<string>; terminalFileIds: Set<string>;
    pendingFileIds: Set<string>; completed: boolean; completing?: Promise<boolean> } | undefined;

  constructor(private readonly directory: string, options: { runId?: string; onFailure?: () => void } = {}) {
    this.runId = options.runId ?? randomUUID();
    this.onFailure = options.onFailure ?? (() => console.error("LOCAL_MEASUREMENT_INCOMPLETE: local evidence could not be written."));
  }

  private readonly onFailure: () => void;

  private reportFailure() {
    this.failed = true;
    if (!this.failureReported) {
      this.failureReported = true;
      this.onFailure();
    }
  }

  async beginImport(importId: string, fileIds: readonly string[]) {
    const uniqueFileIds = new Set(fileIds);
    if (!importId || !uniqueFileIds.size || uniqueFileIds.size !== fileIds.length) {
      this.reportFailure();
      return false;
    }
    if (this.importRun) {
      if (this.importRun.importId === importId && this.importRun.expectedFileIds.size === uniqueFileIds.size &&
          [...uniqueFileIds].every(id => this.importRun!.expectedFileIds.has(id))) return true;
      this.reportFailure();
      return false;
    }
    this.importRun = { importId, expectedFileIds: uniqueFileIds, terminalFileIds: new Set(), pendingFileIds: new Set(), completed: false };
    return this.record({ type: "run_started", importId, expectedFileIds: [...uniqueFileIds].sort(),
      expectedFileCount: uniqueFileIds.size });
  }

  async record(event: Record<string, unknown> & { type: string }) {
    const importId = typeof event.importId === "string" ? event.importId : undefined;
    if (importId && this.importRun && importId !== this.importRun.importId) {
      this.reportFailure();
      return false;
    }
    const fileId = typeof event.fileId === "string" ? event.fileId : undefined;
    if (this.importRun && (event.type === "file_result" || fileId !== undefined) &&
        (importId !== this.importRun.importId || fileId === undefined || !this.importRun.expectedFileIds.has(fileId) ||
          (event.type === "file_result" && (this.importRun.terminalFileIds.has(fileId) || this.importRun.pendingFileIds.has(fileId))))) {
      this.reportFailure();
      return false;
    }
    const terminalFileId = event.type === "file_result" && typeof event.fileId === "string" ? event.fileId : undefined;
    if (terminalFileId && this.importRun) this.importRun.pendingFileIds.add(terminalFileId);
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await chmod(this.directory, 0o700);
      await appendFile(join(this.directory, "events.jsonl"), `${JSON.stringify({
        ...event, at: new Date().toISOString(), runId: this.runId,
      })}\n`, { encoding: "utf8", mode: 0o600 });
      await chmod(join(this.directory, "events.jsonl"), 0o600);
      if (event.type === "file_result" && this.importRun && typeof event.fileId === "string") {
        this.importRun.terminalFileIds.add(event.fileId);
        this.importRun.pendingFileIds.delete(event.fileId);
      }
      return true;
    } catch {
      if (terminalFileId && this.importRun) this.importRun.pendingFileIds.delete(terminalFileId);
      this.reportFailure();
      return false;
    }
  }

  async recordMnb(identity: MeasurementIdentity, observation: MnbObservation) {
    let evidence: { evidenceId: string; sha256: string } | undefined;
    if (observation.responseBody !== null) {
      try {
        const evidenceId = randomUUID();
        const directory = join(this.directory, "mnb-responses");
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await chmod(directory, 0o700);
        const responsePath = join(directory, `${evidenceId}.xml`);
        await writeFile(responsePath, observation.responseBody, { encoding: "utf8", mode: 0o600, flag: "wx" });
        await chmod(responsePath, 0o600);
        evidence = { evidenceId, sha256: createHash("sha256").update(observation.responseBody).digest("hex") };
      } catch {
        this.reportFailure();
      }
    }
    const logged = await this.record({
      type: "mnb_request", ...identity, statusCode: observation.statusCode,
      outcome: observation.outcome, errorCode: observation.errorCode ?? null,
      elapsedMs: observation.elapsedMs, responseEvidence: evidence ?? null,
    });
    return logged && (observation.responseBody === null || evidence !== undefined);
  }

  /** Store sensitive replay material only in the protected, ignored measurement directory. */
  async recordLlmAttemptEvidence(identity: MeasurementIdentity, attempt: number, evidence: Record<string, unknown>) {
    if (!identity.importId || !identity.fileId || !Number.isSafeInteger(attempt) || attempt < 1) {
      this.reportFailure();
      return false;
    }
    try {
      const evidenceDirectory = join(this.directory, "llm-attempts");
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await chmod(this.directory, 0o700);
      await mkdir(evidenceDirectory, { recursive: true, mode: 0o700 });
      await chmod(evidenceDirectory, 0o700);
      const evidenceId = randomUUID();
      const serialized = JSON.stringify({ schemaVersion: 1, runId: this.runId, ...identity, attempt, ...evidence });
      const evidencePath = join(evidenceDirectory, `${evidenceId}.json`);
      await writeFile(evidencePath, serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
      await chmod(evidencePath, 0o600);
      const sha256 = createHash("sha256").update(serialized).digest("hex");
      return await this.record({ type: "llm_attempt_evidence", ...identity, attempt,
        evidenceId, sha256, file: `llm-attempts/${evidenceId}.json` });
    } catch {
      this.reportFailure();
      return false;
    }
  }

  /** A rejected PDF preflight is not a model attempt; retain its snapshot separately. */
  async recordPdfPreflightEvidence(identity: MeasurementIdentity, snapshot: unknown, code: string) {
    if (!identity.importId || !identity.fileId) { this.reportFailure(); return false; }
    try {
      const folder = join(this.directory, "pdf-preflight");
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await chmod(this.directory, 0o700);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await chmod(folder, 0o700);
      const evidenceId = randomUUID();
      const serialized = JSON.stringify({ schemaVersion: 1, runId: this.runId, ...identity, code, pdfSnapshot: snapshot });
      await writeFile(join(folder, `${evidenceId}.json`), serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
      return await this.record({ type: "pdf_preflight_evidence", ...identity, code, evidenceId,
        sha256: createHash("sha256").update(serialized).digest("hex"), file: `pdf-preflight/${evidenceId}.json` });
    } catch { this.reportFailure(); return false; }
  }

  async markComplete(importId: string) {
    const run = this.importRun;
    if (!run || run.importId !== importId || this.failed) {
      this.reportFailure();
      return false;
    }
    if (run.completed) return true;
    if (run.terminalFileIds.size !== run.expectedFileIds.size ||
        [...run.expectedFileIds].some(id => !run.terminalFileIds.has(id))) return false;
    if (run.completing) return run.completing;
    run.completing = this.record({ type: "run_complete", importId, expectedFileIds: [...run.expectedFileIds].sort(),
      expectedFileCount: run.expectedFileIds.size, terminalFileCount: run.terminalFileIds.size })
      .then(ok => { run.completed = ok; return ok; })
      .finally(() => { run.completing = undefined; });
    return run.completing;
  }

  get incomplete() { return this.failed; }
}

/** A shareable report must have an explicit completion marker and no logging failures. */
export function measurementIsComplete(events: readonly unknown[]) {
  const starts = new Map<string, Record<string, unknown>>();
  const terminalFileIds = new Map<string, Map<string, number>>();
  const completions: Record<string, unknown>[] = [];
  const runIds = new Set<string>();
  for (const value of events) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const event = value as Record<string, unknown>;
    if (event.type === "measurement_write_failure") return false;
    if (typeof event.runId !== "string") return false;
    runIds.add(event.runId);
    if (event.type === "run_started") {
      if (starts.has(event.runId)) return false;
      starts.set(event.runId, event);
    }
    if (event.type === "file_result" && typeof event.fileId === "string") {
      const ids = terminalFileIds.get(event.runId) ?? new Map<string, number>();
      ids.set(event.fileId, (ids.get(event.fileId) ?? 0) + 1);
      terminalFileIds.set(event.runId, ids);
    }
    if (event.type === "run_complete") completions.push(event);
  }
  if (completions.length !== 1 || runIds.size !== 1) return false;
  const completion = completions[0];
  const runId = String(completion.runId);
  const started = starts.get(runId);
  const terminal = terminalFileIds.get(runId) ?? new Map<string, number>();
  if (!started || typeof completion.importId !== "string" || completion.importId !== started.importId ||
      typeof started.importId !== "string" || !Array.isArray(started.expectedFileIds) ||
      !Array.isArray(completion.expectedFileIds) || !started.expectedFileIds.every(id => typeof id === "string") ||
      !completion.expectedFileIds.every(id => typeof id === "string")) return false;
  const expected = new Set(started.expectedFileIds);
  const marked = new Set(completion.expectedFileIds);
  const terminalStatuses = new Set(["imported", "duplicate", "conflict", "failed"]);
  const runResults = events.filter((value) => value && typeof value === "object" && !Array.isArray(value) &&
    (value as Record<string, unknown>).type === "file_result" && (value as Record<string, unknown>).runId === runId) as
    Record<string, unknown>[];
  return started.expectedFileIds.length === expected.size && completion.expectedFileIds.length === marked.size &&
    expected.size > 0 && expected.size === started.expectedFileCount &&
    expected.size === completion.expectedFileCount && expected.size === completion.terminalFileCount &&
    expected.size === terminal.size && expected.size === marked.size && runResults.length === expected.size &&
    runResults.every(event => event.importId === completion.importId && typeof event.fileId === "string" &&
      terminalStatuses.has(String(event.status)) && terminal.get(event.fileId) === 1) &&
    [...expected].every(id => marked.has(id) && terminal.get(String(id)) === 1);
}

export function createLocalRunMeasurement(environment: Record<string, string | undefined> = process.env) {
  const directory = environment.LEDGERLENS_EVIDENCE_DIR?.trim();
  return directory ? new LocalRunMeasurement(directory) : undefined;
}

export function nullableUsage(value: unknown): LlmUsageMeasurement {
  const usage = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const details = usage.completion_tokens_details && typeof usage.completion_tokens_details === "object"
    ? usage.completion_tokens_details as Record<string, unknown> : {};
  const number = (candidate: unknown, integer = true) => typeof candidate === "number" && Number.isFinite(candidate) &&
    candidate >= 0 && (!integer || Number.isSafeInteger(candidate)) ? candidate : null;
  return {
    promptTokens: number(usage.prompt_tokens), completionTokens: number(usage.completion_tokens),
    reasoningTokens: number(details.reasoning_tokens ?? usage.reasoning_tokens), costUsd: number(usage.cost, false),
  };
}
