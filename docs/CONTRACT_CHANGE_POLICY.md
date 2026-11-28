# PUNARNIRMAN — Contract Change Policy

**Owner:** Shrikar (Backend Architect)
**Scope:** The shared machine-readable contract layer in `backend/app/schemas/` and its generated artifacts in `backend/app/schemas/json_schema/`.
**Related:** `docs/SHRIKAR_ARCHITECTURE_AUDIT.md` (reconnaissance evidence, §15 disagreements, §16 unresolved decisions).

This document governs how shared schemas are owned, versioned, changed, and consumed. It applies to every developer whose module touches a shared contract: Aradhya (optimizer), Harsh (geospatial), Mayur (frontend), Shrikar (backend).

---

## 1. Schema Ownership

| Schema / artifact | Owner | Frozen / change authority |
|---|---|---|
| `Scenario`, `Block`, `BlockConfiguration`, `HousingCounts`, `FinancePolicy`, `ProvenanceRecord` | **Aradhya** (frozen optimizer contract, schema 1.0). `app/schemas/scenario.py` is a mirror, not a redefinition. | Any change requires **Aradhya's approval** first; Shrikar then mirrors it. |
| `ScheduleItem`, `ScheduleResult`, `DiagnosticsResult`, `CostIncreaseDisruption`, `ReplanRequest` | **Aradhya** (frozen). `app/schemas/schedule.py` / `optimization.py` are mirrors. | Same as above. |
| `OptimizationRequest`, `ScenarioOverrides` (POST /optimize body) | **Shrikar** + Mayur (the frontend already sends this shape) | Change requires **Mayur's approval**. Override *merge semantics* are UNRESOLVED (audit §15 item 5). |
| `OptimizationJob`/`Job`, `JobStatus`, `JobSubmissionResponse`, `HealthResponse`, `ScenarioSummary`, `ErrorResponse` | **Shrikar** + Mayur (mirrors `frontend/src/services/api.ts`) | Change requires **Mayur's approval**. |
| `VerificationReport`, `VerificationCheck`, `VerificationVerdict` | **Shrikar** | Change requires Mayur's approval (frontend gates rendering on it). |
| `PlanResult`, `PlanMetrics`, `PeriodState` | **Shrikar** | Change requires Mayur's approval (frontend gates rendering on it). |
| `ScheduleEvent`, `ScheduleEventType` | **Shrikar** (grounded in mathematical_model.md §5) | Internal to the verifier; still version-controlled. |
| Generated `backend/app/schemas/json_schema/*.json` + `index.json` | **Shrikar** (generated; never hand-edited) | Regenerated via `python -m app.schemas.export`. |
| `contracts/mathematical_model.md` | **Aradhya** (frozen MVP contract) | Out of scope for this policy; do not modify. |
| `data/processed/dharavi/*` publication contract (filenames served at `/data/...`, `blocks.geojson` publication, `DRH_*` block-ID adoption) | **Harsh** + Mayur | UNRESOLVED (audit §15 items 2–4). No schema in `app/schemas` depends on it yet. |

**Rule:** Shrikar's mirrors of Aradhya's frozen contract (`scenario.py`, `schedule.py`, the mirrored classes in `optimization.py`) must remain **field-for-field and validation-for-validation identical** to `app/optimizer/contracts.py`. Drift tests enforce this (see §7). No field may be added, removed, re-typed, or re-constrained in a mirror unilaterally — even "obvious" tightening (identifier regexes, upper bounds) is forbidden because it would reject inputs the optimizer accepts.

---

## 2. Versioning

- Every payload model carries `schema_version: Literal["1.0"]` (default `"1.0"`). The frozen optimizer contract is pinned to `"1.0"`.
- The canonical constant is `app.schemas.base.SCHEMA_VERSION` (`"1.0"`).
- Generated artifacts are version-controlled in git. `index.json` records the generating **pydantic version** and a SHA-256 digest per schema file, so any regeneration or drift is visible in a diff.
- A `schema_version` bump is a **breaking change by definition** and requires a coordinated change: Aradhya's frozen contract must bump first; Shrikar mirrors, re-runs drift tests, regenerates artifacts, and all consumers (frontend, storage) migrate in the same merge window.

---

## 3. Backward Compatibility

