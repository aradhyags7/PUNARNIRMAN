# PUNARNIRMAN — Backend Architecture Audit

**Author:** Shrikar (Backend Architect — API, finance, verification, persistence, workers, AWS)
**Date:** 2026-11-29
**Method:** Read-only technical reconnaissance of the local checkout (`main`) and all remote branches via `git show` / `git ls-tree`. No developer files were modified. No AWS resources were provisioned.
**Scope:** Architecture, contracts, dependencies, tests, integration risks, implementation plan.

---

## 1. Executive Summary

The repository is an **empty skeleton on `main`**. All real work exists on three unmerged feature branches, one per owner:

| Branch | Owner | Head | Last commit | Content |
|---|---|---|---|---|
| `main` | — | `f9ec650` | 2026-11-29 00:27 IST | Monorepo folder skeleton only (all `.gitkeep`) |
| `origin/feat/optimizer` | Aradhya (Optimization & Research) | `70390cf` | 2026-11-29 00:48 IST | OR-Tools CP-SAT engine, Pydantic v2 contracts, benchmarks, mathematical model |
| `origin/harsh/geospatial-foundation` | Harsh (Geospatial) | `532e836` | 2026-11-29 02:09 IST | GeoJSON/raster preprocessing pipeline, Dharavi pilot data, CI workflow |
| `origin/mayur/frontend-p0` | Mayur (Frontend) | `630298b` | 2026-11-29 00:41 IST | React + Vite + MapLibre workspace, API client stubs, demo script |

Key facts:

- **No FastAPI, queue, worker, persistence, verification, finance, or AWS code exists anywhere in the repository.** A grep for `fastapi|celery|redis|postgres|sqlalchemy|arq|rq` across all three feature branches matches only one unrelated data file. The entire backend is Shrikar's greenfield.
- No merge commits exist; all branches diverge directly from the skeleton commit. Integration has not started.
- Aradhya's optimizer exposes a **frozen `ScheduleResult` contract** (schema 1.0) and explicitly defers to `app.schemas` "when Shrikar's schema package is present."
- Harsh's geospatial module explicitly declares itself **not a replacement for Shrikar's Scenario schema**; every generated block has `land_status=unknown`.
- Mayur's frontend already hard-codes the **FastAPI endpoints and response shapes** it expects, and deliberately gates plan rendering on the **canonical `PlanResult` and `VerificationReport` schemas, which are Shrikar's to publish and currently do not exist**.
- Contract disagreements found are documented in §15 and **not silently resolved**.

---

## 2. Repository State

### 2.1 Local checkout

- `main` checked out; working tree clean.
- Only files present: `.gitignore` (513 B), `README.md` (2 lines), `.github/workflows/.gitkeep`, and 30+ empty `.gitkeep` directories.
- `.gitignore` signals intended stack: Python (`.venv`, `pytest`, `mypy`, `ruff`), Node/Vite frontend, `.env` secrets, **local SQLite databases** (`*.db`, `*.sqlite`), and raw geospatial archives excluded from git.

### 2.2 Remote branches (evidence snapshot)

| Branch | Files | Notable content |
|---|---|---|
| `feat/optimizer` | 19 files | `backend/app/optimizer/*` (10 modules), `backend/tests/optimizer/*` (18 tests), `contracts/mathematical_model.md`, `docs/MATHEMATICS.md`, `docs/BENCHMARK_REPORT.md`, `benchmarks/*` (harness + results), `data/synthetic/benchmark_{10,25}.json` |
| `harsh/geospatial-foundation` | 42 files | `backend/app/geospatial/*` (7 modules + README), `backend/tests/geospatial/*` (29 tests), `backend/requirements-geo.txt`, `scripts/prepare_dharavi.py`, `data/raw/*`, `data/processed/dharavi/*` (boundary, buildings, satellite, manifest), `docs/DATA_PROVENANCE.md`, `.github/workflows/geospatial-ci.yml` |
| `mayur/frontend-p0` | 13 files | `frontend/*` (Vite app: App.tsx, MapWorkspace.tsx, services/api.ts, api.test.ts), `docs/DEMO_SCRIPT.md`, `docs/SUBMISSION_CHECKLIST.md` |

---

## 3. Existing Project Architecture (as-built)

```
┌──────────────────────────── Frontend (Mayur) ────────────────────────────┐
│ React 18 + Vite 5 + MapLibre GL 4.7                                       │
│ src/services/api.ts  → hard-coded /api/v1 client (FastAPI expected)      │
│ src/App.tsx          → scenario select, preset, capital/crews/starter    │
│                        housing/horizon controls, job polling, replan     │
│ src/components/MapWorkspace.tsx → static GeoJSON/PNG map layers          │
└──────────────────────────────────┬───────────────────────────────────────┘
                                   │ HTTP /api/v1 (NOT IMPLEMENTED — Shrikar)
                                   ▼
┌──────────────────────────── Backend (Shrikar — 100% greenfield) ─────────┐
│ api/ schemas/ services/ storage/ workers/ verification/ finance/         │
│ + FastAPI app entry, CORS, queue, persistence, deployment                │
└──────┬──────────────────────────┬────────────────────────────────────────┘
       │ in-process import        │ worker invokes solve()
       ▼                          ▼
┌─────────────────────────┐  ┌─────────────────────────────────────────────┐
│ Optimizer (Aradhya)     │  │ Geospatial (Harsh) — offline/CLI pipeline   │
│ app/optimizer           │  │ app/geospatial + scripts/prepare_dharavi.py │
│ contracts.py (Pydantic) │  │ boundary → imagery → roads → footprints     │
│ model.py  (CP-SAT)      │  │ → redevelopment blocks (land_status unknown)│
│ solver.py solve()       │  │ outputs: GeoJSON + JSON sidecars in data/   │
│ replan.py replan()      │  └─────────────────────────────────────────────┘
│ baselines, exhaustive,  │
│ diagnostics, extraction │
└─────────────────────────┘
```

