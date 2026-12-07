# LedgerLens

LedgerLens is a self-hosted invoice processing and reporting app. Upload PDF invoices, review extracted fields and source evidence, and track monthly totals and business partners from one dashboard.

> **Status:** Portfolio project. Invoice extraction is probabilistic and document layouts vary. Validation rejects unsupported or ambiguous results, but it does not guarantee correctness. Review imported records before relying on them for accounting.

![LedgerLens dashboard showing invoice uploads, monthly and partner reports, and a sample invoice. All displayed data is synthetic.](docs/images/dashboard.png)

## Features

- Upload and track batches of up to 100 PDF files, with per-file and total size limits.
- Extract invoice fields from multilingual, text-based PDFs and retain the source quotations used for validation.
- Validate field values, source references, party roles and cross-field consistency before importing a record.
- Detect duplicate files and repeated invoices; isolate failures so one bad PDF does not stop the rest of a batch.
- Convert foreign-currency invoices to HUF using the Hungarian National Bank (MNB) rates, cache successful lookups, and show monthly and partner reports.
- Keep invoice data, import history and rate cache in a persistent SQLite database.

## Run with Docker

Requirements: Docker Engine or Docker Desktop with Compose v2, and internet access for the image build and external services.

1. Copy `.env.example` to `.env`.
2. Set `COMPANY_NAME`, `COMPANY_TAX_ID`, and `OPENROUTER_API_KEY`. The example company values are fictitious; keep real credentials and company details out of Git.
3. From the project root, run:

   ```sh
   docker compose up --build
   ```

4. Open <http://localhost:8080>.

The `app-data` Docker volume persists the database across container restarts. `docker compose down` keeps the volume. `docker compose down -v` removes it and its data. Run `docker compose up --build -d` to start in the background.

## Development

Requirements: Node.js 24.22.3 and pnpm 12.21.0. Copy `.env.example` to `.env` and configure the required values.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

For local development, start the API and web app in separate terminals with `pnpm dev:api` and `pnpm dev:web`; open the Vite URL printed in the web terminal. Mocked browser tests are available with `pnpm --filter @ledgerlens/web test:e2e` and require a Playwright-compatible browser.

## Architecture

- `apps/web`: React, TypeScript, Vite, TanStack Query, Recharts and CSS Modules.
- `apps/api`: Fastify API, PDF.js text extraction, LLM-backed field proposal, validation, SQLite storage and reporting.
- `packages/contracts`: shared request and response schemas.
- A single production container serves the built web app and API as a non-root user. SQLite data lives under the mounted `/data` volume.

For controlled diagnostics only, set `LEDGERLENS_EVIDENCE_DIR` to a protected local directory to record run metadata and replay evidence. This opt-in data can include extracted PDF text and raw model responses; it is off by default, is separate from the SQLite database, and must be handled as sensitive financial data.

The processing flow is deterministic around the model: PDF text and coordinates are extracted first; the model proposes structured values with source quotations; application code checks the proposal and derives invoice direction and partner. At most one corrective model call is made for repairable response errors. Provider, network and configuration failures do not trigger a correction call. Unsupported, ambiguous or invalid invoices are rejected rather than silently repaired.

Foreign-currency conversion uses MNB's SOAP exchange-rate service. The app selects the latest valid quote on or before the performance date, searching back up to 14 calendar days, and accounts for the quoted unit. Exact decimal arithmetic preserves the source gross amount; each report amount is rounded to whole HUF using half-up rounding before aggregation. HUF invoices are not converted and have no applied exchange-rate metadata.

## Limitations

- There is no OCR. Image-only or unreadable PDFs are unsupported.
- The model can misread a document, and validation rules do not cover every language or invoice layout. Rejection is expected when evidence is ambiguous or unsupported.
- The app is designed around HUF reporting and the MNB rate service; it is not a jurisdiction-neutral accounting system.
- There is no invoice editor, deletion UI or manual retry workflow.
- API use may incur model-provider charges. Configure your provider's privacy and retention options before processing sensitive invoices.

## Test coverage

Automated tests cover extraction and validation, source references, amount completeness, role assignment, exchange-rate selection and caching, HUF conversion, persistence, duplicate detection, failure isolation and report aggregation. The web tests use synthetic API responses. No real invoice documents or credentials are included in this repository.

## License

MIT. See [LICENSE](LICENSE).
