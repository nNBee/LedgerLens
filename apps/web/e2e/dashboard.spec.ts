import { expect, test, type Page } from "@playwright/test";

const monthly = { months: [
  { month: "2026-01", incomingHuf: "1250000", outgoingHuf: "-125" },
  { month: "2026-02", incomingHuf: "0", outgoingHuf: "90071992547409931234" },
  { month: "2026-03", incomingHuf: "-500", outgoingHuf: "1500" },
] };
const showcaseMonthly = { months: [
  { month: "2026-01", incomingHuf: "1250000", outgoingHuf: "-820000" },
  { month: "2026-02", incomingHuf: "0", outgoingHuf: "-575000" },
  { month: "2026-03", incomingHuf: "1890000", outgoingHuf: "-1200000" },
  { month: "2026-04", incomingHuf: "1450000", outgoingHuf: "-980000" },
  { month: "2026-05", incomingHuf: "2100000", outgoingHuf: "-1440000" },
  { month: "2026-06", incomingHuf: "1720000", outgoingHuf: "-1010000" },
] };
const partners = { partners: ["Northstar Trading Ltd. with a long name for narrow screens", "Beta Partner", "Gamma Partner", "Delta Partner"].map((displayName, i) => ({
  partnerId: `partner-${i}`, displayName, incomingHuf: `${i === 0 ? "900719925474099312345" : i * 100}`, outgoingHuf: `${i === 1 ? "-25" : i * 75}`,
})) };
const invoices = { items: [
  { kind: "invoice", invoiceId: "11111111-1111-4111-8111-111111111111", recordedAt: "2026-03-01T10:00:00.000Z",
    fields: { invoiceNumber: "INV-2026-001", issuerName: "Example Supplier", issuerTaxId: "HU12345678", buyerName: "Example Company", buyerTaxId: "12345678-2-12", issueDate: "2026-01-05", performanceDate: "2026-01-04", dueDate: "2026-02-12", grossAmount: "1250.50", currency: "EUR", direction: "incoming", partner: "Example Supplier" },
    conversion: { rate: "389.5", unit: "1", effectiveRateDate: "2026-01-02", grossHuf: "487070", reportingMonth: "2026-02", status: "converted" },
    processing: { version: "v1", model: "mock-model", provider: "mock" },
    evidence: [{ field: "grossAmount", kind: "value", page: 1, sourceId: "source-1", start: 5, end: 13, quote: "1250.50" }],
  },
  { kind: "failed_file", fileId: "22222222-2222-4222-8222-222222222222", recordedAt: "2026-03-02T10:00:00.000Z", filename: "synthetic-bad.pdf", status: "failed", error: { code: "PDF_INVALID", message: "The PDF could not be read." } },
], page: { limit: 20, offset: 0, total: 2, nextOffset: null } };

async function mockDashboard(page: Page) {
  let monthlyCalls = 0;
  let partnerCalls = 0;
  let invoiceCalls = 0;
  await page.route("**/api/reports/monthly", async (route) => { monthlyCalls++; await route.fulfill({ json: monthly }); });
  await page.route("**/api/reports/partners", async (route) => { partnerCalls++; await route.fulfill({ json: partners }); });
  await page.route("**/api/invoices?**", async (route) => { invoiceCalls++; await route.fulfill({ json: invoices }); });
  return { counts: () => ({ monthlyCalls, partnerCalls, invoiceCalls }) };
}

