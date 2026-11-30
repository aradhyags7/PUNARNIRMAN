# PUNARNIRMAN — Optimizer Benchmark Report

- **Author** — Aradhya (Optimization and Research Lead)
- **Preset** — `balanced` (`w_cost=40, w_dur=30, w_liv=30`)
- **Compute settings** — 10 s search limit, one search worker, seed 42, OR-Tools `9.15.6755`, Python `3.11.0`, Pydantic `2.14.4`
- **Raw outputs** — [results.json](../benchmarks/results/results.json), [results.csv](../benchmarks/results/results.csv)

> The harness recorded 30 runs on six scenarios. All 24 candidates passed independent event replay. The six heuristic failures produced no schedule to verify.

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

## 2. Benchmark results

CP-SAT found an optimal schedule on all four small fixtures. The financial fixture ended with INR 20,000,000 after scheduling B before A. B1 and B2 deadlocked with no cash left. The solver found feasible schedules on the 10- and 25-block synthetic fixtures within the configured search budget. The synthetic fixtures stress-test the scheduling model and do not represent actual Dharavi costs or demographics.

### Canonical fixtures

| Instance | Algorithm | Status | Replay | Runtime (ms) | Makespan | Cost (INR) | Min cash (INR) | Objective | Best bound |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `TEST_CASCADE_001` | `cp_sat` | OPTIMAL | PASSED | 8.729 | 4 | 40,000,000 | 960,000,000 | 1,800,000 | 1,800,000 |
| `TEST_CASCADE_001` | `B1_smallest_occupied_first` | FEASIBLE | PASSED | 0.077 | 4 | 40,000,000 | 960,000,000 | 1,800,000 | — |
| `TEST_CASCADE_001` | `B2_largest_net_capacity_first` | FEASIBLE | PASSED | 0.059 | 4 | 40,000,000 | 960,000,000 | 1,800,000 | — |
| `TEST_CASCADE_001` | `B3_lowest_cost_first` | FEASIBLE | PASSED | 0.069 | 4 | 40,000,000 | 960,000,000 | 1,800,000 | — |
| `TEST_CASCADE_001` | `B4_earliest_completion_first` | FEASIBLE | PASSED | 0.064 | 4 | 40,000,000 | 960,000,000 | 1,800,000 | — |
| `TEST_FINANCE_001` | `cp_sat` | OPTIMAL | PASSED | 3.218 | 3 | 100,000,000 | 20,000,000 | 857,142 | 857,142 |
| `TEST_FINANCE_001` | `B1_smallest_occupied_first` | HEURISTIC_DEADLOCK | NOT_APPLICABLE | 0.055 | — | — | — | — | — |
| `TEST_FINANCE_001` | `B2_largest_net_capacity_first` | HEURISTIC_DEADLOCK | NOT_APPLICABLE | 0.048 | — | — | — | — | — |
| `TEST_FINANCE_001` | `B3_lowest_cost_first` | FEASIBLE | PASSED | 0.026 | 3 | 100,000,000 | 20,000,000 | 857,142 | — |
| `TEST_FINANCE_001` | `B4_earliest_completion_first` | FEASIBLE | PASSED | 0.030 | 3 | 100,000,000 | 20,000,000 | 857,142 | — |
| `TEST_CREW_001` | `cp_sat` | OPTIMAL | PASSED | 6.135 | 6 | 50,000,000 | 450,000,000 | 1,285,713 | 1,285,713 |
| `TEST_CREW_001` | `B1_smallest_occupied_first` | FEASIBLE | PASSED | 0.066 | 7 | 50,000,000 | 450,000,000 | 1,714,284 | — |
| `TEST_CREW_001` | `B2_largest_net_capacity_first` | FEASIBLE | PASSED | 0.060 | 7 | 50,000,000 | 450,000,000 | 1,714,284 | — |
| `TEST_CREW_001` | `B3_lowest_cost_first` | FEASIBLE | PASSED | 0.053 | 7 | 50,000,000 | 450,000,000 | 1,714,284 | — |
| `TEST_CREW_001` | `B4_earliest_completion_first` | FEASIBLE | PASSED | 0.049 | 7 | 50,000,000 | 450,000,000 | 1,714,284 | — |
| `TEST_COMPAT_001` | `cp_sat` | OPTIMAL | PASSED | 2.144 | 2 | 40,000,000 | 60,000,000 | 1,000,000 | 1,000,000 |
| `TEST_COMPAT_001` | `B1_smallest_occupied_first` | FEASIBLE | PASSED | 0.033 | 2 | 40,000,000 | 60,000,000 | 1,000,000 | — |
| `TEST_COMPAT_001` | `B2_largest_net_capacity_first` | FEASIBLE | PASSED | 0.026 | 2 | 40,000,000 | 60,000,000 | 1,000,000 | — |
| `TEST_COMPAT_001` | `B3_lowest_cost_first` | FEASIBLE | PASSED | 0.024 | 2 | 40,000,000 | 60,000,000 | 1,000,000 | — |
| `TEST_COMPAT_001` | `B4_earliest_completion_first` | FEASIBLE | PASSED | 0.031 | 2 | 40,000,000 | 60,000,000 | 1,000,000 | — |

