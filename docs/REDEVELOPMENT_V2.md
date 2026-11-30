# PUNARNIRMAN 2.0 release candidate

## Local startup

From the repository root in PowerShell, install Python 3.11 and Node.js if needed, then run the following commands. An existing `.venv` can be reused.

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements-dev.txt
npm.cmd ci --prefix frontend
.\.venv\Scripts\python.exe scripts/dev.py --check
.\.venv\Scripts\python.exe scripts/dev.py
```

Open `http://127.0.0.1:5173`. The launcher starts the local SQLite-backed API, worker, and Vite. The finite check uses temporary state, exercises both generations through the frontend proxy, and stops the services. Normal startup persists data under `.punarnirman`. If Vite is already running with the default proxy, use `.\.venv\Scripts\python.exe scripts/dev.py --backend-only` to bring up the API and worker, then click **Check connection** in the frontend. The launchers and bundled examples require zero API keys or AWS credentials. Imports outside the bundled geographic coverage depend on public data providers. AWS provisioning and deployment are outside this release.

If a process already holds the default ports, start a complete stack with `.\.venv\Scripts\python.exe scripts/dev.py --api-port 8010 --web-port 5174` and open `http://127.0.0.1:5174`.

- **Run Dharavi demo** submits live jobs with the illustrative fixture.
- **Open cached demo** plays the read-only verified artifact directly from the frontend bundle while the planning API is offline. It reports the archived solver result.
- To start with another area, draw a polygon on the map or enter coordinates or GeoJSON. Where published footprints are bundled, the validated boundary immediately opens an existing 3D preview. Confirm the boundary and click **Create and build study model** to retrieve context, map the existing buildings in 3D, and generate blocks. For areas outside the bundled coverage, the existing 3D view follows successful geographic analysis.
- Use **Transit sites → Draw transit site**. Draw outside the selected boundary and within the mapped context, then use **Check and save site**. Mapped checks cover footprint overlap, redevelopment boundaries, exclusion zones, and road distance. Draft edits are stored on the current browser. Approve availability, occupancy, access and utilities separately for the scenario.
- Review aggregate household demand, enter the rate source in **Assumptions**, and use **Validate and configure**. The proposed concept opens in 3D before the schedule is solved. Generating a verified plan opens the final state. **Play** starts the verified timeline, and **Side by side** compares existing and proposed buildings. Reopen the project to resume its most recent verified plan at the current revision.
- `?legacy=1` opens the earlier Dharavi interface and its original planning contracts.

## Architecture and Git

The previous model used fixed scenario contracts and could move residents from existing to completed permanent inventory. That lifecycle could neither represent a separately built transit facility nor conserve temporary occupancy between relocation and return. The older twin also used a compiled Dharavi workspace. Version 2 introduces user-owned geographic inputs and a different resident lifecycle.

| Path | Responsibility |
| --- | --- |
| `backend/app/redevelopment/contracts.py` | Versioned demand, sites, configurations, schedules, shocks, and replay contracts |
| `backend/app/redevelopment/geography.py` | Boundary validation, local metric projection, source clipping and attribution, exclusions, partitions, and imagery |
| `backend/app/redevelopment/configuration.py` | Reviewed site screening and geometry-constrained option generation |
| `backend/app/redevelopment/solver.py` | Joint integer program and equivalent sequential baseline |
| `backend/app/redevelopment/verification.py` | Independent event-by-event household, capacity, resource, and cash replay |
| `backend/app/redevelopment/{projects,routes}.py` | Immutable project revisions and plans, queued jobs, read-only cached demo, and `/api/v2` entry points |
| `frontend/src/redevelopment/` | Default project workbench, map editor, assumptions, verified plans, and MapLibre simulation |
| `backend/tests/redevelopment/` and `scripts/smoke_redevelopment.py` | Exact reference, invariant tests, dynamic boundary integration, and live smoke check |
| `benchmarks/run_redevelopment_v2.py` | Reproducible synthetic and geographic comparisons and snapshot generation |

The API runtime, worker, SQLite transaction layer, geo projection and envelope code, published data, and scene profiler were reused. The worker handles the bounded v2 queue with revision checks, recovery leases, idempotency keys, and separate plan artifacts. Project assumptions are versioned independently of solver results. Opening a historical plan reopens its original revision. Earlier application modules remain available for saved work. The project workbench replaces the legacy view as the default route.

Release branch `redevelopment-v2` starts from `b87a47f`, tagged `checkpoint/pre-redevelopment-v2`. From the release checkout, `git rev-parse HEAD` gives the release commit.

## Geography and site screening

