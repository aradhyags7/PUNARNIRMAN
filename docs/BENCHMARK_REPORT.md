# PUNARNIRMAN — Optimizer Benchmark Report

- **Author** — Aradhya (Optimization and Research Lead)
- **Preset** — `balanced` (`w_cost=40, w_dur=30, w_liv=30`)
- **Compute settings** — 10 s search limit, one search worker, seed 42, OR-Tools `9.15.6755`, Python `3.11.0`, Pydantic `2.14.4`
- **Raw outputs** — [results.json](../benchmarks/results/results.json), [results.csv](../benchmarks/results/results.csv)

> Candidate schedules are marked `PENDING_INDEPENDENT_VERIFIER`. Cost and cash figures are optimizer summaries. Verified economic comparisons require the backend verifier. The full harness recorded 30 runs on six scenarios.

---

## 1. Exact Reference Validation (`validate_small_cases.py`)

CP-SAT (`num_search_workers=1`, `random_seed=42`) matched `solve_exhaustive` on **9 / 9** small test cases.

| Case | Exhaustive Status | Exhaustive Obj | CP-SAT Status | CP-SAT Obj | Match |
|---|---|---:|---|---:|---|
| `fixture_a_balanced` | `OPTIMAL` | 1,800,000.0 | `OPTIMAL` | 1,800,000.0 | Yes |
| `fixture_b_balanced` | `OPTIMAL` | 857,142.0 | `OPTIMAL` | 857,142.0 | Yes |
| `fixture_c_balanced` | `OPTIMAL` | 1,285,713.0 | `OPTIMAL` | 1,285,713.0 | Yes |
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
| `TEST_CASCADE_001` (4 blocks) | `cp_sat` | `OPTIMAL` | 10.120 | 4 | 40,000,000 | 960,000,000 | 1,800,000.0 | Optimal bound = 1,800,000.0 |
| `TEST_CASCADE_001` (4 blocks) | `B1`–`B4` | `FEASIBLE` | 0.035–0.068 | 4 | 40,000,000 | 960,000,000 | 1,800,000.0 | All finish in four periods |
| `TEST_FINANCE_001` (2 blocks) | `cp_sat` | `OPTIMAL` | 3.775 | 3 | 100,000,000 | 20,000,000 | 857,142.0 | Selects `B@0 -> A@2` |
| `TEST_FINANCE_001` (2 blocks) | `B1_smallest_occupied_first` | `HEURISTIC_DEADLOCK` | 0.082 | — | — | — | — | Period 1, cash exhausted, B remaining |
| `TEST_FINANCE_001` (2 blocks) | `B2_largest_net_capacity_first` | `HEURISTIC_DEADLOCK` | 0.065 | — | — | — | — | Period 1, cash exhausted, B remaining |
| `TEST_FINANCE_001` (2 blocks) | `B3`, `B4` | `FEASIBLE` | 0.031–0.041 | 3 | 100,000,000 | 20,000,000 | 857,142.0 | Both start with B |
| `TEST_CREW_001` (5 blocks) | `cp_sat` | `OPTIMAL` | 6.905 | 6 | 50,000,000 | 450,000,000 | 1,285,713.0 | Uses two crews |
| `TEST_CREW_001` (5 blocks) | `B1`–`B4` | `FEASIBLE` | 0.039–0.084 | 7 | 50,000,000 | 450,000,000 | 1,714,284.0 | All finish in seven periods |
| `TEST_COMPAT_001` (2 blocks) | `cp_sat` / `B1`–`B4` | `OPTIMAL` / `FEASIBLE` | 0.017–2.170 | 2 | 40,000,000 | 60,000,000 | 1,000,000.0 | All schedule `B@0` before `A@1` |

### 2.2 Seeded 10-Block & 25-Block Heterogeneous Synthetic Instances

> These datasets ([benchmark_10.json](../data/synthetic/benchmark_10.json), [benchmark_25.json](../data/synthetic/benchmark_25.json)) are seeded synthetic stress tests and are **not** statistically representative of Dharavi demographics or construction prices.

| Instance | Algorithm | Status | Runtime (ms) | Makespan | Total Cost (INR) | Min Cash (INR) | Livelihood Penalty | Objective | Best Bound | Failure / Notes |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `SYNTH_BENCH_10_S42` | `cp_sat` | `FEASIBLE` | 10,034.457 | 18 | 501,000,000 | 2,000,000 | 31 | 4,506,747.0 | 1,771,522.0 | Reached the 10 s search limit |
| `SYNTH_BENCH_10_S42` | `B1_smallest_occupied_first` | `HORIZON_EXHAUSTED` | 0.477 | — | — | — | — | — | — | B009 remaining |
| `SYNTH_BENCH_10_S42` | `B2_largest_net_capacity_first` | `HORIZON_EXHAUSTED` | 0.532 | — | — | — | — | — | — | B002, B004, and B009 remaining |
| `SYNTH_BENCH_10_S42` | `B3_lowest_cost_first` | `HORIZON_EXHAUSTED` | 0.436 | — | — | — | — | — | — | B002 and B008 remaining |
| `SYNTH_BENCH_10_S42` | `B4_earliest_completion_first` | `HEURISTIC_DEADLOCK` | 0.452 | — | — | — | — | — | — | Period 17, B007 remaining |
| `SYNTH_BENCH_25_S101` | `cp_sat` | `FEASIBLE` | 10,320.751 | 28 | 1,379,000,000 | 4,040,000 | 46 | 4,566,332.0 | 1,423,562.0 | Reached the 10 s search limit |
| `SYNTH_BENCH_25_S101` | `B1_smallest_occupied_first` | `FEASIBLE` | 1.706 | 24 | 1,470,000,000 | 40,000 | 96 | 6,680,541.0 | — | — |
| `SYNTH_BENCH_25_S101` | `B2_largest_net_capacity_first` | `FEASIBLE` | 1.238 | 22 | 1,463,000,000 | 40,000 | 89 | 6,150,009.0 | — | — |
| `SYNTH_BENCH_25_S101` | `B3_lowest_cost_first` | `FEASIBLE` | 0.957 | 21 | 1,294,000,000 | 1,040,000 | 125 | 4,929,229.0 | — | — |
| `SYNTH_BENCH_25_S101` | `B4_earliest_completion_first` | `FEASIBLE` | 1.676 | 26 | 1,610,000,000 | 1,040,000 | 71 | 7,971,538.0 | — | — |

---

## 3. Reproducibility

Run from the repository root in the Python 3.11 virtual environment. The test run used pytest `9.2.0`. Wall-clock-limited CP-SAT runs can return different incumbents and bounds across machines or runs.

```powershell
.\.venv\Scripts\python.exe -m pytest backend\tests\optimizer -v
.\.venv\Scripts\python.exe benchmarks\generate_instances.py
.\.venv\Scripts\python.exe benchmarks\validate_small_cases.py
.\.venv\Scripts\python.exe benchmarks\run_benchmarks.py
```
