# CompetitorPulse

Tracks competitor product listings from an unreliable HTTP source, filters formatting noise and partial payloads, and summarizes meaningful product changes with an LLM without dropping snapshots.

## Live Demo (AWS)

- App: http://3.78.219.124
- Health check: http://3.78.219.124/api/health

Deployed to a single `t3.micro` EC2 instance in `eu-central-1` (Frankfurt) with CloudFormation. On boot, user data creates a 2 GB swapfile, installs Docker Compose v2, fetches the OpenAI API key from SSM Parameter Store (`SecureString`), and runs the Compose stack with `LLM_PROVIDER=openai` (`gpt-4o-mini`, daily cap 200). Only port `80` (Nginx) is open to the internet; Postgres, Redis, NestJS, and both mock services stay bound to `127.0.0.1`, SSH port `22` is closed in favor of SSM Session Manager, and an EventBridge schedule stops the instance automatically after two months.

## Quick Start

Requires Docker and Docker Compose v2.24+.

```bash
docker compose up --build
```

Running services:
- Frontend (React + Nginx): `http://localhost:5173`
- Backend API (NestJS): `http://localhost:3000/api`
- Mock listing source: `http://localhost:4002`
- Mock LLM server: `http://localhost:4001`
- PostgreSQL 16 (`5432`, Prisma migrations run on boot) and Redis 7 (`6379`)

Tear down and clear database volumes:

```bash
docker compose down -v
```

## Configuration

`docker-compose.yml` loads an optional `.env` file (`cp .env.example .env`) and accepts CLI env overrides.

**Data source URL:** The backend talks to the listing source only over HTTP and never reads `files/listing-source/`. Point it at another instance with `LISTING_SOURCE_BASE_URL`:

```bash
LISTING_SOURCE_BASE_URL=http://host.docker.internal:5000 docker compose up
```

Polling knobs in `.env.example`: `POLL_INTERVAL_SECONDS` (`30`), `RATE_LIMIT_RPS` (`4.5`), `LISTING_SOURCE_TIMEOUT_MS` (`12000`), and `ADAPTIVE_BACKOFF_ENABLED` (`false`).

**LLM provider:** Defaults to `LLM_PROVIDER=mock` (`MOCK_LLM_BASE_URL=http://mock-llm:4001/v1`, `LLM_MODEL=mock-llm`), so local startup needs no keys. Because `LLM_BASE_URL` defaults to empty in `docker-compose.yml`, switching `LLM_PROVIDER` hits that vendor's API directly unless you set `LLM_BASE_URL` (e.g., for Ollama):

```bash
LLM_PROVIDER=openai LLM_API_KEY=sk-... LLM_MODEL=gpt-4o-mini docker compose up
LLM_PROVIDER=anthropic LLM_API_KEY=sk-ant-... LLM_MODEL=claude-3-5-haiku-latest docker compose up
LLM_PROVIDER=gemini LLM_API_KEY=AIza... LLM_MODEL=gemini-2.5-flash docker compose up
LLM_PROVIDER=openai LLM_BASE_URL=http://host.docker.internal:11434/v1 LLM_MODEL=llama3.2 docker compose up
```

**Tracing:** LLM calls log redacted structured JSON via `nestjs-pino` by default. Set `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` (plus optional `LANGFUSE_BASE_URL`) to export traces to Langfuse in the background with a 3s timeout.

## Architecture & API

Nginx (`:5173`) proxies `/api` to NestJS (`:3000`). Every 2s a scheduler (`FOR UPDATE SKIP LOCKED`) queues due BullMQ polls. Workers check a Redis Lua token bucket plus shared `429 Retry-After` pause, normalize the response, diff under a `FOR UPDATE` row lock on `competitors`, commit the snapshot first, and queue LLM summarization separately (backed by an outbox sweeper).

- `GET /api/competitors`: tracked competitors with `changedInLast24h` (scoped to `tracked_at`), `lastChangedAt`, `lastPollStatus`, `latestTitle`, `latestPrice`, `isCurrentlyDelisted`
- `POST /api/competitors` `{ "id": string }`: returns `201`, queues an immediate poll, resets `tracked_at` on re-add (`400` invalid, `409` active)
- `DELETE /api/competitors/:id`: returns `204`, soft-deletes and stops polling while keeping 90-day history (`404` if not active)
- `GET /api/competitors/:id/snapshots`: newest-first history (`fetched_at >= tracked_at`, `?limit=&offset=`) with `fetchedAt`, `title`, `tagline`, `price`, `description`, `changed`, `summary`, `pollStatus`, `changeTypes`, `summaryStatus`, `summaryReason`, `errorMessage`
- `POST /api/competitors/:id/poll`: returns `202`, queues an immediate rate-limited poll
- `POST /api/snapshots/:id/retry-summary`: returns `202`, retries `FAILED`, `INVALID_OUTPUT`, or `CAP_REACHED`
- `GET /api/health`: DB/Redis status, LLM circuit breaker state, daily LLM usage

## Production Math (Why the Numbers Conflict)