The service validates WGS84 rings and projects into the local UTM zone. It accepts 0.12 to 100 ha, up to 500 boundary vertices, and a target of 2 to 12 blocks. It uses a 300 m geographic context, bounded network responses, and a vector feature limit. It clips cached Kumbhar Wada data when covered. Elsewhere it tries Overpass, then uses OpenFreeMap's OpenStreetMap vector tiles if Overpass fails. The fallback reads buildings, transport, water, and tagged facilities, clips them to the selected area and context, and caches the completed extract with the source release. It can display cached satellite imagery alongside the recovered geography. Ordinary live imports also try to select a recent Sentinel-2 scene through Earth Search. The app records absent or incomplete coverage explicitly. [OpenFreeMap guide](https://openfreemap.org/quick_start/) · [OpenMapTiles schema](https://openmaptiles.org/docs/schema/)

Mapped railway and water exclusions reduce the developable polygon. Road splits take priority, followed by area-balanced bisection where appropriate. The service checks validity, disjointness, and coverage in square metres. Each footprint has one block owner based on its greatest intersection area. Road geometry and area targets can limit the achievable block count. Household counts, evidence source, and block eligibility are reviewed as aggregates by the planner.

Each candidate site needs a mapped polygon outside the study boundary, planner confirmations for land availability, existing occupancy, and access/utilities, and available mapped context. It is screened against known buildings and mapped exclusion buffers. A separate envelope check applies assumed floor area ratio, coverage, setbacks, spacing, road buffers, and floor limits. The reusable baseline covers the largest observed demand for each dedicated category. Category maxima can belong to different blocks. The solver can choose one of up to four planner-supplied sites and can consider a larger compatible option when configured. Permanent options use the same geometry checks and provide compatible units for all households assigned to a block. The standard and accelerated options have different cost, crew, and time assumptions.

