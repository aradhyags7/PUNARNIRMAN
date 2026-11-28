# PUNARNIRMAN — Mathematical Formulation, Complexity, and Verification Design

For the canonical algebraic contract, see [mathematical_model.md](../contracts/mathematical_model.md).

---

## 1. Why Coupled Spatial-Temporal-Financial Scheduling Is Non-Trivial

Occupied urban redevelopment couples four constrained resources across discrete planning periods:

1. **Compatible Permanent Housing Cascade:** Clearing block $i$ immediately requires $H_{i,q}$ compatible vacant units of category $q \in \{\text{standard}, \text{accessible}, \text{livelihood}\}$. Completed rehabilitation capacity $C_{i,k,q}$ only becomes available at period $t + d_{i,k}$. Because relocated households stay in permanent replacement units, demand is cumulative ($D_{q,t} \le S_q + \text{Cap}_{q,t}$).
2. **Category Compatibility:** Units of `standard` housing cannot substitute for `accessible` or `livelihood` demand. Aggregate household totals would falsely certify infeasible schedules when category-specific supply lags behind demand.
3. **Construction Crew Limits:** Multiple concurrent builds share bounded crew capacity $W$. Completing projects release crews at the start of their completion period before new starts at that period are allocated.
4. **Upfront Cash-Flow Solvency:** Expenditure $c_{i,k}$ is deducted in full at start period $t$, while market-sale revenue $r_{i,k}$ is credited only at $t + d_{i,k} + \text{lag}$ ($\text{lag} = 1$ for the MVP scenario). Revenue due at period $T$ is included in final cash. Starts end at $T-1$. Greedy rules that optimize immediate housing gain (e.g., B1 smallest-block-first or B2 largest-net-capacity-first) can spend available initial capital on non-revenue-generating blocks and enter financial deadlock even when a feasible capital-recycling sequence exists.

---

## 2. Solver Architecture (OR-Tools CP-SAT)

- **Decision representation:** Time-indexed binary start variables $s_{i,k,t} \in \{0,1\}$ for valid start periods $0 \le t \le T - d_{i,k}$.
- **Advantages of CP-SAT:**
  - Native integer linear propagation for cumulative resource cascades, crew packing, and cash-flow balances.
  - Exact optimality gap reporting via dual bounds (`OPTIMAL` vs `FEASIBLE` vs `INFEASIBLE` vs `UNKNOWN`).
  - Deterministic single-worker mode (`num_search_workers=1`, fixed `random_seed`) for reproducible benchmarks, and bounded multi-worker mode (`num_search_workers <= 2`) for cloud execution within a 10–15s budget.
- **Computational complexity:** The problem generalizes the Resource-Constrained Project Scheduling Problem (RCPSP) with multi-mode configurations, non-renewable/renewable housing balances, and lagged cash inflows (NP-hard in general). Time-indexed formulation remains compact under frozen MVP bounds ($|I| \le 25$, $|K_i| \le 3$, $T \le 32 \implies \le 2400$ binary variables).

---

## 3. Exact Reference Solver (`solve_exhaustive`)

For small validation instances, `solve_exhaustive` performs a deterministic state-space branch-and-bound over period-by-period start subsets:

- At each period $t = 0, \dots, T-1$, completions and due revenues are applied before new starts.
- The search explores every simultaneous start subset that satisfies compatible housing, cash, crew, and horizon limits. It allows idle periods when pending completions, revenue, or time-dependent costs can affect the schedule. With constant costs and unchanged resources, starting the same sequence later cannot improve the objective.
- Branch-and-bound prunes branches only with a provably valid lower bound on the remaining cost, makespan, and livelihood penalty, guaranteeing exact agreement with CP-SAT `OPTIMAL` objectives.

---

## 4. Deterministic Greedy Baselines

Four priority-ordered heuristics (`B1`–`B4`) share the exact same event ordering, feasibility checks, and objective scoring:

- **B1 (`smallest_occupied_first`):** Prioritizes blocks with fewest total existing households $\sum_q H_{i,q}$.
- **B2 (`largest_net_capacity_first`):** Prioritizes $(i, k)$ maximizing net rehabilitation gain $\sum_q (C_{i,k,q} - H_{i,q})$.
- **B3 (`lowest_cost_first`):** Prioritizes $(i, k)$ with lowest construction expenditure $c_{i,k}$.
- **B4 (`earliest_completion_first`):** Prioritizes $(i, k)$ with shortest duration $d_{i,k}$.

At each period $t$, the heuristic greedily selects feasible starts in priority order. When no block can start, it advances while a scheduled completion or a pending revenue event could allow progress. An unfinished run returns the shared status `UNKNOWN` with a failure code of `HEURISTIC_DEADLOCK` or `HORIZON_EXHAUSTED`. Benchmark rows display the failure code directly.

---

## 5. Adaptive Cost-Shock Replanning

Given a verified `previous_schedule` and `ReplanRequest` with `effective_period` $t^*$ and `increase_basis_points` $b$:

1. All starts with $t < t^*$ are fixed to their original $(k, t)$ and retain original cost $c_{i,k}$, completion $t + d_{i,k}$, and revenue $r_{i,k}$.
2. All remaining required blocks must start at $t \ge t^*$ (and finish by $T$) under inflated cost $\lceil c_{i,k} \cdot (10000 + b) / 10000 \rceil$.
3. Full-timeline CP-SAT re-solves all constraints jointly, guaranteeing global consistency with prior commitments.

The service supplies an independently verified original plan and its immutable scenario snapshot. Persist the child plan's `ReplanRequest` with the result so the verifier can reconstruct shocked costs from the same inputs. Keep eligibility for this single-shock workflow in the persisted plan lineage. `ScheduleResult` serializes the raw schedule, while its solver metadata stays in memory.

---

## 6. Infeasibility Diagnostics

When a scenario is `INFEASIBLE`, two separate diagnostic CP-SAT models are solved:

- **Diagnostic A (Minimum Additional Starter Housing):** Introduces non-negative integer slack $\Delta S_q \ge 0$ added to $S_q$ while keeping $K_0$ fixed, minimizing $\sum_q \Delta S_q$.
- **Diagnostic B (Minimum Additional Initial Capital):** Introduces non-negative integer slack $\Delta K_0 \ge 0$ added to $K_0$ while keeping $S_q$ fixed, minimizing $\Delta K_0$.

Each diagnostic reports whether its adjustment is an `optimal` minimum, a `sufficient` feasible solution (if not proven optimal), `infeasible` (e.g., horizon/crew bottleneck alone prevents feasibility even with extra housing/capital), or `unknown` on solver timeout. Independent minimums from A and B are never claimed to be jointly sufficient.

## 7. Service integration

- `solve(..., enforce_public_bounds=True)` and `replan(..., enforce_public_bounds=True)` apply the MVP model limits at the service boundary. The worker should validate the allowed override fields on the scenario snapshot before invoking the optimizer.
- Pass candidates from `OPTIMAL` and `FEASIBLE` results to the independent verifier. `UNKNOWN` covers an inconclusive CP-SAT or exhaustive search. Heuristic failures include their own failure code.
- `benchmarks.run_benchmarks.main(verify_schedule=...)` accepts the backend verifier when available. A rejected candidate is recorded with `verification_status=FAILED`, its economic metrics are omitted, and the run exits nonzero.