The **optimizer is independently owned by Aradhya** and the **geospatial preprocessing pipeline is independently owned by Harsh**; Shrikar's backend orchestrates both without modifying either.

---

## 4. Existing File Structure (ownership-annotated)

```
d:\PUNARNIRMAN
├── .github/workflows/
│   ├── .gitkeep
│   └── geospatial-ci.yml                  [Harsh]
├── backend/
│   ├── app/
│   │   ├── api/            (.gitkeep)     [Shrikar — EMPTY]
│   │   ├── finance/        (.gitkeep)     [Shrikar — EMPTY]
│   │   ├── geospatial/                    [Harsh]
│   │   │   ├── README.md, __init__.py
│   │   │   ├── geometry.py    → prepare_study_area(), StudyAreaManifest
│   │   │   ├── imagery.py     → search_sentinel2_scenes()
│   │   │   ├── raster.py      → download_sentinel2_rgb()
│   │   │   ├── footprints.py  → download_google_open_buildings()
│   │   │   ├── roads.py       → download_osm_roads(), build_overpass_road_query()
│   │   │   └── blocks.py      → generate_redevelopment_blocks()
│   │   ├── optimizer/                      [Aradhya]
│   │   │   ├── contracts.py   → Scenario, ScheduleResult, ReplanRequest, ...
│   │   │   ├── model.py, constraints.py, objectives.py   (CP-SAT)
│   │   │   ├── solver.py      → solve()
│   │   │   ├── replan.py      → replan()
│   │   │   ├── baselines.py   → run_baseline()
│   │   │   ├── exhaustive.py  → solve_exhaustive()
│   │   │   ├── diagnostics.py → diagnose()
│   │   │   └── extraction.py  → extract_schedule_from_solver(),
│   │   │                        summarize_schedule_economics()
│   │   ├── schemas/      (.gitkeep)       [Shrikar — EMPTY]
│   │   ├── services/     (.gitkeep)       [Shrikar — EMPTY]
│   │   ├── storage/      (.gitkeep)       [Shrikar — EMPTY]
│   │   ├── verification/ (.gitkeep)       [Shrikar — EMPTY]
│   │   └── workers/      (.gitkeep)       [Shrikar — EMPTY]
│   ├── requirements-geo.txt                [Harsh]
│   └── tests/
│       ├── api/          (.gitkeep)       [Shrikar — EMPTY]
│       ├── contracts/    (.gitkeep)       [Shrikar — EMPTY]
│       ├── finance/      (.gitkeep)       [Shrikar — EMPTY]
│       ├── integration/  (.gitkeep)       [Shrikar — EMPTY]
│       ├── verification/ (.gitkeep)       [Shrikar — EMPTY]
│       ├── optimizer/                      [Aradhya] 18 tests + fixtures
│       └── geospatial/                     [Harsh]    29 tests
├── benchmarks/                             [Aradhya]
│   ├── generate_instances.py, run_benchmarks.py, validate_small_cases.py
│   └── results/results.json, results.csv   (verification_status:
│                                            PENDING_INDEPENDENT_VERIFIER)
├── contracts/
│   ├── mathematical_model.md               [Aradhya — frozen MVP contract v1.0]
│   └── fixtures/            (.gitkeep)
├── data/
│   ├── raw/dharavi_sra_2016_kumbhar_wada.geojson (+provenance)  [Harsh]
│   ├── processed/dharavi/    boundary.geojson, buildings.geojson,
│   │                         buildings_published_min.geojson, satellite_rgb.png,
│   │                         satellite_rgb.metadata.json, study_area_manifest.json,
│   │                         *.provenance.json                              [Harsh]
│   ├── synthetic/            benchmark_10.json, benchmark_25.json   [Aradhya]
│   └── README.md                                                      [Harsh]
├── docs/
│   ├── MATHEMATICS.md, BENCHMARK_REPORT.md        [Aradhya]
│   ├── DATA_PROVENANCE.md                         [Harsh]
│   └── DEMO_SCRIPT.md, SUBMISSION_CHECKLIST.md    [Mayur]
├── frontend/                                   [Mayur]
│   ├── index.html, package.json, tsconfig.json, vite.config.ts
│   └── src/ App.tsx, main.tsx, services/api.ts, styles/globals.css,
│         components/MapWorkspace.tsx, tests/api.test.ts
├── infra/aws, infra/iam, infra/nginx   (.gitkeep)  [Shrikar — EMPTY]
├── scripts/prepare_dharavi.py                    [Harsh]
├── .gitignore, README.md
```

---

## 5. Ownership Boundaries (Shrikar)

**Shrikar owns and is solely responsible for:**

