export type DashboardRefreshScope = "invoices" | "reports";

export class DashboardRefreshScheduler {
  private pending = new Set<DashboardRefreshScope>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private forceAfterRun = false;
  private lastStartedAt = Number.NEGATIVE_INFINITY;
  private disposed = false;
  private activeScopes = new Set<DashboardRefreshScope>();
  private activeWaiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];
  private queuedWaiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];

  constructor(
    private readonly invalidate: (scopes: ReadonlySet<DashboardRefreshScope>) => Promise<void>,
    private readonly intervalMs = 5_000,
    private readonly now = () => Date.now(),
  ) {}

  enqueue(scope: DashboardRefreshScope): void {
    if (this.disposed) return;
    this.pending.add(scope);
    this.schedule(false);
  }

  enqueueAll(): void {
    if (this.disposed) return;
    this.pending.add("invoices");
    this.pending.add("reports");
    if (this.running) {
      this.forceAfterRun = true;
      this.clearTimer();
      return;
    }
    this.clearTimer();
    this.schedule(true);
  }

  requestAll(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      const activeCoversAll = this.running && this.activeScopes.has("invoices") && this.activeScopes.has("reports")
        && this.pending.size === 0 && !this.forceAfterRun;
      if (activeCoversAll) {
        this.activeWaiters.push(waiter);
        return;
      }
      this.pending.add("invoices");
      this.pending.add("reports");
      this.queuedWaiters.push(waiter);
      if (this.running) {
        this.forceAfterRun = true;
        this.clearTimer();
      } else {
        this.clearTimer();
        this.schedule(true);
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    this.pending.clear();
    for (const waiter of this.queuedWaiters.splice(0)) waiter.resolve();
  }

  private schedule(force: boolean): void {
    if (this.disposed || this.running || this.timer || this.pending.size === 0) return;
    const wait = force ? 0 : Math.max(0, this.intervalMs - (this.now() - this.lastStartedAt));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, wait);
  }

  private async run(): Promise<void> {
    if (this.disposed || this.running || this.pending.size === 0) return;
    const scopes = new Set(this.pending);
    this.pending.clear();
    this.running = true;
    this.activeScopes = scopes;
    this.activeWaiters = this.queuedWaiters.splice(0);
    this.lastStartedAt = this.now();
    let failure: unknown;
    try {
      await this.invalidate(scopes);
    } catch (error) {
      failure = error;
    } finally {
      const waiters = this.activeWaiters.splice(0);
      this.running = false;
      this.activeScopes.clear();
      const force = this.forceAfterRun;
      this.forceAfterRun = false;
      if (force && this.pending.size > 0) this.queuedWaiters.unshift(...waiters);
      else for (const waiter of waiters) failure === undefined ? waiter.resolve() : waiter.reject(failure);
      this.schedule(force);
    }
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