Sources and terms are documented in the [data provenance record](DATA_PROVENANCE.md). The bundled study includes Google Open Buildings V3 under CC BY 4.0, OpenStreetMap under ODbL, and modified Copernicus Sentinel-2 data acquired on November 12, 2026. OSM supplies public reference tiles and locality search. [OSM attribution](https://www.openstreetmap.org/copyright) · [Copernicus Sentinel licence](https://cds.climate.copernicus.eu/licences/ec-sentinel) · [Earth Search catalogue](https://element84.com/earth-search/)

## Optimization, finances, and verification

The CP-SAT model uses exactly-one choices for the transit site/configuration/start and for each block's permanent configuration/start. Construction and readiness determine when safe modeled occupancy can start. Block groups move into transit before construction and return after permanent construction and readiness. Occupancy covers the half-open interval from transit intake to permanent return. Returning a group frees capacity before the next group is admitted in that period. Compatible capacity and crew use are constrained in every period. Completion is the latest permanent return. The model covers at most 32 periods and has a bounded solve time. [OR-Tools CP-SAT](https://developers.google.com/optimization/cp/cp_solver)

Balanced optimization adds quantized expenditure, completion time scaled to opening capital across the horizon, and household-months scaled to one quarter of opening capital at the maximum modeled duration. Lowest cost uses exact expenditure, then completion. Fastest minimizes completion period. Resident first prioritizes household-months, then household-weighted straight-line distance in 100 m bins, then completion. The comparison pins a smallest-first ordering and requires every group to return before the next one leaves. The baseline searches the same eligible configurations, site options, and financial constraints at that order. Solver status and objective bound remain attached to the plan.

The ledger records integer INR for land, construction, clearance, infrastructure, overhead, moves, facility operation and disposition. Construction costs are paid over active periods. Cash starts with declared capital and must stay nonnegative in every period. Explicit sale income is credited only after its modeled realization lag. Generated options assume zero market-sale revenue. The demonstration uses illustrative unit areas, rates and project costs. A modeled cost shock reprices commitments beginning at or after the effective period while freezing earlier starts, allocations, and committed payments. It stores the verified revision alongside its parent.

The independent verifier does not call the optimizer. It checks scenario and option IDs, declared concept geometry eligibility, dates, every compatible move and return, household totals by category, resource use, per-period expenditures and cash, and final permanent return. The timeline and 3D draw decisions come from the accepted schedule and this replay. Existing buildings remain until their owner block clears. Proposed massing follows the chosen configuration. Rectangular buildings gain illustrative façade bays, base levels, and roof trim, all within the approved footprint and height. Connectors represent aggregate origin-to-destination movements. The baseline is verified independently for comparison.

## Validation and benchmarks

The synthetic suite covers capacity reuse, insufficient and incompatible transit, parallel work, delayed readiness, capital deadlock, premature and duplicate returns, cost shock, and geometry rejection. A separately enumerated reference covers idle periods, concurrent starts, and multiple options. On a fixed-duration parallel reference, joint optimization finished at period 6, two periods earlier than the smallest-first baseline. The live smoke check verifies both APIs, checks the cached scenario hash, and runs a new project through geography, configuration, optimization, independent replay, and a period-four cost shock. The revised calculation kept the first four period records and raised expenditure from ₹51.81 cr to ₹57.30 cr.

| Scenario | Joint / sequential finish | Joint / sequential expenditure | Joint / sequential household-months |
| --- | ---: | ---: | ---: |
| Three blocks, capacity reuse | 5 / 5 | ₹7.915 cr / ₹7.915 cr | 1,440 / 1,440 |
| Three blocks, capacity 79 | Infeasible / infeasible | — | — |
| Three blocks, parallel options | 5 / 5 | ₹6.915 cr / ₹7.215 cr | 1,260 / 1,020 |
| Seven blocks | 7 / 9 | ₹13.035 cr / ₹13.645 cr | 2,382 / 1,986 |
| Twelve blocks | 9 / 14 | ₹21.405 cr / ₹22.030 cr | 3,828 / 3,330 |
| Dharavi demonstration | 13 / 13 | ₹51.813 cr / ₹51.813 cr | 4,920 / 4,920 |
| Separately selected Kumbhar Wada polygon | 13 / 13 | ₹51.897 cr / ₹51.897 cr | 4,920 / 4,920 |

The faster seven- and twelve-block plans increased time spent in transit across all households. The Dharavi result tied on the objectives shown. In the live Dharavi example the 4.31 ha area had 365 mapped footprints and three redevelopment blocks. One transit facility reused 87 standard, 7 accessible and 6 livelihood units. All 240 households were permanently housed at month 78. The minimum cash balance was ₹16.19 cr, transit construction cost ₹3.96 cr, and crew utilization was 41.03%. The independently selected 4.41 ha boundary produced 369 mapped footprints and three blocks. The [raw results](../benchmarks/results/redevelopment_v2.json) include both geographic boundaries' metrics, all solver bounds, runtimes, independent replay times, peak occupancy and cash metrics. [Verified demonstration archive](../data/demo/punarnirman_v2_verified_snapshot.json)

Validation commands included `python -m pytest backend/tests -q` (560 passed), `npm run build` and `npm test` in `frontend` (75 passed), and `python scripts/dev.py --check`. The Vite production build warns that the primary bundle exceeds its 500 kB warning threshold. A browser run on a separately selected 4.41 ha parcel produced three blocks and 369 mapped footprints, saved a hand-drawn 1,160 m² transit site, and reopened an independently verified plan with 148 households returned by month 66 using illustrative demand and rates.

## Browser evidence and measured performance

The original release profile preceded the façade upgrade. Using the Windows 26H2 machine (build 26300.9974), Intel Core 5 210H, RTX 3050 6 GB Laptop GPU using ANGLE/D3D11, and Chromium 158 in Codex, the browser replay ran the bundled Dharavi geography through period 28 at 4× in the local Vite server. Frame times sample active camera and construction animation. The first idle includes loading resources. The 1920 run reused an open map, and its idle metric comes from that page's original load. Heap values sample browser JavaScript heap. These short runs do not measure total process memory, GPU memory, or long-session stability.

| CSS viewport | First idle | Camera mean FPS / p95 frame | Construction mean FPS / p95 frame | p95 period-to-render | Peak JS heap |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1366 × 768 | 1.24 s | 124.5 / 11.1 ms | 141.8 / 9.4 ms | 29.3 ms | 75.6 MiB |
| 1920 × 1080 | 6.28 s | 109.3 / 15.0 ms | 121.0 / 15.2 ms | 35.0 ms | 63.6 MiB |

The screenshots document the [drawn 3.71 ha polygon](evidence/redevelopment-v2/punarnirman-v2-boundary-1366.jpg), [transit intake with 100 households](evidence/redevelopment-v2/punarnirman-v2-relocation-1366.jpg), and [final permanent return](evidence/redevelopment-v2/punarnirman-v2-final-1920.jpg). [Raw browser measurements](evidence/redevelopment-v2/punarnirman-v2-performance.json)

![Side-by-side existing and final proposed housing in the archived Dharavi plan](evidence/redevelopment-v2/punarnirman-v2-before-after-1920.jpg)

## Remaining limitations

- The separately selected and browser-drawn Kumbhar Wada polygons use bundled footprints. A saved 6.4 ha Mahim project outside that bundle recovered through the fallback. Splitting disconnected polygons from the vector tiles produced three blocks with 41 footprints inside the boundary. The project had no cached satellite imagery. Broad coverage depends on the live providers and local map completeness. Check apparent site vacancy and mapped constraints with survey data.
- Blocks are seeded by roads and subdivided by geometry. The twelve-block limit, the one-facility model, and the whole-block move assumption bound the current planning scope. Automated candidate search, optimization across different partitions, transport routing, and splitting cohorts across sites are future features. Reanalysis can change the target block count with a new input revision. Repeated cost shocks on a child plan are outside the current cost model.
- Sentinel-2 is context imagery with 10 m visible-band resolution. Higher-resolution imagery, detailed irregular building design, structural checks, and route-level accessibility and livelihood models are future work. Some existing building heights are illustrative where tags are absent.
- Use aggregate cohort counts and avoid individual names, contacts, or documents. Live providers receive locality queries or a bounding extent as needed. A geometric site screen and a mathematically feasible plan leave legal rights, utility capacity, structural safety, resident consent, survey completeness, government approvals, and implementation decisions with the planner and responsible authorities.
