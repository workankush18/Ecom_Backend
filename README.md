# PAHADORA backend

The central NestJS API for the independent website, admin and vendor applications. This is an early foundation: authentication and vendor application review are partially implemented; commerce workflows are not implemented. Do not use for live transactions.

Requires Node.js 20.19+, pnpm 10, Docker and Docker Compose. Copy `.env.example` to `.env` and replace the example JWT secret with a unique random value as described below. Run `docker compose up -d`, `pnpm install` and `pnpm dev` (or `npm run dev`). The development and admin-seed commands load `.env` automatically; exported environment variables take precedence. The API listens on port 4000, with Swagger at `/api/docs`. MongoDB must be available for startup. No seed data is provided.

`GET /api/v1/health` reports process health; `GET /api/v1/products` and `GET /api/v1/products/:slug` expose a limited projection of published records. Broader administration, granular authorization and pagination remain to be built.

Approved vendors can submit simple products and revise published or rejected products; published name, description and price stay live until an administrator approves a pending revision; stock changes take effect immediately. Administrators can approve or reject pending products. Each review writes an audit entry in the same transaction. The guest cart uses `POST /api/v1/cart/quote` for current server-calculated prices and stock checks. Quotes do not reserve inventory or place orders; checkout is not implemented.

For an isolated cross-application browser test without stopping existing dev servers, run `npm run build` followed by `node e2e/run-isolated.cjs`. It starts temporary frontend copies and an API against a randomly named test database. `node e2e/build-isolated.cjs` builds temporary frontend copies without changing running Next.js servers' build directories.

## Authentication and vendor applications

Generate a unique `JWT_ACCESS_SECRET` (for example, `openssl rand -base64 48`) and place it in the ignored `.env`; the example value is rejected. The local MongoDB container is published on port 27018 to avoid an existing local MongoDB. To create a development-only administrator, export `DEV_ADMIN_EMAIL` and a unique `DEV_ADMIN_PASSWORD` of 12–72 UTF-8 bytes, then run `pnpm seed:admin`. The seed is idempotent and refuses production or an existing non-admin account. Credentials are never printed. Do not reuse development credentials elsewhere.

The API supports customer registration/login, rotating refresh sessions and logout, plus vendor application submission and administrator review. The panels currently keep access tokens in memory and require sign-in again after expiry or reload; they do not yet provide refresh, password reset or full account management. Rate limiting uses in-process storage and must be replaced with shared storage before a multi-instance deployment. Review security before use outside a local development environment.

`pnpm test` runs Jest/Supertest against a randomly named local test database and removes only that database afterward. `pnpm test:e2e` expects the three frontend production builds running on ports 3000–3002 and port 4000 free; it launches a test API against a separate disposable database. Set `PLAYWRIGHT_CHROMIUM_PATH` to an installed Chrome/Chromium executable or install the Playwright browser. Reports and screenshots are written under `playwright-report/` and `test-results/`.

## Local API demo data

Start the development backend and its MongoDB replica set, set the existing development administrator credentials in `.env`, then run `npm run seed:demo`. The API-based seed only targets the local `pahadora` development database and checks the actual authenticated server target. It stores generated credentials and resume state in ignored `.env.demo-marketplace.json` (mode 600); keep that file private. It respects API rate limits, so the initial run may take several minutes. It never resets passwords, overwrites existing products, or seeds orders and financial records. Read-only count verification: `node --env-file=.env scripts/verify-demo.cjs`. See workspace `../DEMO_ACCOUNTS.md` and `../SEED_DATA_REPORT.md`.
