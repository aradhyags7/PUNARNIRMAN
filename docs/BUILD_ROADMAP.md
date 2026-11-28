# PUNARNIRMAN — Backend & AWS Build Roadmap

**Owner:** Shrikar (Backend & AWS Developer)
**Purpose:** single source of truth for what is built, what is next, and the prompts driving each phase.
**Last updated:** 2026-11-29

---

## Status at a glance

| # | Phase | Status | Evidence |
|---|---|---|---|
| 2 | Shared contracts and schemas | ✅ Done | commit `c641c30` |
| 3 | Financial engine | ✅ Done | commit `3856483` |
| 4 | Independent verification engine | ✅ Done | commit `5613ae6` |
| 5 | Persistence and storage | ✅ Done | `backend/app/storage/` + `docs/STORAGE.md`; 103 tests |
| 6 | FastAPI backend | ⏳ Next | `backend/app/api/` is a placeholder |
| 7 | Worker and queue architecture | ⏳ Planned | `backend/app/workers/` is a placeholder |
| 8 | AWS deployment | ⏳ Planned | `infra/` scaffolded, no deploy artifacts yet |
| 9 | Integration and competition-readiness | ⏳ Planned | — |

Legend: ✅ done · 🔄 in progress · ⏳ planned · ⛔ blocked

---

## Completed

### Phase 2 — Shared contracts and schemas

Pydantic models, validation, JSON Schema export and contract compatibility.

- `backend/app/schemas/`: `base`, `enums`, `scenario`, `schedule`, `optimization`, `finance`, `verification`, `job`, `api`, `export`, `__init__`
- Generated artifacts in `backend/app/schemas/json_schema/` (16 schemas + `index.json` with per-file SHA-256 + pydantic version)
- Contract tests in `backend/tests/contracts/` (incl. fixtures)
- Governance: `docs/CONTRACT_CHANGE_POLICY.md`; schema version pinned to `1.0`

**Standing constraints (carry into every later phase):**
- Mirrors of the frozen optimizer contract must stay field-for-field identical; no unilateral tightening.
- Generated JSON Schemas are never hand-edited — regenerate via `python -m app.schemas.export`.
- Any `schema_version` bump is breaking and coordinated across optimizer → backend → frontend/storage.

### Phase 3 — Financial engine

Construction expenditure, revenue timing, cash balance and financial metrics.

- `backend/app/finance/`: `construction`, `revenue`, `cashflow`, `metrics`, `reports`, `conventions`
- Tests in `backend/tests/finance/`

### Phase 4 — Independent verification engine

Event replay, period states, constraint checks and verification reports.

- `backend/app/verification/`: `event_parser`, `replay`, `checks`, `invariants`, `diagnostics`, `verifier`
- Tests in `backend/tests/verification/`
- Independently recomputes from the event stream rather than trusting engine output.

### Phase 5 — Persistence and storage

SQLite, job lifecycle, dataset storage and result storage.

- [x] SQLite schema v1 (`scenarios`, `datasets`, `jobs`, `results`), explicit transactions, WAL, indexes
- [x] Job lifecycle (`PENDING → QUEUED → RUNNING → VERIFYING → COMPLETED/FAILED`), attempt guards, terminal immutability
- [x] Dataset/scenario persistence (immutable content + object-storage references)
- [x] Result storage (schedule/plan/verification/financial report in object storage; references, digests, verification status and financial summary in SQLite)
- [x] Repository layer the API and worker share
- [x] Local + private-S3 object storage adapters (S3 tested with a fake client)
- [x] Idempotency: unique submission keys, redelivery-safe results, content-digest immutability
- [x] 103 storage tests; full backend suite 455 passing
- [x] Design/operations note: `docs/STORAGE.md`

**Contract note:** the persisted lifecycle is richer than the frozen frontend
`JobStatus`; `JobRecord.to_public_job()` maps `PENDING→QUEUED`,
`VERIFYING→RUNNING`, `COMPLETED→SUCCEEDED`. No wire schema was changed.

---

## Upcoming

### Phase 6 — FastAPI backend

Scenario submission, job retrieval, result retrieval and health endpoints.

- [ ] App factory + settings/config
- [ ] `POST /scenarios` (submit → job)
- [ ] `GET /jobs/{id}`, `GET /jobs/{id}/result`
- [ ] `GET /health`
- [ ] Error envelope per `ErrorResponse`; contract-shaped responses
- [ ] Tests in `backend/tests/api/`

### Phase 7 — Worker and queue architecture

Local queue adapter, SQS adapter, retries and idempotency.

- [ ] Queue interface with local + SQS adapters
- [ ] Worker loop: claim → run → persist → ack
- [ ] Retry/backoff policy and dead-letter handling
- [ ] Idempotency keys so duplicate deliveries cannot double-write
- [ ] Graceful shutdown / visibility-timeout behavior

### Phase 8 — AWS deployment

S3, CloudFront, worker deployment, configuration and security.

- [ ] S3 buckets (datasets, results, static frontend) + lifecycle rules
- [ ] CloudFront distribution for frontend/API edge
- [ ] Worker deployment target (ECS/Lambda — decide) + scaling
- [ ] Config/secrets handling, least-privilege IAM in `infra/iam/`
- [ ] Deploy scripts and environment matrix

### Phase 9 — Integration and competition-readiness

End-to-end tests, deployment verification, smoke tests and documentation.

- [ ] E2E: submit scenario → queue → worker → result → verification report
- [ ] Deployed-environment smoke tests
- [ ] Deployment verification checklist
- [ ] Demo script + updated README/docs

---

## Prompt log

Prompts arrive in order; each is logged here and mapped to a phase.

| Date | Phase | Prompt (summary) | Outcome |
|---|---|---|---|
| 2026-11-29 | — | Recap of built phases 2–4 and planned phases 5–9; "keep a track of this" | This roadmap created |
| 2026-11-29 | 5 | Implement the persistence and storage layer (SQLite, lifecycle, idempotency, local/S3 adapters); no AWS provisioning | Done — `backend/app/storage/`, 103 tests, `docs/STORAGE.md` |
| _pending_ | 6 | _next prompt (FastAPI backend)_ | — |

---

## Open decisions (to resolve as prompts arrive)

- Worker compute target: ECS Fargate vs Lambda (affects Phase 7/8 design).
- Production database: SQLite is implemented and confirmed for local/dev; a
  managed Postgres decision remains open for multi-worker AWS deployment. The
  repository boundary keeps it replaceable.
- Whether CloudFront fronts the API, the static frontend, or both.
- Auth model for the competition build (none / API key / Cognito).
