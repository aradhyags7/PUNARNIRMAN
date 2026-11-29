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
| 6 | FastAPI backend | ✅ Implemented | Versioned scenario, job, verified plan, replan, and benchmark routes |
| 7 | Worker and queue architecture | ✅ Implemented | SQLite polling, SQS adapter, lease recovery, and immutable result publication |
| 8 | AWS deployment | ⏳ Prepared | Docker Compose, EC2/SQS/S3/CloudFront template, deployment guide |
| 9 | Integration and competition-readiness | 🔄 In progress | Local browser solve and cost-shock comparison verified. Approved Dharavi scenario inputs and live AWS smoke test remain |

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

### Phase 6 — FastAPI backend

The API implements the `/api/v1` scenario, optimization, job, verified plan, replan, and benchmark endpoints. Public limits cover the request body, active jobs, solver time, scenario size, and allowed overrides.

### Phase 7 — Worker and queue architecture

The worker runs the same solve-and-verify flow in both modes. SQLite protects the input snapshot, attempt lease, outbox, and terminal result reference. Integration tests cover SQS redelivery, failed publication, and expired attempts. Replans are checked against original commitments and revised expenditures.

### Phase 8 — AWS deployment

The [AWS guide](AWS_BUILD_SUMMARY.md) documents the single-host EC2 deployment and CloudFormation stack. Live provisioning and cloud verification require an approved account and budget.

### Phase 9 — Integration and competition-readiness

End-to-end tests, deployment verification, smoke tests and documentation.

- [x] Backend E2E: submit scenario → queue → worker → result → verification report
- [x] Browser E2E: load scenario defaults → verified plan → cost-shock comparison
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
| 2026-11-29 | 6–8 | Build Shrikar's remaining backend and AWS artifacts on the integration branch | API, worker, independent replan replay, and deployment template |

---

## Open decisions (to resolve as prompts arrive)

- Approved AWS account, budget, and deployment region.
- Geographic scenario publication using approved assumptions and block IDs.