**Allowed without full approval process** (still notify affected owners):
- Adding a new optional field with a default to a **Shrikar-owned** schema (e.g. `PlanResult`, `VerificationReport`, job models) — the frontend ignores unknown response fields.
- Docstring/comment changes; regenerating artifacts after an approved change.

**Breaking — requires the process in §5:**
- Removing or renaming any field.
- Changing a field's type, constraints (min/max/ge/le), or enum values.
- Adding a required field without a default.
- Changing `schema_version` away from `"1.0"`.
- Any change to a **mirrored frozen class** (see §1) — including tightening validation.
- Changing `JobStatus` strings (`QUEUED`/`RUNNING`/`SUCCEEDED`/`FAILED`) — the frontend's polling loop and demo script depend on them verbatim.
- Changing the error envelope shape `{"error": {"message": ...}}` — `ApiError` in `frontend/src/services/api.ts` parses it.

All models use `extra="forbid"`. Consequence: **a consumer sending an unknown field gets a validation error**, so adding fields to a schema does NOT let other owners start sending them casually — coordination is still required before anyone sends new fields.

---

## 4. Known Disagreements (do not silently resolve)

These are documented in the audit §15 and must be settled by the named owners **before** any schema change papers over them:

1. **Preset enum** — frontend sends `'cost' | 'time'`; the frozen contract only accepts `'economic' | 'accelerated' | 'balanced'`. `app.schemas` uses the optimizer's `PresetName` (source of truth). Reconciliation options: change the frontend select values (Mayur) or alias-map in the API layer (Shrikar + Mayur + Aradhya). **Unresolved.**
2. **Satellite metadata filename** — frontend fetches `satellite_metadata.json`; Harsh writes `satellite_rgb.metadata.json`. **Unresolved** (Harsh + Mayur).
3. **`diagnostics` union looseness** — `ScheduleResult.diagnostics` is `DiagnosticsResult | dict | None` per the frozen contract; downstream consumers must tolerate all three forms. **Accepted as-is**; do not "fix" the mirror.
4. **Job linkage for replan** — the API must map `plan_id → (scenario, previous ScheduleResult)`; no linkage schema exists. Backend-internal concern (Shrikar), no wire change.
5. **`queue_mode` value** — `HealthResponse.queue_mode` is required but its value is UNRESOLVED (in-process vs arq/celery+Redis vs AWS SQS; audit §16 item 1). The API phase must decide and document the value before the demo.

---

## 5. Breaking-Change Process