- `backend/app/api/` — FastAPI routes, request validation, CORS, error envelope.
- `backend/app/schemas/` — canonical Pydantic schemas (`Scenario`, job models, **`PlanResult`**, **`VerificationReport`**, API DTOs).
- `backend/app/services/` — orchestration (submit → queue → worker → verify → finance → persist).
- `backend/app/storage/` — persistence of scenarios, jobs, raw `ScheduleResult`, immutable plans.
- `backend/app/workers/` — job queue and the optimization worker that invokes Aradhya's `solve()`.
- `backend/app/verification/` — independent event-replay verification of `ScheduleResult`.
- `backend/app/finance/` — financial calculations producing `PlanResult`.
- `backend/tests/{api,contracts,finance,integration,verification}/` — all backend tests.
- `backend/requirements.txt` (shared runtime requirements), backend CI workflow.
- `infra/{aws,iam,nginx}/` — deployment artifacts (**not to be provisioned now**).
- The `docs/SHRIKAR_ARCHITECTURE_AUDIT.md` (this document) and future Shrikar-owned contract documents.

**Not Shrikar's (do not modify):**

- `backend/app/optimizer/*` and `backend/tests/optimizer/*` — Aradhya.
- `backend/app/geospatial/*`, `backend/tests/geospatial/*`, `scripts/prepare_dharavi.py`, `data/*` — Harsh.
- `frontend/*` and its docs — Mayur.
- `contracts/mathematical_model.md` — Aradhya (frozen MVP contract).

---

## 6. Interfaces Expected from Aradhya (Optimizer)

Source: `origin/feat/optimizer:backend/app/optimizer/contracts.py`, `__init__.py`, `solver.py`, `replan.py`.

### 6.1 Public functions (import path `app.optimizer`)

```python
solve(scenario, preset="balanced", time_limit_seconds=10.0, *,
      num_search_workers=2, random_seed=42, enforce_public_bounds=False,
      cost_fn=..., fixed_starts=None, min_unfixed_start_period=0) -> ScheduleResult

replan(scenario, previous_schedule, request, time_limit_seconds=10.0, *,
       num_search_workers=2, random_seed=42) -> ScheduleResult

diagnose(...) -> DiagnosticsResult
run_baseline(scenario, strategy, ...) -> ScheduleResult
solve_exhaustive(scenario, ...) -> ScheduleResult      # exact reference (small N)
```

- `enforce_public_bounds=True` raises if `time_limit_seconds > MAX_PUBLIC_SOLVE_SECONDS` (**15.0 s**). Shrikar's public worker **must** set this flag.
- Protective bounds: `MAX_REDEVELOPMENT_BLOCKS = 25`, `MAX_CONFIGS_PER_BLOCK = 3`, `MAX_HORIZON_PERIODS = 32`.
- `replan()` raises unless `previous_schedule.status ∈ {OPTIMAL, FEASIBLE}` — the worker must persist the raw `ScheduleResult` of the original plan to support replanning.

### 6.2 Input: `Scenario` (Pydantic v2, `extra="forbid"`, `schema_version="1.0"`)

- `scenario_id`, `name`, `dataset_kind ∈ {observed, estimated, synthetic, mixed}`, `currency="INR"`, `period_months=6`, `horizon_periods`, `initial_capital_inr`, `max_parallel_crews`, `starter_housing: HousingCounts`, `finance_policy: {construction_payment:"upfront", sale_revenue_lag_periods=1}`, `blocks: list[Block]`, `provenance: list[ProvenanceRecord]`.
- `HousingCounts = {standard, accessible, livelihood}` (all `int ≥ 0`).
- `Block = {block_id, geometry_id?, land_status, required_redevelopment, existing_households, provenance_ref, configurations: list[BlockConfiguration]}`.
  - Hard validation: a `required_redevelopment=true` block **must** have `land_status="scenario_approved"` and **at least one** configuration.
- `BlockConfiguration = {configuration_id, duration_periods, crew_requirement, rehab_capacity, total_cost_inr, sale_revenue_inr, livelihood_penalty=0, height_m?, gross_floor_area_m2?, provenance_ref}`.
- Cross-validation: every `provenance_ref` (block and configuration) must exist in `scenario.provenance`.
- Presets: `PresetName = Literal["economic", "accelerated", "balanced"]`.

### 6.3 Output: `ScheduleResult` (raw optimizer output; frozen per mathematical_model.md §12.1)

```json
{
  "schema_version": "1.0",
  "scenario_id": "...",
  "status": "OPTIMAL | FEASIBLE | INFEASIBLE | UNKNOWN | MODEL_INVALID | ERROR",
  "preset": "balanced",
  "solver_runtime_ms": 6.54,
  "objective_value": 1800000.0,
  "best_objective_bound": 1800000.0,
  "schedule": [ {"block_id", "configuration_id", "start_period", "completion_period"}, ... ],
  "diagnostics": {...}   // DiagnosticsResult | dict | null (loose union)
}
```