test("dashboard renders in approved order, retains exact values, and shows separate failed rows", async ({ page }) => {
  await mockDashboard(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Monthly overview" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Partner summary" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Invoice list" })).toBeVisible();
  const headings = await page.locator("main h2").allTextContents();
  expect(headings).toEqual(["Upload invoices", "Monthly overview", "Partner summary", "Invoice list"]);
  await expect(page.getByText("900,719,925,474,099,312,345 HUF").first()).toBeVisible();
  const failedFilePill = page.locator('[data-status-kind="file"][data-status="failed"]');
  await expect(failedFilePill).toHaveText("Failed");
  await expect(failedFilePill).toHaveCSS("background-color", "rgb(255, 240, 239)");
  await expect(failedFilePill).not.toHaveAttribute("tabindex");
  await expect(page.getByText("Failed file")).toHaveCount(0);
  await expect(page.getByText("Converted", { exact: true })).toBeVisible();
  await expect(page.getByText("The PDF could not be read.")).toBeVisible();
  await expect(page.getByText("Evidence and processing details")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start upload" })).toBeVisible();
  const screenshots = process.env.SCREENSHOT_DIR;
  if (screenshots) await page.screenshot({ path: `${screenshots}/dashboard-wide.png`, fullPage: true });
});

test("portfolio screenshot uses curated synthetic dashboard data", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/reports/monthly", route => route.fulfill({ json: showcaseMonthly }));
  await page.route("**/api/reports/partners", route => route.fulfill({ json: { partners: [
    { partnerId: "demo-1", displayName: "Northstar Office Supplies", incomingHuf: "3200000", outgoingHuf: "-1100000" },
    { partnerId: "demo-2", displayName: "Bluebird Consulting", incomingHuf: "2450000", outgoingHuf: "-3400000" },
    { partnerId: "demo-3", displayName: "Cedar Logistics", incomingHuf: "2760000", outgoingHuf: "-1525000" },
  ] } }));
  await page.route("**/api/invoices?**", route => route.fulfill({ json: {
    items: [
      {
        kind: "invoice", invoiceId: "11111111-1111-4111-8111-111111111111", recordedAt: "2026-06-18T10:00:00.000Z",
        fields: {
          invoiceNumber: "DEMO-2026-014", issuerName: "Northstar Office Supplies", issuerTaxId: "DEMO-ISSUER-001",
          buyerName: "LedgerLens Demo Company", buyerTaxId: "DEMO-BUYER-001", issueDate: "2026-06-12",
          performanceDate: "2026-06-12", dueDate: "2026-06-26", grossAmount: "1250.00", currency: "EUR",
          direction: "incoming", partner: "Northstar Office Supplies",
        },
        conversion: { rate: "389.5", unit: "1", effectiveRateDate: "2026-06-11", grossHuf: "486875", reportingMonth: "2026-06", status: "converted" },
        processing: { version: "demo-v1", model: "demo-model", provider: "demo-provider" },
        evidence: [],
      },
      {
        kind: "invoice", invoiceId: "22222222-2222-4222-8222-222222222222", recordedAt: "2026-06-17T10:00:00.000Z",
        fields: {
          invoiceNumber: "DEMO-2026-013", issuerName: "LedgerLens Demo Company", issuerTaxId: "DEMO-ISSUER-001",
          buyerName: "Bluebird Consulting", buyerTaxId: "DEMO-BUYER-002", issueDate: "2026-06-10",
          performanceDate: "2026-06-10", dueDate: "2026-06-24", grossAmount: "320000", currency: "HUF",
          direction: "outgoing", partner: "Bluebird Consulting",
        },
        conversion: { rate: null, unit: null, effectiveRateDate: null, grossHuf: "-320000", reportingMonth: "2026-06", status: "not_applicable" },
        processing: { version: "demo-v1", model: "demo-model", provider: "demo-provider" },
        evidence: [],
      },
    ],
    page: { limit: 20, offset: 0, total: 2, nextOffset: null },
  } }));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Invoices and reports" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Monthly overview" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Partner summary" })).toBeVisible();
  await expect(page.getByRole("application", { name: "Monthly incoming and outgoing amounts" })).toBeVisible();
  await expect(page.getByText("DEMO-2026-014")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  const screenshotDir = process.env.SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({ path: `${screenshotDir}/dashboard.png`, fullPage: true });
  }
});

test("report error stays distinct from zero and retry recovers only its own source", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/reports/monthly", async (route) => {
    calls++;
    if (calls === 1) await route.fulfill({ status: 503, json: { error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } } });
    else await route.fulfill({ json: monthly });
  });
  await page.route("**/api/reports/partners", (route) => route.fulfill({ json: partners }));
  await page.route("**/api/invoices?**", (route) => route.fulfill({ json: invoices }));
  await page.goto("/");
  const monthlySection = page.locator("section").filter({ has: page.getByRole("heading", { name: "Monthly overview" }) });
  await expect(monthlySection.getByRole("alert")).toBeVisible();
  await expect(page.getByText("No data to display.")).toHaveCount(0);
  await monthlySection.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("application", { name: "Monthly incoming and outgoing amounts" })).toBeVisible();
  expect(calls).toBe(2);
});

