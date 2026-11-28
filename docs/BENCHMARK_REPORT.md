# PUNARNIRMAN — Optimizer Benchmark Report

**Author:** Aradhya (Optimization and Research Lead)  
**Preset:** `balanced` (`w_cost=40, w_dur=30, w_liv=30`)  
**Compute Settings:** `time_limit_seconds=10.0`, `num_search_workers=1`, `random_seed=42` (OR-Tools `9.15.6755`, Python `3.11.0`)  
**Raw Outputs:** [results.json](../benchmarks/results/results.json), [results.csv](../benchmarks/results/results.csv)

> **Verification Status Note:** All schedules reported here satisfy the optimizer's internal constraints and are currently marked `PENDING_INDEPENDENT_VERIFIER` pending integration with Shrikar's independent event-replay verifier (`backend/app/verification/`).

---

## 1. Exact Reference Validation (`validate_small_cases.py`)

CP-SAT (`num_search_workers=1`, `random_seed=42`) matched `solve_exhaustive` on **8 / 8** small test instances:

| Case | Exhaustive Status | Exhaustive Obj | CP-SAT Status | CP-SAT Obj | Match |
|---|---|---:|---|---:|---|
| `fixture_a_balanced` | `OPTIMAL` | 1,800,000.0 | `OPTIMAL` | 1,800,000.0 | Yes |
| `fixture_b_balanced` | `OPTIMAL` | 857,142.0 | `OPTIMAL` | 857,142.0 | Yes |
| `fixture_d_balanced` | `OPTIMAL` | 1,000,000.0 | `OPTIMAL` | 1,000,000.0 | Yes |
| `multiconfig_economic` | `OPTIMAL` | 2,500,000.0 | `OPTIMAL` | 2,500,000.0 | Yes |
| `multiconfig_accelerated` | `OPTIMAL` | 3,750,000.0 | `OPTIMAL` | 3,750,000.0 | Yes |
| `multiconfig_balanced` | `OPTIMAL` | 4,250,000.0 | `OPTIMAL` | 4,250,000.0 | Yes |
| `infeasible_zero_starter` | `INFEASIBLE` | — | `INFEASIBLE` | — | Yes |
| `infeasible_low_capital` | `INFEASIBLE` | — | `INFEASIBLE` | — | Yes |

---

## 2. Canonical Counterexamples & Synthetic Scalability Suite (`run_benchmarks.py`)

### 2.1 Counterexample Fixtures (A–D)

| Instance | Algorithm | Status | Runtime (ms) | Makespan (periods) | Cost (INR) | Final Cash (INR) | Objective | Notes / Failure Reason |
|---|---|---|---:|---:|---:|---:|---:|---|
| `TEST_CASCADE_001` (4 blocks) | `cp_sat` | `OPTIMAL` | 6.540 | 4 | 40,000,000 | 960,000,000 | 1,800,000.0 | Optimal bound = 1,800,000.0 |
| `TEST_CASCADE_001` (4 blocks) | `B1`–`B4` | `FEASIBLE` | 0.035–0.074 | 4 | 40,000,000 | 960,000,000 | 1,800,000.0 | Greedy matches optimum on cascade-only instance |
| `TEST_FINANCE_001` (2 blocks) | `cp_sat` | `OPTIMAL` | 2.643 | 3 | 100,000,000 | 20,000,000 | 857,142.0 | Selects `B@0 -> A@2` |
| `TEST_FINANCE_001` (2 blocks) | `B1_smallest_occupied_first` | `INFEASIBLE` | 0.033 | — | — | — | — | `HEURISTIC_DEADLOCK at period 1` (`cash=0`, remaining `['B']`) |
| `TEST_FINANCE_001` (2 blocks) | `B2_largest_net_capacity_first` | `INFEASIBLE` | 0.022 | — | — | — | — | `HEURISTIC_DEADLOCK at period 1` (`cash=0`, remaining `['B']`) |
| `TEST_FINANCE_001` (2 blocks) | `B3`, `B4` | `FEASIBLE` | 0.020–0.022 | 3 | 100,000,000 | 20,000,000 | 857,142.0 | Lowest cost/earliest duration aligns with `B` first |
| `TEST_CREW_001` (5 blocks) | `cp_sat` | `OPTIMAL` | 6.636 | 6 | 50,000,000 | 450,000,000 | 1,285,713.0 | Packs `{A,B,C}` and `{D,E}` across 2 crews |
| `TEST_CREW_001` (5 blocks) | `B1`–`B4` | `FEASIBLE` | 0.038–0.055 | 7 | 50,000,000 | 450,000,000 | 1,714,284.0 | Greedy ordering leaves 1-period tail |
| `TEST_COMPAT_001` (2 blocks) | `cp_sat` / `B1`–`B4` | `OPTIMAL` / `FEASIBLE` | 0.017–1.112 | 2 | 40,000,000 | 60,000,000 | 1,000,000.0 | Schedules `B@0` before `A@1` |