**Important:** `ScheduleResult` contains **no financial totals** — no cash flow, no cost/revenue summary. `summarize_schedule_economics()` (Aradhya's `extraction.py`) computes benchmark-only totals (`total_cost_inr`, `makespan_periods`, `total_livelihood_penalty`, `realized_revenue_within_horizon_inr`, `pending_revenue_after_horizon_inr`, `final_cash_balance_inr`, `min_cash_balance_inr`) — usable as a reference seed for finance, but **the canonical `PlanResult` is Shrikar's**.

`_solver_metadata` is a Pydantic `PrivateAttr` — never serialized to JSON. Do not expect it from persisted results.

### 6.4 Replan contract

`ReplanRequest = {schema_version:"1.0", plan_id, disruption: {type:"construction_cost_increase", effective_period, increase_basis_points}, preset}` — matches the frontend's replan payload exactly (verified).

---

## 7. Interfaces Expected from Harsh (Geospatial)

Source: `origin/harsh/geospatial-foundation:backend/app/geospatial/README.md`, module signatures.

### 7.1 Module interface (function-per-concern, file-path based, CLI exposed via `scripts/prepare_dharavi.py`)

| Function | Purpose | Output |
|---|---|---|
| `prepare_study_area(boundary_path, output_dir)` | Validate/repair/dissolve boundary | `boundary.geojson` (EPSG:4326) + `study_area_manifest.json` |
| `search_sentinel2_scenes(bbox, start, end, ...)` | Earth Search STAC query | scene catalog |
| `download_sentinel2_rgb(scene, boundary_path, output_path, ...)` | B04/B03/B02 COG clip + stretch | `satellite_rgb.png` + `satellite_rgb.metadata.json` |
| `download_google_open_buildings(boundary_path, output_path, ...)` | Google Open Buildings V3 clip | `buildings.geojson` + provenance sidecar |
| `download_osm_roads(boundary_path, output_path, ...)` | Overpass highway ways clip | roads GeoJSON + attribution |
| `generate_redevelopment_blocks(boundary_path, buildings_path, output_path, target_blocks=15, min_blocks=10, max_blocks=25, metric_crs="EPSG:32643")` | Grid partition + footprint assignment | `blocks.geojson` + partition metadata |

### 7.2 Blocks output schema (the layer that must feed scenario authoring)

Each feature: `{block_id: "DRH_<hash12>", grid_row, grid_column, land_status: "unknown", partition_method: "boundary_clipped_grid", area_m2, building_count, building_footprint_area_m2, building_coverage_ratio, geometry}`.

Explicit invariants (from Harsh's module docstrings and metadata):
- **`land_status` is always `"unknown"`** — never `scenario_approved`. Approval is an external assumption.
- `building_count` is **distinct footprint features, not households**.
- Block IDs are deterministic (geometry hash) for unchanged inputs.
- "Local geospatial manifest; **not a replacement for Shrikar's Scenario schema**."

### 7.3 Published pilot data (`data/processed/dharavi/`)

- `study_area_manifest.json`: study area `STUDY_964282C310C1`, area 141,437 m², EPSG:4326 output / EPSG:32643 metric, SHA-256 geometry fingerprint.
- `boundary.geojson`, `buildings.geojson` (**1 feature**; precision target 90, confidence ≥ 0.903), `buildings_published_min.geojson` (**1785 features**; confidence ≥ 0.65), `satellite_rgb.png` (95×108) + metadata (includes `image_path`, `coordinates` — compatible with frontend's overlay logic), provenance sidecars for every asset.
- **`blocks.geojson` is NOT committed** — it is generated by the CLI and must be published before the frontend block layer can load.
- Source data: SRA 2016 Kumbhar Wada clusters (CC BY 4.0, `mumbai_spatial_data`), historical pilot boundary — not a statutory sector boundary.

---

## 8. Interfaces Expected by the Frontend (Mayur)

Source: `origin/mayur/frontend-p0:frontend/src/services/api.ts`, `App.tsx`, `MapWorkspace.tsx`, `docs/DEMO_SCRIPT.md`. These shapes are **already coded**; Shrikar's FastAPI must satisfy them.

### 8.1 REST API (prefix `/api/v1`, `VITE_API_BASE_URL` configurable; **no Vite dev proxy configured**)

| Endpoint | Expected response |
|---|---|
| `GET /api/v1/health` | `{status?, schema_version?, queue_mode?}` — demo script requires "actual queue mode" |
| `GET /api/v1/scenarios` | `ScenarioSummary[] = {scenario_id, name, dataset_kind?}[]` |
| `POST /api/v1/optimize` | `{job_id, status: JobStatus}` |
| `GET /api/v1/jobs/{id}` | `Job = {job_id, status: 'QUEUED'\|'RUNNING'\|'SUCCEEDED'\|'FAILED', solver_status?, plan_id?, error?}` |
| `GET /api/v1/plans/{id}` | `unknown` — **gated on canonical `PlanResult` schema (Shrikar)** |
| `GET /api/v1/plans/{id}/verification` | `unknown` — **gated on canonical `VerificationReport` schema (Shrikar)** |
| `POST /api/v1/plans/{id}/replan` | `{job_id, status}` |

- Error envelope: `{error: {message}}` with HTTP status (frontend `ApiError` parses it).
- Polling: every 2.5 s until terminal job status; on `SUCCEEDED` the frontend requires `plan_id`; `solver_status` is displayed separately from job status (`INFEASIBLE` vs `UNKNOWN`/`MODEL_INVALID` handled distinctly).
- `POST /optimize` body (from `App.tsx`):
  `{scenario_id, preset, overrides: {initial_capital_inr, max_parallel_crews, starter_housing: {standard, accessible, livelihood}, horizon_periods}}`
- Replan body matches Aradhya's `ReplanRequest` exactly (verified field-for-field).

### 8.2 Static geospatial assets (MapWorkspace fetches at browser origin)

- `/data/processed/dharavi/buildings.geojson`
- `/data/processed/dharavi/blocks.geojson`
- `/data/processed/dharavi/satellite_metadata.json` (with `image_path`, `coordinates[4]`)

### 8.3 Gated by Shrikar (frontend states this verbatim)

> "The immutable plan and independent verification response have been fetched. Detailed rendering is intentionally gated until the canonical PlanResult and VerificationReport schemas are published by the backend owner."

---

## 9. Existing Dependencies

| Area | Dependency | Version | Declared in |
|---|---|---|---|
| Geospatial | `geopandas` | 1.2.0 | `backend/requirements-geo.txt` |
| Geospatial | `shapely` | 2.2.0 | same |
| Geospatial | `pyproj` | 3.7.2 | same |
| Geospatial | `rasterio` | 1.4.4 (Python ≤3.11 constraint documented) | same |
| Geospatial | `pystac-client` | 0.9.1 | same |
| Geospatial | `Pillow` | 12.1.0 | same |
| Geospatial | `requests` | 2.32.5 | same |
| Geospatial (CI) | `pytest` | 9.0.2 | `.github/workflows/geospatial-ci.yml` |
| Optimizer | `ortools` | 9.15.6755 (per benchmark report) | **not pinned anywhere** (no requirements file on branch) |
| Optimizer | `pydantic` | v2 (API usage: `model_validate`, `field_validator`, `PrivateAttr`) | **not pinned anywhere** |
| Frontend | `react`, `react-dom` | 18.3.1 | `frontend/package.json` |
| Frontend | `maplibre-gl` | 4.7.1 | same |
| Frontend | `vite` | 5.4.10 | same (dev) |
| Frontend | `typescript` | 5.6.3 | same (dev) |
| Frontend | `vitest` | 2.1.4 | same (dev) |
| Frontend | `@vitejs/plugin-react` | 4.3.3 | same (dev) |

Python baseline: **3.11** (stated by both backends' docs/CI).

---

## 10. Missing Dependencies (to be introduced by Shrikar)

| Dependency | Purpose |
|---|---|
| `fastapi` + `uvicorn[standard]` | API server |
| `pydantic` (pinned, ≥2) | Shared schema runtime (already implicitly required by optimizer) |
| `ortools` (pinned, ==9.15.6755 per Aradhya's benchmark report) | Solver runtime in the worker |
| SQLite driver (`sqlite3` stdlib or `aiosqlite`) | MVP persistence (SQLite is hinted by `.gitignore`) |
| `httpx` + `pytest`, `pytest-asyncio` | API tests |
| `ruff` / `mypy` (optional, hinted by `.gitignore`) | Lint/type checks |
| Queue runtime | **UNRESOLVED** — in-process asyncio queue vs `arq`/`celery`+Redis vs AWS SQS (see §16) |
| ORM | **UNRESOLVED** — raw SQL vs `sqlalchemy` vs `sqlmodel` |

**Do not add anything to Harsh's `requirements-geo.txt`.** Shrikar's pins go in a new `backend/requirements.txt`.

---

## 11. Data-Flow Diagram (target system, per the required flow)

```
┌──────────────┐  GET /api/v1/health, /scenarios
│   Frontend   │◄────────────────────────────────────────────────┐
│ (Mayur P0)   │                                                 │
└──────┬───────┘                                                 │
       │ POST /api/v1/optimize {scenario_id, preset, overrides}  │
       │ GET  /api/v1/jobs/{id}          (poll 2.5 s)            │
       │ GET  /api/v1/plans/{id} (+/verification)                │
       ▼                                                         │
┌──────────────────────────────────────┐                         │
│ FastAPI  (Shrikar: api/, schemas/)   │                         │
│ 1. Validate merged Scenario          │──► 422 {error:{message}}│
│ 2. Create Job (status QUEUED)        │                         │
└──────────────┬───────────────────────┘                         │
               │ persist Job + Scenario snapshot                 │
               ▼                                                 │
┌──────────────────────────────────────┐                         │
│ Persistence  (Shrikar: storage/)     │ jobs, scenarios,        │
│ SQLite MVP; plans immutable          │ raw ScheduleResult,     │
└──────────────┬───────────────────────┘ PlanResult, Verification│
               │ enqueue job                                    │
               ▼                                                 │
┌──────────────────────────────────────┐                         │
│ Queue        (Shrikar: workers/)     │ technology UNRESOLVED   │
└──────────────┬───────────────────────┘                         │
               │ dispatch (status RUNNING)                       │
               ▼                                                 │
┌──────────────────────────────────────┐                         │
│ Optimization worker (Shrikar)        │ solve(scenario, preset, │
│ enforce_public_bounds=True, ≤15 s    │ time_limit, ...)        │
└──────────────┬───────────────────────┘                         │
               ▼                                                 │
┌──────────────────────────────────────┐                         │
│ Aradhya's optimizer (owned by        │ Scenario ─►             │
│ Aradhya; never modified by Shrikar)  │ Raw ScheduleResult      │
└──────────────┬───────────────────────┘ (no finance fields)     │
               │ Raw ScheduleResult                              │
               ▼                                                 │
┌──────────────────────────────────────┐                         │
│ Independent verification (Shrikar)   │ event-replay per        │
│ verification/replay.py               │ mathematical_model.md §5│
└──────────────┬───────────────────────┘ ─► VerificationReport   │
               ▼                                                 │
┌──────────────────────────────────────┐                         │
│ Financial calculations (Shrikar)     │ period cash flows, cost,│
│ finance/calculations.py              │ revenue, livelihoods    │
└──────────────┬───────────────────────┘ ─► PlanResult           │
               │ Persisted PlanResult (immutable, plan_id)       │
               └─────────────────────────────────────────────────┘
        Job terminal state SUCCEEDED {plan_id} ─► frontend fetches
        PlanResult + VerificationReport, renders only if verified.

Replan loop: POST /plans/{id}/replan → ReplanRequest → replan(scenario,
previous_schedule, request) → same verification + finance chain →
NEW PlanResult (new plan_id, original plan immutable).

Offline leg (Harsh, not in request path):
raw data → prepare_study_area → imagery/roads/buildings download →
generate_redevelopment_blocks (blocks.geojson, land_status=unknown)
→ scenario authoring (UNRESOLVED owner) → stored Scenario.
```

---

## 12. Existing Tests and Their Status

| Suite | Tests | CI | Local status (this environment) |
|---|---|---|---|
| Optimizer (`backend/tests/optimizer`) | 18 test functions + fixtures + conftest | **none** | Cannot run here: `ortools`/`pydantic` not installed in this checkout; branch is remote-only. Aradhya's committed benchmark report claims 30-instance math equivalence (CP-SAT vs exhaustive) passing. |
| Geospatial (`backend/tests/geospatial`) | 29 tests across 8 files | `geospatial-ci.yml` (pytest 9.0.2, Python 3.11, PR + push triggers) | Cannot run here: geo deps not installed. CI exists but last run status is not verifiable from this environment. |
| Frontend (`frontend/src/tests`) | 2 vitest tests (`api.test.ts`) | **none** | `node_modules` absent locally; `npm install` needed. |
| Backend (Shrikar) | **0** | **none** | All test dirs are empty `.gitkeep`s. |

No CI exists for the optimizer, the frontend, or (yet) the backend.

---

## 13. Backend Implementation Plan (dependency-ordered)

See §17 for the exact file list. Each phase ends with passing tests before the next begins. **No phase modifies Aradhya's, Harsh's, or Mayur's files.**

| # | Phase | Deliverable | Depends on |
|---|---|---|---|
| 0 | **Contract freeze** | Team approval of PlanResult, VerificationReport, Job, OptimizeRequest DTO (see §17A) | Team |
| 1 | **Schemas** | `app/schemas/*`: canonical `PlanResult`, `VerificationReport`, `Job`/`JobStatus`, API DTOs; re-export/coerce adapters for Aradhya's `app.optimizer.contracts` models (resolves the "uses app.schemas when present" fallback divergence) | Phase 0 |
| 2 | **Contract tests** | `tests/contracts/*`: validate optimizer fixtures against canonical schemas; validate frontend DTOs against FastAPI models | Phases 0–1 |
| 3 | **Storage** | `app/storage/*`: SQLite (MVP), tables for scenarios, jobs, raw `ScheduleResult`, `PlanResult` (immutable), verification reports; replay-safe job lifecycle | Phases 1–2 |
| 4 | **Worker + queue** | `app/workers/*`: queue abstraction; optimization worker calling `solve(enforce_public_bounds=True, time_limit≤15s, num_search_workers≤2)`; replan worker calling `replan()` with the persisted original `ScheduleResult` | Phase 3 |
| 5 | **Verification** | `app/verification/replay.py`: independent event-replay per `contracts/mathematical_model.md` §4/§5 (housing cascade, crews, cash, ordering); emits `VerificationReport` | Phases 1–3 |
| 6 | **Finance** | `app/finance/calculations.py`: period-state cash flows, totals, livelihood impact → `PlanResult` | Phases 1, 5 |
| 7 | **Services** | `app/services/*`: orchestrator wiring submit → queue → worker → verify → finance → persist | Phases 3–6 |
| 8 | **API** | `app/api/*` + `app/main.py`: endpoints exactly per §8.1, error envelope, CORS for the Vite dev origin, `queue_mode` in health | Phases 1, 7 |
| 9 | **Integration tests** | `tests/integration/*`: end-to-end against Aradhya's fixtures + Harsh's pilot data | Phases 7–8 |
| 10 | **CI + requirements** | `backend/requirements.txt`, `.github/workflows/backend-ci.yml` | Phase 8 |
| 11 | **Static assets decision** | Serve `/data/processed/dharavi/*` (backend route) or frontend `publicDir` change (requires Mayur) — see §16 | Team |
| 12 | **AWS deployment** | `infra/*` design only; **provisioning deferred until explicit approval** | Phases 8–11 |

---

## 14. Integration Risks

1. **Schema drift between Aradhya's `contracts.py` and Shrikar's future `app.schemas`.** The optimizer's docstring says it will "use `app.schemas` when present" but today ships its own `extra="forbid"` models. Any field mismatch becomes a runtime 500 in the worker, not a visible API error. Mitigation: contract tests (Phase 2) before any API work.
2. **No scenario exists that satisfies the optimizer's hard validation with real data.** Harsh's blocks are `land_status=unknown`; the optimizer rejects `required_redevelopment` blocks that are not `scenario_approved` with ≥1 configuration. Nobody currently owns enriching blocks → households/configurations/provenance. Without it, only Aradhya's synthetic scenarios can run.
3. **Solve budget vs UX.** Public solve cap is 15 s and default is 10 s; CP-SAT may return `UNKNOWN` (timeout) on real 15–25 block scenarios. Frontend already renders `UNKNOWN` correctly ("not an infeasibility verdict") — the worker must always surface `solver_status` distinctly from job status.
4. **Replay fidelity for verification.** `ScheduleResult` carries only start/completion per block; the verifier must independently reconstruct the event ordering (§5 of the mathematical contract: completions → crew release → capacity credit → revenue → simultaneous starts → expenditure → crew reservation). Any ordering deviation yields false REJECTED verdicts on valid plans.
5. **Finance inputs for replan.** Shocked costs (`increase_basis_points`) are not part of `ScheduleResult`; finance must recompute costs from `ReplanRequest` parameters, otherwise revised plans carry pre-shock financials.
6. **Static asset 404s.** `MapWorkspace` fetches `/data/processed/dharavi/{buildings,blocks}.geojson` and `satellite_metadata.json`; Vite's default `publicDir` is `frontend/public`, so these paths 404 in dev; `blocks.geojson` is not even committed. The demo script blocks on this ("geographic assets visible").
7. **Branch integration debt.** No merge commits; three long-lived feature branches. Merging in the wrong order will produce empty conflicts in shared skeleton dirs (`.gitkeep` churn) and duplicated `.gitignore` edits.

---

## 15. Contract Inconsistencies (documented, not resolved)

| # | Topic | Side A | Side B | Status |
|---|---|---|---|---|
| 1 | **Preset enum** | Frontend `Preset = 'balanced' \| 'cost' \| 'time'` (App.tsx UI labels: "Cost-conscious", "Time-conscious") | Optimizer `PresetName = 'economic' \| 'accelerated' \| 'balanced'` | **DISAGREEMENT** — both accept `balanced`; `cost`/`time` would be rejected by `Scenario`/`solve()` validation. One side must change (frontend is Mayur's file) or the API must map aliases. |
| 2 | **Satellite metadata filename** | Frontend fetches `satellite_metadata.json` | Harsh writes `satellite_rgb.metadata.json` (fields `image_path`, `coordinates` are otherwise compatible) | **DISAGREEMENT** — rename at publication or change frontend constant. |
| 3 | **Building layer** | Frontend fetches `buildings.geojson` | Harsh publishes two layers: `buildings.geojson` (**1 feature**, precision 90) and `buildings_published_min.geojson` (**1785 features**, confidence ≥0.65); block generation CLI defaults to the strict file | **UNRESOLVED** — which layer is authoritative for scenario authoring and display is not stated anywhere. |
| 4 | **Blocks publication** | Frontend + demo script require `blocks.geojson` served at `/data/...` and "every displayed block ID maps to a solver block" | Harsh generates `blocks.geojson` on demand but does not commit it; block IDs are `DRH_<hash12>` with no households/configurations | **UNRESOLVED** — publication path and scenario adoption of `DRH_*` block IDs undefined. |
| 5 | **`POST /optimize` DTO** | Frontend sends `{scenario_id, preset, overrides:{initial_capital_inr, max_parallel_crews, starter_housing, horizon_periods}}` | Optimizer requires a full `Scenario` (blocks + provenance) | Not a conflict per se (stored scenario + overrides), but the DTO, override semantics, and merge rules are **defined nowhere**. |
| 6 | **Verification verdict** | Optimizer bench results use ad-hoc `verification_status: "PENDING_INDEPENDENT_VERIFIER"` | Frontend gates rendering on a `VerificationReport` that does not exist | **UNRESOLVED** — status enum for accepted/rejected/missing verification undefined. |
| 7 | **`health.schema_version`** | Frontend displays it; Scenario `schema_version` is `"1.0"` | No API-level schema version is defined anywhere | **UNRESOLVED**. |
| 8 | **Job status enum** | Defined only in frontend TypeScript (`QUEUED/RUNNING/SUCCEEDED/FAILED`) | No backend definition exists | **UNRESOLVED** — Shrikar to codify; must match frontend strings. |
| 9 | **`diagnostics` field** | `ScheduleResult.diagnostics` is `DiagnosticsResult \| dict \| None` (loose union) | Downstream (verification, frontend) needs a stable shape | **UNRESOLVED** — looseness inherited from the frozen contract; downstream must tolerate all three forms. |
| 10 | **`replan` plan linkage** | Frontend sends `plan_id` from the Job | `replan()` needs the **original Scenario + previous ScheduleResult**, which only the backend can supply | API must map `plan_id → (scenario, previous_schedule)`; linkage schema undefined. |

---

## 16. Unresolved Decisions (need team input)

1. **Queue technology and `queue_mode` value** (frontend health check and demo script depend on it): in-process asyncio queue vs `arq`/`celery`+Redis vs AWS SQS.
2. **Persistence** for MVP: SQLite (hinted by `.gitignore`; simplest, single-node) vs Postgres (multi-worker, AWS-ready). Affects `storage/` design.
3. **Scenario authoring ownership**: who converts Harsh's `blocks.geojson` (+ assumptions) into an approved `Scenario` (households, configurations, costs, revenues, provenance)? Currently unowned — this is the biggest content gap.
4. **Static asset serving** for `/data/processed/dharavi/*`: backend static route vs Vite `publicDir` override (would modify Mayur's `vite.config.ts` — requires his approval).
5. **Preset reconciliation** (inconsistency #1): change frontend labels/values (Mayur) vs backend alias mapping (`cost→economic`, `time→accelerated`). Alias mapping hides the divergence but keeps the optimizer contract pure.
6. **Verification verdict enum** and whether `REJECTED`/missing verification blocks plan retrieval (frontend renders only verified plans).
7. **Plan immutability/revision model**: replan creates a new immutable plan; define parent linkage and retention.
8. **Time budget policy** for public solves: fixed 10 s vs adaptive up to 15 s cap.
9. **`app.schemas` authority**: should the optimizer's `contracts.py` be replaced by `app.schemas` imports (Aradhya's stated intent) or kept self-contained with coerce adapters? This changes nothing in Aradhya's behavior but decides the single source of truth.
10. **AWS deployment shape** (EC2/ECS/Fargate + ALB + S3 static site vs Vercel for frontend): design-only until approval; no provisioning.

---

## 17. Exact Files Shrikar Should Create (proposal, dependency-ordered)

### Phase 0–2 — contracts & schemas
- `contracts/backend_api.md` — REST contract (endpoints, DTOs, error envelope, job lifecycle, `queue_mode`).
- `contracts/plan_result_schema.md` — canonical `PlanResult` (period states, cash flow, totals, immutable plan metadata).
- `contracts/verification_report_schema.md` — canonical `VerificationReport` (verdict, checks, discrepancies).
- `backend/app/schemas/__init__.py`
- `backend/app/schemas/job.py` — `JobStatus`, `Job`, `OptimizeRequest`, `ReplanRequest` passthrough.
- `backend/app/schemas/plan.py` — `PlanResult`, period-state models.
- `backend/app/schemas/verification.py` — `VerificationReport`, verdict enum.
- `backend/app/schemas/scenario.py` — coerce adapters to Aradhya's `app.optimizer.contracts` models (no duplicate definitions that could drift).
- `backend/tests/contracts/test_api_dtos.py`, `test_plan_result.py`, `test_verification_report.py`, `test_optimizer_compat.py`.

### Phase 3 — storage
- `backend/app/storage/__init__.py`, `db.py`, `models.py` (if ORM chosen) or `schema.sql`, `jobs.py`, `scenarios.py`, `plans.py`, `verifications.py`.

### Phase 4 — workers
- `backend/app/workers/__init__.py`, `queue.py`, `optimizer_worker.py`, `replan_worker.py`.

### Phase 5 — verification
- `backend/app/verification/__init__.py`, `replay.py` (event replay per mathematical_model.md §5), `checks.py`.

### Phase 6 — finance
- `backend/app/finance/__init__.py`, `calculations.py` (period cash flows), `plan_builder.py` (`ScheduleResult` → `PlanResult`).

### Phase 7 — services
- `backend/app/services/__init__.py`, `orchestrator.py`, `scenario_service.py`, `job_service.py`, `plan_service.py`.

### Phase 8 — API
- `backend/app/api/__init__.py`, `deps.py`, `routes/health.py`, `routes/scenarios.py`, `routes/optimize.py`, `routes/jobs.py`, `routes/plans.py`.
- `backend/app/main.py` (FastAPI app, CORS, router registration, startup).
- `backend/requirements.txt` (fastapi, uvicorn, pydantic pin, ortools pin, sqlite/async deps, test deps).

### Phase 9–12 — tests, CI, infra (design only)
- `backend/tests/api/test_*.py`, `backend/tests/integration/test_e2e_optimize.py`, `backend/tests/integration/test_replan_flow.py`, `backend/tests/finance/test_*.py`, `backend/tests/verification/test_*.py`.
- `.github/workflows/backend-ci.yml`.
- `infra/aws/*`, `infra/iam/*`, `infra/nginx/*` — design documents only; no provisioning until approved.

**Files explicitly NOT to be created or edited by Shrikar:** anything under `backend/app/optimizer/`, `backend/app/geospatial/`, `backend/tests/{optimizer,geospatial}/`, `frontend/`, `data/`, `scripts/prepare_dharavi.py`, `contracts/mathematical_model.md`, `.github/workflows/geospatial-ci.yml`.

---

## 18. Contracts Requiring Team Approval

1. `PlanResult` schema (§17) — frontend rendering is blocked on it.
2. `VerificationReport` schema — frontend verification gate is blocked on it.
3. `POST /api/v1/optimize` DTO + override merge semantics (§15 #5).
4. Job API contract: statuses, `solver_status` passthrough, error envelope (§15 #8).
5. Preset enum reconciliation (§15 #1).
6. Geospatial publication contract: filenames served at `/data/...`, building layer choice, `blocks.geojson` publication, block-ID adoption in scenarios (§15 #2, #3, #4).
7. Scenario authoring ownership and pipeline (geospatial blocks → approved Scenario).
8. Queue mode + persistence technology (affects `health.queue_mode`, storage design).
9. Plan immutability/revision semantics (§16 #7).

---

## 19. Top Five Technical Risks

1. **Scenario content gap blocks the entire real-data path.** The optimizer hard-requires `scenario_approved` blocks with configurations; Harsh (correctly) never emits those. Until scenario authoring is owned and done, the product runs only on synthetic data.
2. **Silent schema drift between `app.optimizer.contracts` and `app.schemas`** producing worker-time 500s — the optimizer "prefers" Shrikar's package when present, so Shrikar's schemas become load-bearing for someone else's code. Contract tests must run on every optimizer-side change.
3. **Preset enum mismatch** breaks every optimization submission from the current frontend (`cost`/`time` are invalid presets today). Requires a cross-owner change before demo.
4. **Verification replay fidelity.** Independent replay must match the frozen event ordering (§5 of the mathematical contract) exactly, or good schedules are rejected and demo plans never render — while an empty `ScheduleResult` + loose `diagnostics` union make replay error-prone.
5. **Public solve budget vs UNKNOWN outcomes.** With a 10–15 s cap on NP-hard RCPSP instances (25 blocks × 3 configs × 32 periods), timeouts (`UNKNOWN`) are likely on real data; the frontend handles them gracefully but the demo requires a terminal plan — budget, workers, and queue design must be agreed before integration.

---

## 20. Next Steps

This audit is complete pending your review. **Awaiting approval before implementing any phase.** Recommended immediate ask of the team: resolve §18 items 1–3 first (schemas + optimize DTO + preset), since every other phase depends on them.

*Reconnaissance evidence: branch snapshots recorded in §2.2; all quoted interfaces verified directly from branch contents on 2026-11-29.*