test("small viewport remains readable and exposes horizontal table scroll without clipping controls", async ({ page }) => {
  await mockDashboard(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Invoices and reports" })).toBeVisible();
  await expect(page.getByText("Northstar Trading Ltd. with a long name for narrow screens")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next" })).toBeVisible();
  const screenshotDir = process.env.SCREENSHOT_DIR;
  if (screenshotDir) await page.screenshot({ path: `${screenshotDir}/dashboard-narrow.png`, fullPage: true });
});

test("a truly empty dataset renders separate empty states", async ({ page }) => {
  let monthlyCalls = 0;
  let partnerCalls = 0;
  let invoiceCalls = 0;
  await page.route("**/api/reports/monthly", async (route) => { monthlyCalls++; await route.fulfill({ json: { months: [] } }); });
  await page.route("**/api/reports/partners", async (route) => { partnerCalls++; await route.fulfill({ json: { partners: [] } }); });
  await page.route("**/api/invoices?**", async (route) => { invoiceCalls++; await route.fulfill({ json: { items: [], page: { limit: 20, offset: 0, total: 0, nextOffset: null } } }); });
  await page.goto("/");
  await expect(page.getByText("No data to display.")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);
  expect(monthlyCalls).toBe(1);
  expect(partnerCalls).toBe(1);
  expect(invoiceCalls).toBe(1);
});

test("invoice pagination shows the requested rows without reloading either report", async ({ page }) => {
  let monthlyCalls = 0;
  let partnerCalls = 0;
  const offsets: string[] = [];
  const first = invoices.items[0];
  if (first?.kind !== "invoice") throw new Error("Synthetic invoice fixture is invalid");
  const second = { ...first, invoiceId: "33333333-3333-4333-8333-333333333333", fields: { ...first.fields, invoiceNumber: "INV-2026-002" } };
  const third = { ...first, invoiceId: "44444444-4444-4444-8444-444444444444", fields: { ...first.fields, invoiceNumber: "INV-2026-003" } };
  await page.route("**/api/reports/monthly", async (route) => { monthlyCalls++; await route.fulfill({ json: monthly }); });
  await page.route("**/api/reports/partners", async (route) => { partnerCalls++; await route.fulfill({ json: partners }); });
  await page.route("**/api/invoices?**", async (route) => {
    const offset = new URL(route.request().url()).searchParams.get("offset") ?? "0";
    offsets.push(offset);
    await route.fulfill({ json: offset === "0"
      ? { items: [first, second], page: { limit: 2, offset: 0, total: 3, nextOffset: 2 } }
      : { items: [third], page: { limit: 2, offset: 2, total: 3, nextOffset: null } } });
  });
  await page.goto("/");
  await expect(page.getByText("INV-2026-001")).toBeVisible();
  await expect(page.getByText("INV-2026-002")).toBeVisible();
  await expect(page.getByText("INV-2026-003")).toHaveCount(0);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("INV-2026-003")).toBeVisible();
  await expect(page.getByText("INV-2026-001")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Previous" })).toBeEnabled();
  expect(offsets).toEqual(["0", "2"]);
  expect(monthlyCalls).toBe(1);
  expect(partnerCalls).toBe(1);
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(page.getByText("INV-2026-001")).toBeVisible();
  expect(offsets).toEqual(["0", "2", "0"]);
  expect(monthlyCalls).toBe(1);
  expect(partnerCalls).toBe(1);
});

const id = "55555555-5555-4555-8555-555555555555";
const acceptedImport = {
  importId: id, status: "queued", createdAt: "2026-11-25T10:00:00.000Z",
  files: ["new-a.pdf", "new-b.pdf", "new-c.pdf", "new-d.pdf"].map((filename, index) => ({
    fileId: `66666666-6666-4666-8666-66666666666${index}`, filename, status: "queued",
    invoiceId: null, duplicateOfInvoiceId: null, duplicateReason: null, error: null,
  })),
};
const progressImport = {
  ...acceptedImport, status: "processing", updatedAt: "2026-11-25T10:00:01.000Z",
  files: acceptedImport.files.map((file, index) => ({ ...file, status: index === 0 ? "imported" : "processing",
    invoiceId: index === 0 ? "77777777-7777-4777-8777-777777777777" : null })),
};
const completedImport = {
  ...acceptedImport, status: "completed_with_errors", updatedAt: "2026-11-25T10:00:08.000Z",
  files: acceptedImport.files.map((file, index) => ({ ...file,
    status: ["imported", "duplicate", "conflict", "failed"][index],
    invoiceId: index === 0 ? "77777777-7777-4777-8777-777777777777" : null,
    duplicateOfInvoiceId: index === 1 ? "77777777-7777-4777-8777-777777777777" : null,
    duplicateReason: index === 1 ? "content_hash" : null,
    error: index > 1 ? { code: index === 2 ? "INVOICE_IDENTITY_CONFLICT" : "PDF_INVALID", message: index === 2 ? "This invoice identifier conflicts with existing business data." : "The PDF could not be read." } : null,
  })),
};

test("one shared refresh keeps the current page, preserves partial success and restores focus", async ({ page }) => {
  let monthlyCalls = 0;
  let partnerCalls = 0;
  let invoiceCalls = 0;
  let secondPageCalls = 0;
  const monthlyUpdated = { months: [{ month: "2026-11", incomingHuf: "123", outgoingHuf: "0" }] };
  const partnersUpdated = { partners: partners.partners.map((partner, index) => ({ ...partner,
    displayName: index === 0 ? "Updated partner" : partner.displayName })) };
  const invoice = invoices.items[0];
  if (invoice?.kind !== "invoice") throw new Error("Synthetic invoice fixture is invalid");
  const secondPageInvoice = { ...invoice, invoiceId: "55555555-5555-4555-8555-555555555551",
    fields: { ...invoice.fields, invoiceNumber: "INV-PAGE-002" } };
  let releaseInvoice!: () => void;
  const invoiceGate = new Promise<void>(resolve => { releaseInvoice = resolve; });
  await page.route("**/api/reports/monthly", async route => {
    monthlyCalls++;
    if (monthlyCalls === 2) await route.fulfill({ status: 503, json: { error: { code: "DATABASE_UNAVAILABLE", message: "Unavailable" } } });
    else await route.fulfill({ json: monthlyCalls > 2 ? monthlyUpdated : monthly });
  });
  await page.route("**/api/reports/partners", async route => {
    partnerCalls++;
    await route.fulfill({ json: partnerCalls > 1 ? partnersUpdated : partners });
  });
  const offsets: string[] = [];
  await page.route("**/api/invoices?**", async route => {
    invoiceCalls++;
    const offset = new URL(route.request().url()).searchParams.get("offset") ?? "0";
    offsets.push(offset);
    if (offset === "20" && ++secondPageCalls === 2) await invoiceGate;
    await route.fulfill({ json: offset === "20"
      ? { items: [secondPageInvoice], page: { limit: 20, offset: 20, total: 21, nextOffset: null } }
      : { ...invoices, items: [invoice], page: { limit: 20, offset: 0, total: 21, nextOffset: 20 } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("INV-PAGE-002")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh data", exact: true })).toHaveCount(1);
  const refresh = page.getByTestId("dashboard-refresh");
  await refresh.focus();
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveText("Refreshing…");
  const monthlyPanel = page.getByRole("region", { name: "Monthly overview" });
  await expect(monthlyPanel.getByRole("alert")).toBeVisible();
  await expect(page.getByText("Updated partner")).toBeVisible();
  expect(invoiceCalls).toBe(3);
  await expect(refresh).toBeDisabled();
  releaseInvoice();
  await expect(refresh).toBeEnabled();
  await expect(refresh).toHaveText("Refresh data");
  await expect(refresh).toBeFocused();
  await expect(page.getByText("INV-PAGE-002")).toBeVisible();
  await page.getByText("View chart data as a table").click();
  expect(offsets).toEqual(["0", "20", "20"]);
  expect(monthlyCalls).toBe(2);
  expect(partnerCalls).toBe(2);
  await monthlyPanel.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("123 HUF", { exact: true })).toBeVisible();
  expect(monthlyCalls).toBe(3);
  expect(partnerCalls).toBe(2);
  expect(invoiceCalls).toBe(3);
});

test("an import result during manual refresh is coalesced and terminal refresh is not lost", async ({ page }) => {
  let monthlyCalls = 0;
  let partnerCalls = 0;
  let invoiceCalls = 0;
  let statusCalls = 0;
  let releaseDashboard!: () => void;
  const dashboardGate = new Promise<void>(resolve => { releaseDashboard = resolve; });
  const updatedMonthly = { months: [{ month: "2026-11", incomingHuf: "77", outgoingHuf: "0" }] };
  const updatedInvoices = { ...invoices, items: [...invoices.items,
    { ...invoices.items[0]!, invoiceId: "77777777-7777-4777-8777-777777777777",
      fields: { ...invoices.items[0]!.fields, invoiceNumber: "INV-NEW-001" } }],
  page: { limit: 20, offset: 0, total: 3, nextOffset: null } };
  await page.addInitScript(value => localStorage.setItem("ledgerlens.activeImportId", value), id);
  await page.route("**/api/reports/monthly", async route => {
    monthlyCalls++;
    if (monthlyCalls === 2) await dashboardGate;
    await route.fulfill({ json: monthlyCalls > 2 ? updatedMonthly : monthly });
  });
  await page.route("**/api/reports/partners", async route => {
    partnerCalls++;
    if (partnerCalls === 2) await dashboardGate;
    await route.fulfill({ json: partners });
  });
  await page.route("**/api/invoices?**", async route => {
    invoiceCalls++;
    if (invoiceCalls === 2) await dashboardGate;
    await route.fulfill({ json: invoiceCalls > 2 ? updatedInvoices : invoices });
  });
  await page.route(`**/api/imports/${id}`, async route => {
    statusCalls++;
    const body = statusCalls === 1 ? { ...acceptedImport, status: "queued" }
      : statusCalls === 2 ? progressImport : completedImport;
    await route.fulfill({ json: body });
  });
  await page.goto("/");
  await expect(page.getByText("Import processing")).toBeVisible();
  const refresh = page.getByTestId("dashboard-refresh");
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect.poll(() => statusCalls).toBeGreaterThanOrEqual(3);
  await expect(page.getByText("Latest import result")).toBeVisible();
  await expect(refresh).toBeDisabled();
  releaseDashboard();
  await expect(page.getByText("INV-NEW-001")).toBeVisible();
  await expect(refresh).toBeEnabled();
  expect(monthlyCalls).toBe(3);
  expect(partnerCalls).toBe(3);
  expect(invoiceCalls).toBe(3);
});

test("upload, mixed file results, and terminal refresh keep reports global and do not overlap polling", async ({ page }) => {
  let postCount = 0;
  let statusCount = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let monthlyCalls = 0;
  let partnerCalls = 0;
  let invoiceCalls = 0;
  const refreshedMonthly = { months: [{ month: "2026-02", incomingHuf: "1250000", outgoingHuf: "-125" },
    { month: "2026-11", incomingHuf: "98765", outgoingHuf: "0" }] };
  const allInvoices = { ...invoices, items: [
    ...invoices.items,
    { ...invoices.items[0]!, invoiceId: "77777777-7777-4777-8777-777777777777",
      fields: { ...invoices.items[0]!.fields, invoiceNumber: "INV-NEW-001" } },
  ], page: { limit: 20, offset: 0, total: 3, nextOffset: null } };
  let releaseTerminal!: () => void;
  const terminalAllowed = new Promise<void>(resolve => { releaseTerminal = resolve; });
  await page.route("**/api/reports/monthly", async route => {
    monthlyCalls++;
    if (monthlyCalls === 1) {
      await new Promise(resolve => setTimeout(resolve, 5_500));
      try { await route.fulfill({ json: monthly }); } catch { /* The newer dashboard refresh may have cancelled this read. */ }
      return;
    }
    await route.fulfill({ json: refreshedMonthly });
  });
  await page.route("**/api/reports/partners", async route => {
    partnerCalls++;
    await route.fulfill({ json: partners });
  });
  await page.route("**/api/invoices?**", async route => {
    invoiceCalls++;
    await route.fulfill({ json: invoiceCalls > 1 ? allInvoices : invoices });
  });
  await page.route("**/api/imports", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    postCount++;
    const body = route.request().postData() ?? "";
    expect((body.match(/name="files"/gu) ?? []).length).toBe(4);
    await new Promise(resolve => setTimeout(resolve, 200));
    await route.fulfill({ status: 202, json: acceptedImport });
  });
  await page.route(`**/api/imports/${id}`, async route => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const current = ++statusCount;
    await new Promise(resolve => setTimeout(resolve, current === 1 ? 2_200 : 30));
    if (current > 1) await terminalAllowed;
    await route.fulfill({ json: current === 1 ? progressImport : completedImport });
    inFlight--;
  });

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByLabel("Select PDF files").setInputFiles([
    { name: "new-a.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-a") },
    { name: "new-b.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-b") },
    { name: "new-c.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-c") },
    { name: "new-d.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-d") },
  ]);
  const submit = page.getByRole("button", { name: /Start upload|Processing…/u });
  await submit.focus();
  await submit.press("Enter");
  await expect(page.getByRole("progressbar", { name: "Upload progress" })).toBeVisible();
  await expect(page.getByText("Processing…", { exact: true })).toBeVisible();
  await expect(page.getByText("new-a.pdf")).toBeVisible();
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), "ledgerlens.activeImportId")).toBe(id);
  await expect(submit).toBeDisabled();
  await expect(page.getByText("Processing… — reports include invoices imported so far.")).toBeVisible();
  await expect(page.getByText("Import processing")).toBeVisible();
  await expect.poll(() => monthlyCalls).toBe(2);
  await expect.poll(() => partnerCalls).toBe(2);
  await expect.poll(() => invoiceCalls).toBe(2);
  await page.getByText("View chart data as a table").click();
  await expect(page.getByText("98,765 HUF", { exact: true })).toBeVisible();
  expect(monthlyCalls).toBe(2);
  expect(partnerCalls).toBe(2);
  expect(invoiceCalls).toBe(2);
  releaseTerminal();
  await expect(page.getByText("Latest import result")).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText("Already exists", { exact: true })).toBeVisible();
  await expect(page.getByText("Conflict", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Upload invoices", exact: true }).getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByText("INV-NEW-001")).toBeVisible();
  await expect(page.getByText("INV-2026-001")).toBeVisible();
  await expect(page.getByText("98,765 HUF", { exact: true })).toBeVisible();
  await page.waitForTimeout(2_000);
  await expect(page.getByText("98,765 HUF", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), "ledgerlens.activeImportId")).toBeNull();
  expect(postCount).toBe(1);
  expect(statusCount).toBe(2);
  expect(maxInFlight).toBe(1);
  expect(monthlyCalls).toBe(3);
  expect(partnerCalls).toBe(3);
  expect(invoiceCalls).toBe(3);
  await expect(page).toHaveURL(/\/$/u);
});