### Seeded synthetic instances

| Instance | Algorithm | Status | Replay | Runtime (ms) | Makespan | Cost (INR) | Min cash (INR) | Objective | Best bound |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `SYNTH_BENCH_10_S42` | `cp_sat` | FEASIBLE | PASSED | 10,031.095 | 18 | 501,000,000 | 2,000,000 | 4,506,747 | 1,800,408 |
| `SYNTH_BENCH_10_S42` | `B1_smallest_occupied_first` | HORIZON_EXHAUSTED | NOT_APPLICABLE | 0.446 | — | — | — | — | — |
| `SYNTH_BENCH_10_S42` | `B2_largest_net_capacity_first` | HORIZON_EXHAUSTED | NOT_APPLICABLE | 0.292 | — | — | — | — | — |
| `SYNTH_BENCH_10_S42` | `B3_lowest_cost_first` | HORIZON_EXHAUSTED | NOT_APPLICABLE | 0.181 | — | — | — | — | — |
| `SYNTH_BENCH_10_S42` | `B4_earliest_completion_first` | HEURISTIC_DEADLOCK | NOT_APPLICABLE | 0.191 | — | — | — | — | — |
| `SYNTH_BENCH_25_S101` | `cp_sat` | FEASIBLE | PASSED | 10,149.159 | 23 | 1,370,000,000 | 2,040,000 | 3,823,562 | 1,543,562 |
| `SYNTH_BENCH_25_S101` | `B1_smallest_occupied_first` | FEASIBLE | PASSED | 0.900 | 24 | 1,470,000,000 | 40,000 | 6,680,541 | — |
| `SYNTH_BENCH_25_S101` | `B2_largest_net_capacity_first` | FEASIBLE | PASSED | 1.035 | 22 | 1,463,000,000 | 40,000 | 6,150,009 | — |
| `SYNTH_BENCH_25_S101` | `B3_lowest_cost_first` | FEASIBLE | PASSED | 0.638 | 21 | 1,294,000,000 | 1,040,000 | 4,929,229 | — |
| `SYNTH_BENCH_25_S101` | `B4_earliest_completion_first` | FEASIBLE | PASSED | 0.722 | 26 | 1,610,000,000 | 1,040,000 | 7,971,538 | — |

Final cash, livelihood penalties, scenario hashes, and failure reasons are in the raw results.

---

## 3. Dharavi Pilot Scenario Benchmarks (`balanced` preset, 10 s limit, 1 worker, seed 42)

Evaluated using the identical optimizer, baseline heuristics (`B1`–`B4`), and independent verifier (`verify_schedule`):