### 2.2 Seeded 10-Block & 25-Block Heterogeneous Synthetic Instances

> These datasets ([benchmark_10.json](../data/synthetic/benchmark_10.json), [benchmark_25.json](../data/synthetic/benchmark_25.json)) are seeded synthetic stress tests and are **not** statistically representative of Dharavi demographics or construction prices.

| Instance | Algorithm | Status | Runtime (ms) | Makespan | Total Cost (INR) | Min Cash (INR) | Livelihood Penalty | Objective | Best Bound | Failure / Notes |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `SYNTH_BENCH_10_S42` | `cp_sat` | `FEASIBLE` | 10,042.3 | 18 | 507,000,000 | 0 | 31 | 4,713,644.0 | 3,906,747.0 | Gap 17.12% at 10s limit |
| `SYNTH_BENCH_10_S42` | `B1_smallest_occupied_first` | `INFEASIBLE` | 0.263 | — | — | — | — | — | — | `HORIZON_EXHAUSTED` (remaining `['B009']`) |
| `SYNTH_BENCH_10_S42` | `B2_largest_net_capacity_first` | `INFEASIBLE` | 0.366 | — | — | — | — | — | — | `HORIZON_EXHAUSTED` (remaining `['B002','B004','B009']`) |
| `SYNTH_BENCH_10_S42` | `B3_lowest_cost_first` | `INFEASIBLE` | 0.253 | — | — | — | — | — | — | `HORIZON_EXHAUSTED` (remaining `['B002','B008']`) |
| `SYNTH_BENCH_10_S42` | `B4_earliest_completion_first` | `INFEASIBLE` | 0.214 | — | — | — | — | — | — | `HEURISTIC_DEADLOCK at period 17` (`['B007']`) |
| `SYNTH_BENCH_25_S101` | `cp_sat` | `FEASIBLE` | 10,302.7 | 24 | 1,370,000,000 | 10,040,000 | 45 | 3,943,562.0 | 1,579,061.0 | Best balanced objective & lowest livelihood penalty |
| `SYNTH_BENCH_25_S101` | `B1_smallest_occupied_first` | `FEASIBLE` | 2.518 | 24 | 1,470,000,000 | 40,000 | 96 | 6,680,541.0 | — | +69.4% worse balanced objective than CP-SAT |
| `SYNTH_BENCH_25_S101` | `B2_largest_net_capacity_first` | `FEASIBLE` | 2.496 | 22 | 1,463,000,000 | 40,000 | 89 | 6,150,009.0 | — | +55.9% worse balanced objective than CP-SAT |
| `SYNTH_BENCH_25_S101` | `B3_lowest_cost_first` | `FEASIBLE` | 1.301 | 21 | 1,294,000,000 | 1,040,000 | 125 | 4,929,229.0 | — | +25.0% worse balanced objective; high livelihood penalty (125 vs 45) |
| `SYNTH_BENCH_25_S101` | `B4_earliest_completion_first` | `FEASIBLE` | 1.639 | 26 | 1,610,000,000 | 1,040,000 | 71 | 7,971,538.0 | — | +102.1% worse balanced objective than CP-SAT |

---

## 3. Reproducibility

```powershell
.\.venv\Scripts\python.exe -m pytest backend\tests\optimizer -v
.\.venv\Scripts\python.exe benchmarks\generate_instances.py
.\.venv\Scripts\python.exe benchmarks\validate_small_cases.py
.\.venv\Scripts\python.exe benchmarks\run_benchmarks.py
```