test("upload limits and server 413 are shown without creating a tracking request", async ({ page }) => {
  let posts = 0;
  let statusRequests = 0;
  await mockDashboard(page);
  await page.route("**/api/imports", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    await route.fulfill({ status: 413, json: { error: { code: "IMPORT_LIMIT_EXCEEDED", message: "Import limit exceeded" } } });
  });
  await page.route("**/api/imports/**", async route => { statusRequests++; await route.fulfill({ status: 404 }); });
  await page.goto("/");
  const input = page.getByLabel("Select PDF files");
  await input.setInputFiles(Array.from({ length: 101 }, (_, index) => ({ name: `file-${index}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("%PDF") })));
  await expect(page.getByRole("alert").filter({ hasText: "up to 100" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start upload" })).toBeDisabled();
  await input.setInputFiles({ name: "oversized.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(25 * 1024 * 1024 + 1) });
  await expect(page.getByRole("alert").filter({ hasText: "25 MiB" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start upload" })).toBeDisabled();
  await input.setInputFiles({ name: "within-limit.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await page.getByRole("button", { name: "Start upload" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "exceeds" })).toBeVisible();
  expect(posts).toBe(1);
  expect(statusRequests).toBe(0);
});

test("new failed files refresh only the invoice list, not the global reports", async ({ page }) => {
  let monthlyCalls = 0;
  let partnerCalls = 0;
  let invoiceCalls = 0;
  let statusCalls = 0;
  const report = { months: [{ month: "2026-11", incomingHuf: "500", outgoingHuf: "0" }] };
  await page.route("**/api/reports/monthly", async route => { monthlyCalls++; await route.fulfill({ json: report }); });
  await page.route("**/api/reports/partners", async route => { partnerCalls++; await route.fulfill({ json: partners }); });
  await page.route("**/api/invoices?**", async route => { invoiceCalls++; await route.fulfill({ json: invoices }); });
  await page.addInitScript(value => localStorage.setItem("ledgerlens.activeImportId", value), id);
  await page.route(`**/api/imports/${id}`, async route => {
    const current = ++statusCalls;
    const states = current === 1 ? ["queued", "queued", "queued", "queued"]
      : current === 2 ? ["processing", "processing", "processing", "processing"]
        : current === 3 ? ["failed", "processing", "processing", "processing"]
          : ["failed", "duplicate", "conflict", "processing"];
    const files = acceptedImport.files.map((file, index) => ({ ...file, status: states[index],
      error: states[index] === "failed" ? { code: "OWN_COMPANY_TAX_ID_NOT_FOUND", message: "safe" } : null }));
    await route.fulfill({ json: { ...acceptedImport, status: "processing", files } });
  });
  await page.goto("/");
  await expect(page.getByText("Import processing")).toBeVisible();
  await expect.poll(() => statusCalls).toBeGreaterThanOrEqual(2);
  await expect.poll(() => statusCalls).toBeGreaterThanOrEqual(3);
  await expect(page.getByText("The configured company tax ID was not found in the extracted document text.")).toBeVisible();
  await expect.poll(() => invoiceCalls).toBe(2);
  expect(monthlyCalls).toBe(1);
  expect(partnerCalls).toBe(1);
  await expect.poll(() => statusCalls).toBeGreaterThanOrEqual(4);
  await expect(page.getByText("Already exists", { exact: true })).toBeVisible();
  await expect(page.getByText("Conflict", { exact: true })).toBeVisible();
  await page.waitForTimeout(100);
  expect(invoiceCalls).toBe(2);
  expect(monthlyCalls).toBe(1);
  expect(partnerCalls).toBe(1);
});

test("transient polling failure preserves the import ID and resumes without overlapping requests", async ({ page }) => {
  let statusCount = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  await mockDashboard(page);
  await page.addInitScript(key => localStorage.setItem(key, "55555555-5555-4555-8555-555555555555"), "ledgerlens.activeImportId");
  await page.route(`**/api/imports/${id}`, async route => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const current = ++statusCount;
    if (current === 1) await route.fulfill({ status: 503, json: { error: { code: "DATABASE_UNAVAILABLE", message: "Database unavailable" } } });
    else await route.fulfill({ json: completedImport });
    inFlight--;
  });
  await page.goto("/");
  await expect(page.getByText("The last status was kept", { exact: false })).toBeVisible();
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), "ledgerlens.activeImportId")).toBe(id);
  await expect(page.getByText("Latest import result")).toBeVisible({ timeout: 8_000 });
  expect(statusCount).toBe(2);
  expect(maxInFlight).toBe(1);
  expect(await page.evaluate(key => localStorage.getItem(key), "ledgerlens.activeImportId")).toBeNull();
});

test("a page reload resumes a stored import and refreshes the dashboard at completion", async ({ page }) => {
  let statusCalls = 0;
  let monthlyCalls = 0;
  await mockDashboard(page);
  await page.addInitScript(key => localStorage.setItem(key, "55555555-5555-4555-8555-555555555555"), "ledgerlens.activeImportId");
  await page.route("**/api/reports/monthly", async route => {
    monthlyCalls++;
    await route.fulfill({ json: monthlyCalls > 1 ? { months: [{ month: "2026-11", incomingHuf: "41", outgoingHuf: "0" }] } : monthly });
  });
  await page.route(`**/api/imports/${id}`, async route => {
    statusCalls++;
    await route.fulfill({ json: completedImport });
  });
  await page.goto("/");
  await expect(page.getByText("Latest import result")).toBeVisible();
  expect(statusCalls).toBe(1);
  expect(monthlyCalls).toBe(2);
  expect(await page.evaluate(key => localStorage.getItem(key), "ledgerlens.activeImportId")).toBeNull();
});

test("non-transient polling error waits for manual retry and 404 clears the active ID", async ({ page }) => {
  let statusCalls = 0;
  await mockDashboard(page);
  await page.addInitScript(key => localStorage.setItem(key, "55555555-5555-4555-8555-555555555555"), "ledgerlens.activeImportId");
  await page.route(`**/api/imports/${id}`, async route => {
    statusCalls++;
    if (statusCalls === 1) await route.fulfill({ status: 400, json: { error: { code: "INVALID_IMPORT_REQUEST", message: "Invalid import request" } } });
    else await route.fulfill({ status: 404, json: { error: { code: "IMPORT_NOT_FOUND", message: "Import not found" } } });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Retry status check" })).toBeVisible();
  expect(statusCalls).toBe(1);
  await page.getByRole("button", { name: "Retry status check" }).click();
  await expect(page.getByText("This import could not be found.", { exact: false })).toBeVisible();
  expect(statusCalls).toBe(2);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), "ledgerlens.activeImportId")).toBeNull();
  await expect(page.getByLabel("Select PDF files")).toBeEnabled();
});

test("storage failure shows a warning while the accepted import still completes in-session", async ({ page }) => {
  let statusCalls = 0;
  await mockDashboard(page);
  await page.addInitScript(key => {
    Object.defineProperty(Storage.prototype, "setItem", { configurable: true, value: () => { throw new DOMException("disabled", "SecurityError"); } });
    localStorage.removeItem(key);
  }, "ledgerlens.activeImportId");
  await page.route("**/api/imports", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({ status: 202, json: acceptedImport });
  });
  await page.route(`**/api/imports/${id}`, async route => {
    statusCalls++;
    await route.fulfill({ json: completedImport });
  });
  await page.goto("/");
  await page.getByLabel("Select PDF files").setInputFiles({ name: "new-a.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await page.getByRole("button", { name: "Start upload" }).click();
  await expect(page.getByText("Browser storage is unavailable.", { exact: false })).toBeVisible();
  await expect(page.getByText("Latest import result")).toBeVisible();
  expect(statusCalls).toBe(1);
});

test("tracking and invoice list share safe English multi-field, legacy and unknown errors", async ({ page }) => {
  const errors = [
    { code: "INVOICE_VALIDATION_FAILED", message: "RAW_PRIVATE_TEXT /internal/path", details: [
      { field: "dueDate", code: "VALUE_AMBIGUOUS" }, { field: "invoiceNumber", code: "VALUE_MISMATCH" },
      { field: "buyerTaxId", code: "SOURCE_NOT_FOUND" }, { field: "issuerName", code: "COMPETING_ROLE_VALUES" },
      { field: "grossAmount", code: "INCOMPLETE_AMOUNT_REFERENCE" }, { field: "grossAmount", code: "FOREIGN_AMOUNT_REFERENCE" },
      { field: "invoice", code: "INVOICE_REJECTED" }, { field: "invoice", code: "VALIDATION_FAILED" },
    ] },
    { code: "PROCESSING_INTERRUPTED", message: "RAW_PRIVATE_TEXT" },
    { code: "constructor", message: "RAW_PRIVATE_TEXT" },
    { code: "INVOICE_IDENTITY_CONFLICT", message: "RAW_PRIVATE_TEXT" },
  ];
  await page.route("**/api/reports/monthly", route => route.fulfill({ json: { months: [] } }));
  await page.route("**/api/reports/partners", route => route.fulfill({ json: { partners: [] } }));
  const files = errors.map((error, index) => ({ ...acceptedImport.files[index], status: index === 3 ? "conflict" : "failed", error }));
  await page.route("**/api/invoices?**", route => route.fulfill({ json: {
    items: files.slice(0, 3).map(file => ({ kind: "failed_file", fileId: file.fileId, filename: file.filename,
      recordedAt: "2026-11-27T10:00:00.000Z", status: "failed", error: file.error })),
    page: { limit: 20, offset: 0, total: 3, nextOffset: null },
  } }));
  await page.route(`**/api/imports/${id}`, route => route.fulfill({ json: {
    ...acceptedImport, status: "completed_with_errors", updatedAt: "2026-11-27T10:00:00.000Z", files,
  } }));
  await page.addInitScript(value => localStorage.setItem("ledgerlens.activeImportId", value), id);
  await page.goto("/");
  await expect(page.getByText("Latest import result")).toBeVisible();
  const texts = ["The due date is ambiguous.", "The invoice number does not match the cited PDF text.",
    "The buyer tax ID has an invalid or unverifiable PDF source reference.", "The issuer name conflicts with other data or source evidence.",
    "Processing was interrupted when the application restarted.", "The file could not be processed and was not included in reports."];
  for (const text of texts) await expect(page.getByText(text, { exact: true })).toHaveCount(2);
  await expect(page.getByText("This invoice already exists with different business data. The existing record was kept.")).toBeVisible();
  for (const text of ["The amount reference omits part of a number group.",
    "The amount reference includes another amount or an unrelated number fragment."])
    await expect(page.getByText(text,{exact:true})).toHaveCount(2);
  await expect(page.getByText("The invoice could not be validated.",{exact:true})).toHaveCount(0);
  await expect(page.getByText("RAW_PRIVATE_TEXT", { exact: false })).toHaveCount(0);
  await expect(page.getByText("/internal/path", { exact: false })).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByText(texts[0]).first()).toBeVisible();
  const overflow = await page.evaluate(() => Array.from(document.querySelectorAll("main *"))
    .filter(element => element.getBoundingClientRect().right > innerWidth + 1)
    .map(element => ({ tag: element.tagName, class: element.className, right: element.getBoundingClientRect().right })));
  expect(overflow).toEqual([]);
});

test("English file chooser is keyboard accessible and selection status is browser-language independent", async ({ page }) => {
  await mockDashboard(page);
  await page.goto("/");
  await expect(page.getByText("No files selected",{exact:true})).toBeVisible();
  const button=page.getByRole("button",{name:"Browse files",exact:true});
  await button.focus();await expect(button).toBeFocused();
  expect(await button.evaluate(element=>getComputedStyle(element).outlineStyle)).not.toBe("none");
  const chooserPromise=page.waitForEvent("filechooser");
  await button.press("Enter");
  const chooser=await chooserPromise;
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles([1,2,3].map(i=>({name:`synthetic-${i}.pdf`,mimeType:"application/pdf",buffer:Buffer.from("%PDF-synthetic")})));
  await expect(page.getByText("3 files · 0.0 MiB",{exact:true})).toBeVisible();
  await expect(page.getByText("No files selected",{exact:true})).toHaveCount(0);
  await expect(page.getByText("The selection passed the preliminary checks.",{exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Start upload"})).toBeEnabled();
  await expect(page.locator('input[type="file"]')).not.toBeVisible();
  await expect(page.getByText("Choose Files",{exact:true})).toHaveCount(0);
});

for (const width of [1440, 375]) {
  test(`compact English upload panel: empty, selected and limit error at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockDashboard(page);
    await page.goto("/");
    const panel = page.getByRole("region", { name: "Upload invoices", exact: true });
    await expect(panel.getByRole("heading", { name: "Upload invoices" })).toBeVisible();
    await expect(panel.getByText("PDF only · Up to 100 files · 25 MiB per file · 500 MiB total", { exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Browse files" })).toBeVisible();
    await expect(panel.getByRole("status")).toHaveText("No files selected");
    await expect(panel.getByText("Select PDF files", { exact: true })).toHaveCount(0);
    await expect(panel.getByText("multipart", { exact: false })).toHaveCount(0);
    const folder = process.env.SCREENSHOT_DIR;
    if (folder) await panel.screenshot({ path: `${folder}/upload-${width}-empty.png` });
    const input = page.getByLabel("Select PDF files");
    await input.setInputFiles(Array.from({ length: 12 }, (_, i) => ({ name: `synthetic-${i}.pdf`, mimeType: "application/pdf", buffer: Buffer.alloc(734003) })));
    await expect(panel.getByRole("status")).toHaveText("12 files · 8.4 MiB");
    await expect(panel.getByRole("button", { name: "Start upload" })).toBeEnabled();
  await expect(panel.getByText("The selection passed", { exact: false })).toHaveCount(0);
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBeTruthy();
    if (folder) await panel.screenshot({ path: `${folder}/upload-${width}-selected.png` });
    await input.setInputFiles(Array.from({ length: 101 }, (_, i) => ({ name: `synthetic-limit-${i}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("%PDF") })));
    await expect(panel.getByRole("alert")).toContainText("up to 100");
    await expect(panel.getByRole("button", { name: "Start upload" })).toBeDisabled();
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBeTruthy();
    if (folder) await panel.screenshot({ path: `${folder}/upload-${width}-limit.png` });
  });
}

function terminalFile(index: number, status: "imported" | "duplicate" | "failed" | "conflict", duplicateReason: "content_hash" | "invoice_identity" | null = null) {
  const duplicate = status === "duplicate";
  const error = status === "failed"
    ? { code: "PDF_INVALID", message: "The PDF could not be read." }
    : status === "conflict"
      ? { code: "INVOICE_IDENTITY_CONFLICT", message: "This invoice identifier conflicts with existing business data." }
      : null;
  return {
    fileId: "66666666-6666-4666-8666-66666666666" + index,
    filename: index === 3 ? "synthetic-long-name-".repeat(8) + ".pdf" : "synthetic-" + index + ".pdf",
    status, invoiceId: status === "imported" ? "77777777-7777-4777-8777-777777777777" : null,
    duplicateOfInvoiceId: duplicate ? "77777777-7777-4777-8777-777777777777" : null,
    duplicateReason: duplicate ? duplicateReason : null,
    error,
  };
}

async function showTerminalImport(page: Page, importId: string, files: ReturnType<typeof terminalFile>[], status: "completed" | "completed_with_errors") {
  await mockDashboard(page);
  await page.addInitScript(value => localStorage.setItem("ledgerlens.activeImportId", value), importId);
  await page.route("**/api/imports/" + importId, route => route.fulfill({ json: {
    importId, status, createdAt: "2026-11-27T10:00:00.000Z", updatedAt: "2026-11-27T10:00:08.000Z", files,
  } }));
  await page.goto("/");
  await expect(page.getByText("Latest import result")).toBeVisible();
}

test("queued and processing file and package pills share gray and blue styles on narrow screens", async ({ page }) => {
  let statusCalls = 0;
  await mockDashboard(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(value => localStorage.setItem("ledgerlens.activeImportId", value), id);
  await page.route(`**/api/imports/${id}`, route => {
    const status = ++statusCalls === 1 ? "queued" : "processing";
    const files = acceptedImport.files.map(file => ({ ...file, status }));
    return route.fulfill({ json: { ...acceptedImport, status, files } });
  });
  await page.goto("/");

  const panel = page.getByRole("region", { name: "Upload invoices", exact: true });
  const packagePill = panel.locator('[data-status-kind="package"]');
  const filePills = panel.locator('[data-status-kind="file"]');
  await expect(packagePill).toHaveAttribute("data-status", "queued");
  await expect(packagePill).toHaveText("Queued");
  await expect(packagePill).toHaveCSS("background-color", "rgb(238, 241, 243)");
  await expect(filePills).toHaveCount(4);
  await expect(filePills.first()).toHaveText("Queued");
  await expect(filePills.first()).toHaveCSS("background-color", "rgb(238, 241, 243)");
  await expect(packagePill).not.toHaveAttribute("tabindex");
  await expect(packagePill).not.toHaveAttribute("aria-live");
  await expect(filePills.first()).not.toHaveAttribute("tabindex");
  await expect(filePills.first()).not.toHaveAttribute("aria-live");

  await expect.poll(() => statusCalls).toBeGreaterThan(1);
  await expect(packagePill).toHaveAttribute("data-status", "processing");
  await expect(packagePill).toHaveText("Processing");
  await expect(packagePill).toHaveCSS("background-color", "rgb(230, 245, 252)");
  await expect(filePills.first()).toHaveText("Processing");
  await expect(filePills.first()).toHaveCSS("background-color", "rgb(230, 245, 252)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const folder = process.env.SCREENSHOT_DIR;
  if (folder) await page.locator("section").filter({ has: page.getByRole("heading", { name: "Upload invoices" }) }).screenshot({ path: folder + "/status-pills-narrow.png" });
});

test("single duplicate has a prominent accessible amber message and non-error badge", async ({ page }) => {
  await showTerminalImport(page, "88888888-8888-4888-8888-888888888881", [terminalFile(1, "duplicate", "content_hash")], "completed");
  const panel = page.getByRole("region", { name: "Upload invoices", exact: true });
  const summary = panel.getByRole("status").filter({ hasText: "This invoice is already in the database." });
  await expect(summary).toContainText("No new copy was saved; reports are unchanged.");
  const packagePill = panel.locator('[data-status-kind="package"]');
  await expect(packagePill).toHaveAttribute("data-status", "completed");
  await expect(packagePill).toHaveText("Completed");
  await expect(packagePill).toHaveCSS("background-color", "rgb(232, 246, 236)");
  await expect(panel.getByText("1 / 1 files completed")).toBeVisible();
  const badge = panel.getByText("Already exists", { exact: true });
  await expect(badge).toHaveAttribute("data-status", "duplicate");
  await expect(badge).toHaveCSS("background-color", "rgb(255, 241, 194)");
  await expect(badge).toHaveCSS("color", "rgb(104, 73, 0)");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  const folder = process.env.SCREENSHOT_DIR;
  if (folder) await panel.screenshot({ path: folder + "/duplicate-single.png" });
});

test("multiple duplicates pluralize the summary for both duplicate reasons without narrow overflow", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await showTerminalImport(page, "88888888-8888-4888-8888-888888888882", [
    terminalFile(1, "duplicate", "content_hash"), terminalFile(2, "duplicate", "invoice_identity"),
    terminalFile(3, "duplicate", "invoice_identity"),
  ], "completed");
  const panel = page.getByRole("region", { name: "Upload invoices", exact: true });
  await expect(panel.getByRole("status").filter({ hasText: "These invoices are already in the database." }))
    .toContainText("No new copies were saved; reports are unchanged.");
  await expect(panel.getByText("Already exists", { exact: true })).toHaveCount(3);
  await expect(panel.getByText("The existing invoice was kept; no new record was created.")).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const folder = process.env.SCREENSHOT_DIR;
  if (folder) await panel.screenshot({ path: folder + "/duplicate-multiple-narrow.png" });
});

test("mixed terminal outcomes show independent counts and retain failed/conflict errors", async ({ page }) => {
  await showTerminalImport(page, "88888888-8888-4888-8888-888888888883", [
    terminalFile(1, "imported"), terminalFile(2, "imported"), terminalFile(3, "imported"),
    terminalFile(4, "duplicate", "invoice_identity"), terminalFile(5, "failed"), terminalFile(6, "conflict"),
  ], "completed_with_errors");
  const panel = page.getByRole("region", { name: "Upload invoices", exact: true });
  await expect(panel.getByRole("status").filter({ hasText: "6 files processed: 3 imported · 1 duplicate · 1 failed · 1 conflict" })).toBeVisible();
  const packagePill = panel.locator('[data-status-kind="package"]');
  await expect(packagePill).toHaveText("Completed with errors");
  await expect(packagePill).toHaveCSS("background-color", "rgb(255, 241, 194)");
  await expect(panel.locator('[data-status-kind="file"][data-status="imported"]')).toHaveCount(3);
  await expect(panel.locator('[data-status-kind="file"][data-status="imported"]').first()).toHaveText("Imported");
  await expect(panel.locator('[data-status-kind="file"][data-status="imported"]').first()).toHaveCSS("background-color", "rgb(232, 246, 236)");
  await expect(panel.locator('[data-status-kind="file"][data-status="duplicate"]')).toHaveCSS("background-color", "rgb(255, 241, 194)");
  await expect(panel.locator('[data-status-kind="file"][data-status="duplicate"]')).toHaveText("Already exists");
  await expect(panel.locator('[data-status-kind="file"][data-status="failed"]')).toHaveText("Failed");
  await expect(panel.locator('[data-status-kind="file"][data-status="failed"]')).toHaveCSS("background-color", "rgb(255, 240, 239)");
  await expect(panel.locator('[data-status-kind="file"][data-status="conflict"]')).toHaveText("Conflict");
  await expect(panel.locator('[data-status-kind="file"][data-status="conflict"]')).toHaveCSS("background-color", "rgb(255, 240, 239)");
  await expect(panel.getByText("The PDF could not be read.")).toBeVisible();
  await expect(panel.getByText("This invoice already exists with different business data. The existing record was kept.")).toBeVisible();
  await expect(panel.getByText("Already exists", { exact: true })).toHaveCount(1);
  await expect(panel.getByText("All files in the upload were processed successfully.")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});