| Scenario | Algorithm | Status | Replay | Makespan | Cost (INR) | Min Cash (INR) | Objective | Notes |
|---|---|---|---|---:|---:|---:|---:|---|
| `DHARAVI_SPATIAL_DEMO` | `cp_sat` | `OPTIMAL` | `PASSED` | 9 | 400,000,000 | 22,000,000 | 1,600,000 | Solved in 352.63 ms |
| `DHARAVI_SPATIAL_DEMO` | `B1_smallest_occupied_first` | `FEASIBLE` | `PASSED` | 8 | 472,000,000 | 58,000,000 | 8,400,000 | Uses costly accelerated builds (+₹7.2 cr) |
| `DHARAVI_SPATIAL_DEMO` | `B2_largest_net_capacity_first` | `FEASIBLE` | `PASSED` | 9 | 400,000,000 | 28,000,000 | 1,600,000 | Matches CP-SAT balanced objective |
| `DHARAVI_SPATIAL_DEMO` | `B3_lowest_cost_first` | `FEASIBLE` | `PASSED` | 9 | 400,000,000 | 44,000,000 | 1,600,000 | Matches CP-SAT balanced objective |
| `DHARAVI_SPATIAL_DEMO` | `B4_earliest_completion_first` | `FEASIBLE` | `PASSED` | 8 | 472,000,000 | 59,000,000 | 8,400,000 | Uses costly accelerated builds (+₹7.2 cr) |
| `DHARAVI_PARAMETRIC_CPWD_V2` | `cp_sat` | `OPTIMAL` | `PASSED` | 10 | 1,190,800,000 | 8,300,000 | 1,800,000 | Solved in 584.19 ms; beats all baselines |
| `DHARAVI_PARAMETRIC_CPWD_V2` | `B1_smallest_occupied_first` | `FEASIBLE` | `PASSED` | 11 | 1,376,800,000 | 3,000,000 | 8,091,915 | +₹18.6 cr cost, slower, lower cash headroom |
| `DHARAVI_PARAMETRIC_CPWD_V2` | `B2_largest_net_capacity_first` | `FEASIBLE` | `PASSED` | 11 | 1,190,800,000 | 14,900,000 | 2,000,000 | 1 period slower than CP-SAT |
| `DHARAVI_PARAMETRIC_CPWD_V2` | `B3_lowest_cost_first` | `FEASIBLE` | `PASSED` | 11 | 1,190,800,000 | 10,800,000 | 2,000,000 | 1 period slower than CP-SAT |
| `DHARAVI_PARAMETRIC_CPWD_V2` | `B4_earliest_completion_first` | `FEASIBLE` | `PASSED` | 11 | 1,376,800,000 | 3,000,000 | 8,091,915 | +₹18.6 cr cost, slower, lower cash headroom |

> **Honest Interpretation:** On `DHARAVI_SPATIAL_DEMO`, `B2` and `B3` tie CP-SAT on the balanced objective. CP-SAT demonstrates clear superiority where resource coupling or cash-flow/duration trade-offs are tighter (`TEST_FINANCE_001` where `B1`/`B2` deadlock, `TEST_CREW_001`, `SYNTH_BENCH_10_S42` where all 4 baselines fail, `SYNTH_BENCH_25_S101`, and `DHARAVI_PARAMETRIC_CPWD_V2`).

---

## 4. Reproducibility

Run from the repository root in the Python 3.11 virtual environment. The test run used pytest `9.2.0`. Wall-clock-limited CP-SAT runs can return different incumbents and bounds across machines or runs.

```powershell
.\.venv\Scripts\python.exe -m pytest backend\tests\optimizer -v
.\.venv\Scripts\python.exe benchmarks\generate_instances.py
.\.venv\Scripts\python.exe benchmarks\validate_small_cases.py
.\.venv\Scripts\python.exe benchmarks\run_benchmarks.py
```