1. **Proposal** — open an issue / PR description naming the schema, the change, the motivation, and a **list of affected developers** (use §1's ownership table; every affected owner must be listed).
2. **Approval** — obtain explicit approval from each affected owner. For mirrored frozen classes: Aradhya's approval is mandatory and must land in his contract first. For job/API DTOs: Mayur. For `PlanResult`/`VerificationReport`: Mayur (rendering gate) plus the finance/verification implementer.
3. **Implementation order** — (a) change the owning contract, (b) update the mirror if applicable, (c) update consumers in the same branch set, (d) regenerate artifacts, (e) update `index.json` and re-vendor drift fixtures only if the frozen contract itself changed (re-vendor from Aradhya's branch, never hand-edit).
4. **Verification** — `backend/tests/contracts` must pass, including the drift suite (§7) and `python -m app.schemas.export --check`.
5. **Documentation** — update this policy's disagreement/unresolved lists and the audit doc if the change resolves or creates a disagreement.

---

## 6. How Developers Consume the Generated Schemas

- **Runtime (Python):** import from `app.schemas` — `from app.schemas import Scenario, ScheduleResult, PlanResult, ...`. Never import models from `app.optimizer.contracts` in new code; the canonical package is the single source of truth for validation.
- **Machine-readable artifacts:** `backend/app/schemas/json_schema/*.json` — one self-contained JSON Schema per contract (dialect `2020-12`), plus `index.json` (schema version, pydantic version, SHA-256 per file). Consumers may read these directly for tooling, codegen (e.g. TypeScript types), or OpenAPI embedding without importing Python.
- **Regeneration:** `cd backend && python -m app.schemas.export` — deterministic output (sorted keys, fixed indentation, no timestamps). Committed artifacts must always match a fresh generation; `--check` (and the test `test_committed_artifacts_are_current`) fail otherwise.
- **Frontend:** Mayur consumes the JSON Schema artifacts (or the corresponding OpenAPI spec in the API phase) for type generation. The wire shapes guaranteed today by contract tests are listed in `backend/tests/contracts/test_serialization.py::TestFrontendWireShapes`.
- **Drift fixtures:** `backend/tests/contracts/fixtures/optimizer_contracts.py` is a byte-exact snapshot of Aradhya's `contracts.py` (`origin/feat/optimizer @ 70390cf`, git blob `f323e21b`). It is marked DO NOT EDIT. When the frozen contract legitimately changes, re-vendor from Aradhya's branch and update the blob reference in the fixture header — the drift tests will then pin the *new* frozen contract.

---

## 7. Enforcement

- `backend/tests/contracts/` — 125 tests covering acceptance, rejection, uniqueness, referential integrity, monetary non-negativity, JSON round-trips, frontend wire shapes, JSON Schema generation/reproducibility, and frozen-contract drift.
- `python -m app.schemas.export --check` — fails if committed artifacts are stale.
- The drift test `TestOptimizerDrift::test_json_schema_equivalence_for_mirrored_models` asserts **generated JSON Schema equality** for all 11 mirrored models against the vendored frozen contract, plus cross-model `model_dump()` validation both directions on Aradhya's own `benchmark_10.json` fixture. Any unilateral mirror change fails here.
- (Planned, API phase) a CI job running the contract suite on every backend/optimizer PR.

---

## 8. Version History

| Date | Change | Approved by |
|---|---|---|
| 2026-11-29 | Initial publication of `app/schemas` (schema 1.0), JSON Schema artifacts, governance policy. Mirrors: `Scenario`, `Block`, `BlockConfiguration`, `HousingCounts`, `FinancePolicy`, `ProvenanceRecord`, `ScheduleItem`, `ScheduleResult`, `DiagnosticsResult`, `CostIncreaseDisruption`, `ReplanRequest`. New: `OptimizationRequest`/`ScenarioOverrides`, `OptimizationJob`/`Job`/`JobSubmissionResponse`, `HealthResponse`, `ScenarioSummary`, `ErrorResponse`, `VerificationReport`/`VerificationCheck`, `PlanResult`/`PlanMetrics`/`PeriodState`, `ScheduleEvent`. | Pending team approval (audit §18 items 1–5) |
| 2026-11-29 | Finance-engine enablement (backward-compatible, Shrikar-owned schemas only): `PeriodState.cash_balance_inr` and `PlanMetrics.final_cash_balance_inr`/`min_cash_balance_inr` relaxed to allow negative values (infeasible trajectories must be representable so deficits can be measured — §4.4 non-negativity remains the feasibility criterion, reported via `financially_feasible`, never assumed). `PeriodState` gained optional fields with defaults: `opening_cash_balance_inr`, `capital_inflow_inr`, `revenue_recognized_inr`, `pending_revenue_inr`, `livelihood_penalty_inr`, `blocks_completed`. **Affected developer to notify: Mayur** (frontend consumes `PlanResult`/`PeriodState`; all additions optional with defaults, so payloads without them remain valid). JSON Schema artifacts regenerated; drift fixtures unchanged. | Shrikar (schema owner) |
| 2026-11-29 | Verification-engine enablement (backward-compatible, Shrikar-owned schemas only): `VerificationCheck` gained optional fields with defaults (`severity`, `applicability`, `block_ids`, `periods`, `expected`, `actual`, `explanation`); `VerificationReport` gained `solver_claimed_status`, `period_states`, `financial_summary` (all optional with defaults — the optimizer's claim is recorded, never trusted); new model `FinancialVerificationSummary`. `PeriodState` gained optional `displaced_households` and `housing_capacity`; `ScheduleEvent` gained optional `crew_count`. **Temporary-accommodation decision:** `mathematical_model.md` v1.0 defines no temporary/transit accommodation capacity; the verifier reports the corresponding check as `not_applicable` and cites the missing convention instead of inventing a constraint — a team decision must add the parameter (capacity per category, holding duration, cost) to the frozen contract first. **Affected developer to notify: Mayur** (frontend consumes `VerificationReport`; all additions optional with defaults). JSON Schema artifacts regenerated; drift fixtures unchanged. | Shrikar (schema owner) |
