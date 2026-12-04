import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";
import { DashboardRefreshScheduler, type DashboardRefreshScope } from "../../src/app/dashboardRefresh";

test("coalesces scopes and does not postpone a refresh under continuous file results", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls: string[][] = [];
  const scheduler = new DashboardRefreshScheduler(async scopes => { calls.push([...scopes].sort()); }, 5_000);
  try {
    scheduler.enqueue("invoices");
    scheduler.enqueue("reports");
    await mock.timers.tick(0);
    assert.deepEqual(calls, [["invoices", "reports"]]);
    for (let i = 0; i < 5; i++) {
      await mock.timers.tick(900);
      scheduler.enqueue(i % 2 ? "reports" : "invoices");
    }
    assert.equal(calls.length, 1);
    await mock.timers.tick(500);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], ["invoices", "reports"]);
  } finally {
    scheduler.dispose();
    mock.timers.reset();
  }
});

test("overlapping manual refreshes join the same in-flight all-source refresh", async () => {
  let resolveFirst!: () => void;
  const first = new Promise<void>(resolve => { resolveFirst = resolve; });
  let notifyFirst!: () => void;
  const firstStarted = new Promise<void>(resolve => { notifyFirst = resolve; });
  const calls: string[][] = [];
  const scheduler = new DashboardRefreshScheduler(async scopes => {
    calls.push([...scopes].sort());
    notifyFirst();
    await first;
  }, 5_000);
  try {
    const firstRequest = scheduler.requestAll();
    await firstStarted;
    const secondRequest = scheduler.requestAll();
    assert.equal(calls.length, 1);
    resolveFirst();
    await Promise.all([firstRequest, secondRequest]);
    assert.deepEqual(calls, [["invoices", "reports"]]);
  } finally {
    scheduler.dispose();
  }
});

test("import result and terminal state during manual refresh preserve a final all-source refresh", async () => {
  let resolveFirst!: () => void;
  const first = new Promise<void>(resolve => { resolveFirst = resolve; });
  let notifyFirst!: () => void;
  const firstStarted = new Promise<void>(resolve => { notifyFirst = resolve; });
  let notifySecond!: () => void;
  const secondStarted = new Promise<void>(resolve => { notifySecond = resolve; });
  const calls: string[][] = [];
  let invocation = 0;
  const scheduler = new DashboardRefreshScheduler(async scopes => {
    calls.push([...scopes].sort());
    if (invocation++ === 0) { notifyFirst(); await first; }
    else notifySecond();
  }, 5_000);
  try {
    const manual = scheduler.requestAll();
    await firstStarted;
    scheduler.enqueue("invoices");
    scheduler.enqueue("reports");
    scheduler.enqueueAll();
    resolveFirst();
    await secondStarted;
    assert.deepEqual(calls, [["invoices", "reports"], ["invoices", "reports"]]);
    await manual;
  } finally {
    scheduler.dispose();
  }
});

test("ordinary invalidation keeps its scope and disposal cancels scheduled work", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls: DashboardRefreshScope[][] = [];
  const scheduler = new DashboardRefreshScheduler(async scopes => { calls.push([...scopes]); }, 5_000);
  try {
    scheduler.enqueue("invoices");
    await mock.timers.tick(0);
    scheduler.enqueue("invoices");
    scheduler.enqueue("invoices");
    scheduler.dispose();
    await mock.timers.tick(10_000);
    assert.deepEqual(calls, [["invoices"]]);
  } finally { mock.timers.reset(); }
});