1. **6,000 competitors / 15m vs. 5 req/s:** `6,000 / 900s = 6.67 req/s` before retries (~`7.1+ req/s` with ~7% errors), while 5 req/s yields at most `4,500 req / 15m` (~20-25 min per full pass). A `4.5 req/s` Redis Lua token bucket plus shared `429 Retry-After` pause keeps us under the ceiling, and backoff slows stable (`>= 4` unchanged, opt-in via `ADAPTIVE_BACKOFF_ENABLED=true` for production scale) or missing (`>= 1` `404`, always active) listings so active ones stay near 15m.
2. **2,000 LLM calls/day cap:** At 380k-576k polls/day, even a 1% false-positive rate (3,800-5,760 calls/day) exhausts 2,000 calls by midday. Normalization strips key order, whitespace, HTML entities, and currency formatting (`$39/mo` == `USD 39 per month`, `$10 CAD/mo` == `CA$10/mo`); incomplete payloads are rejected; flapping is suppressed (`FLAPPING_SUPPRESSED`); `summary_cache` reuses prior summaries; and `daily_llm_usage` enforces the cap atomically in SQL.
3. **90-day history:** At ~430k-576k polls/day, 90 days is `39M-52M` rows (`~60-80 GB` if listing text is repeated). Unique normalized payloads live once in `listing_versions` (SHA-256 `content_hash`), cutting `poll_snapshots` storage by ~85-90%.

## Key Decisions & Alternatives

- **BullMQ + Redis over Postgres-only `SKIP LOCKED`:** Postgres remains the source of truth, while Redis handles distributed token-bucket smoothing and shared `429` pauses without Kafka/RabbitMQ overhead.
- **Accept unknown IDs asynchronously:** `POST` returns `201` immediately and queues a poll instead of blocking on an 8-60s upstream check that would bypass the rate limiter and reject temporarily delisted IDs.
- **24h/100-poll flapping + `tracked_at` session isolation:** Soft-delete keeps 90-day rows while `tracked_at` scopes timelines and 24h badges cleanly on re-add. Flapping scans up to 24h / 100 polls (`fetched_at DESC`), requires `>= 2` distinct transitions (allowing `A -> B -> A` rollbacks), and never suppresses price changes.
- **Provider-scoped `summary_cache`:** Keyed by `(fromHash, toHash, provider, model)` so switching off `mock` to OpenAI, Anthropic, or Gemini never returns cached mock echoes.
- **`opossum` circuit breaker with BullMQ deferral:** Snapshots commit `PENDING` first; when the circuit is `OPEN`, workers refund any reserved quota slot and defer in BullMQ (`resetTimeoutMs` + jitter, up to 3 times) instead of failing immediately.
- **Content-addressed `listing_versions`:** Deduplicates unchanged polls and symmetric relists (`RELISTED_UNCHANGED` costs 0 LLM calls).
- **Vite + React over Next.js:** Two plain views need no SSR; a multi-stage pruned `backend/Dockerfile` (`npm prune --omit=dev`, `USER node`) keeps images slim.

## Left Out on Purpose

- **Auth and multi-tenancy:** Assignment assumes a single internal user.
- **Browser E2E (Playwright/Cypress):** Backend unit/integration suites, frontend Vitest tests, and the Docker API E2E script cover behavior better for two unstyled views.
- **Offline LLM evals:** Prompt-injection XML tags and output validation run inline; golden-dataset evals belong in CI later.
- **Self-hosted Langfuse stack:** Bundling ClickHouse + MinIO would slow local Compose boot; Langfuse is an opt-in env-var export.
- **Postgres partition DDL:** Weekly/monthly range partitions on `poll_snapshots.fetched_at` are left for production deployment rather than local dev scripts.

## Running Tests

```bash
# Backend unit tests (no external services)
(cd backend && npm install && npx prisma generate && npm test)

# Frontend unit tests & build
(cd frontend && npm install && npm test && npm run build)

# Backend integration tests (needs Postgres + Redis)
docker compose up -d --wait postgres redis
(cd backend && \
  DATABASE_URL="postgresql://competitor_pulse:competitor_pulse@localhost:5432/competitor_pulse?schema=public" npx prisma migrate deploy && \
  DATABASE_URL="postgresql://competitor_pulse:competitor_pulse@localhost:5432/competitor_pulse?schema=public" npm run test:integration)

# Full Docker stack isolation + idempotent E2E verification
docker compose up --build -d --wait
node scripts/verify-source-isolation.mjs
node scripts/verify-docker-e2e.mjs
```

## AI Tools & Engineering Process

I planned the overall architecture, PostgreSQL schema, polling/diffing rules, failure-recovery flow, and scale trade-offs together with **Claude Opus** and **Gemini Neon**, using them to accelerate boilerplate, implementation, test suites, and QA review passes while steering every module and concurrency boundary. One place I changed what the AI proposed: it initially suggested a Postgres-only `SKIP LOCKED` queue to omit Redis, and I went with BullMQ + Redis for the shared Lua token bucket and `429 Retry-After` gate while keeping Postgres as the source of truth.
