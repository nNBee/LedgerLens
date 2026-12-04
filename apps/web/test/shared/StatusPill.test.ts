import assert from "node:assert/strict";
import test from "node:test";
import { getStatusPresentation } from "../../src/shared/statusPresentation";

test("file statuses share the English labels and tones", () => {
  const expected = {
    queued: { label: "Queued", tone: "gray" },
    processing: { label: "Processing", tone: "blue" },
    imported: { label: "Imported", tone: "green" },
    duplicate: { label: "Already exists", tone: "amber" },
    failed: { label: "Failed", tone: "red" },
    conflict: { label: "Conflict", tone: "red" },
  } as const;
  for (const [status, presentation] of Object.entries(expected)) {
    assert.deepEqual(getStatusPresentation("file", status as keyof typeof expected), presentation);
  }
});

test("package statuses reuse visual tones while keeping package-specific labels", () => {
  const expected = {
    queued: { label: "Queued", tone: "gray" },
    processing: { label: "Processing", tone: "blue" },
    completed: { label: "Completed", tone: "green" },
    completed_with_errors: { label: "Completed with errors", tone: "amber" },
  } as const;
  for (const [status, presentation] of Object.entries(expected)) {
    assert.deepEqual(getStatusPresentation("package", status as keyof typeof expected), presentation);
  }
});
