# PAHADORA backend

The central NestJS API for the independent website, admin and vendor applications. This is an early foundation: authentication and vendor application review are partially implemented; commerce workflows are not implemented. Do not use for live transactions.

Requires Node.js 20.19+, pnpm 10, Docker and Docker Compose. Copy `.env.example` to `.env` and replace the example JWT secret with a unique random value as described below. Run `docker compose up -d`, `pnpm install` and `pnpm dev` (or `npm run dev`). The development and admin-seed commands load `.env` automatically; exported environment variables take precedence. The API listens on port 4000, with Swagger at `/api/docs`. MongoDB must be available for startup. No seed data is provided.

`GET /api/v1/health` reports process health; `GET /api/v1/products` and `GET /api/v1/products/:slug` expose a limited projection of published records. Administration, authorization, pagination, and product creation remain to be built.

## Authentication and vendor applications

Generate a unique `JWT_ACCESS_SECRET` (for example, `openssl rand -base64 48`) and place it in the ignored `.env`; the example value is rejected. The local MongoDB container is published on port 27018 to avoid an existing local MongoDB. To create a development-only administrator, export `DEV_ADMIN_EMAIL` and a unique `DEV_ADMIN_PASSWORD` of 12–72 UTF-8 bytes, then run `pnpm seed:admin`. The seed is idempotent and refuses production or an existing non-admin account. Credentials are never printed. Do not reuse development credentials elsewhere.

The API supports customer registration/login, rotating refresh sessions and logout, plus vendor application submission and administrator review. The panels currently keep access tokens in memory and require sign-in again after expiry or reload; they do not yet provide refresh, password reset or full account management. Rate limiting uses in-process storage and must be replaced with shared storage before a multi-instance deployment. Review security before use outside a local development environment.

`pnpm test` runs Jest/Supertest against a randomly named local test database and removes only that database afterward. `pnpm test:e2e` expects the three frontend production builds running on ports 3000–3002 and port 4000 free; it launches a test API against a separate disposable database. Set `PLAYWRIGHT_CHROMIUM_PATH` to an installed Chrome/Chromium executable or install the Playwright browser. Reports and screenshots are written under `playwright-report/` and `test-results/`.
