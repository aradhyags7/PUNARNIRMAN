# PUNARNIRMAN — Canonical Mathematical Optimization Contract

**Version:** 1.0  
**Owner:** Aradhya (Optimization and Research Lead)  
**Scope:** Frozen MVP specification for CP-SAT, Exact Reference, Deterministic Baselines, Adaptive Replanning, and Infeasibility Diagnostics.

---

## 1. Sets and Indices

| Symbol | Meaning | Domain |
|---|---|---|
| $I$ | All blocks in scenario | $\{1, \dots, |I|\}$ |
| $I_{\text{req}} \subseteq I$ | Required redevelopment blocks (`required_redevelopment == true` and `land_status == "scenario_approved"`) | Subset of $I$ |
| $K_i$ | Candidate building configurations for block $i$ | Non-empty for $i \in I_{\text{req}}$ |
| $T$ | Planning horizon in periods (`horizon_periods`, $1 \le T \le 32$) | Integer |
| $t, \tau$ | Discrete time period index | $\{0, 1, \dots, T-1\}$ for starts; $\{0, \dots, T\}$ for states |
| $Q$ | Mutually exclusive household/housing categories | $\{\text{standard}, \text{accessible}, \text{livelihood}\}$ |

---

## 2. Parameters

| Parameter | Description | Domain / Units |
|---|---|---|
| $H_{i,q}$ | Existing households of category $q$ in block $i$ | $\mathbb{Z}_{\ge 0}$ (households) |
| $S_q$ | Initial completed, vacant permanent starter housing of category $q$ at $t=0$ | $\mathbb{Z}_{\ge 0}$ (units) |
| $C_{i,k,q}$ | Completed permanent rehabilitation housing capacity of category $q$ for $(i,k)$ | $\mathbb{Z}_{\ge 0}$ (units) |
| $d_{i,k}$ | Construction duration of configuration $k$ on block $i$ | $\mathbb{Z}_{> 0}$ (periods) |
| $c_{i,k,t}$ | Upfront construction expenditure if $(i,k)$ starts at period $t$ | $\mathbb{Z}_{\ge 0}$ (INR) |
| $r_{i,k}$ | Assumed market-sale revenue of $(i,k)$ | $\mathbb{Z}_{\ge 0}$ (INR) |
| $\text{lag}$ | Sale revenue realization lag after completion (`sale_revenue_lag_periods`, frozen at $1$) | $\mathbb{Z}_{\ge 0}$ (periods) |
| $\ell_{i,k}$ | Scenario-configured livelihood disruption penalty | $\mathbb{Z}_{\ge 0}$ |
| $w_{i,k}$ | Construction crews required while $(i,k)$ is active | $\mathbb{Z}_{> 0}$ (crews) |
| $W$ | Maximum parallel construction crews (`max_parallel_crews`) | $\mathbb{Z}_{> 0}$ (crews) |
| $K_0$ | Initial capital at $t=0$ (`initial_capital_inr`) | $\mathbb{Z}_{\ge 0}$ (INR) |

In the base optimization model, $c_{i,k,t} = c_{i,k}$ for all $t$. Under adaptive cost-shock replanning at `effective_period` $t^*$ with `increase_basis_points` $b$:
$$c_{i,k,t} = \begin{cases} c_{i,k} & t < t^* \\ \left\lceil \dfrac{c_{i,k} \cdot (10000 + b)}{10000} \right\rceil = \dfrac{c_{i,k} \cdot (10000 + b) + 9999}{10000} \text{ (integer floor division)} & t \ge t^* \end{cases}$$

---

## 3. Decision Variables

For each required block $i \in I_{\text{req}}$, configuration $k \in K_i$, and valid start period $t \in \{0, \dots, T - d_{i,k}\}$:

$$s_{i,k,t} \in \{0, 1\}$$

where $s_{i,k,t} = 1$ iff block $i$ begins construction with configuration $k$ at period $t$ (and completes at period $t + d_{i,k} \le T$).

Excluded blocks ($i \notin I_{\text{req}}$) have zero start variables.

Auxiliary makespan variable:
$$M \in [M_{\min}, M_{\max}] \cap \mathbb{Z}$$
For a feasible base scenario, $M_{\min}$ is the latest of the earliest possible completions for each required block, using only configurations that fit the horizon. Replanning uses each frozen block's actual completion and each remaining block's earliest admissible completion. $M_{\max} = T$. Both bounds are $0$ when there are no required blocks.

---

## 4. Mandatory Constraints

### 4.1 Exactly-One Construction Start per Required Block
$$\forall i \in I_{\text{req}}: \quad \sum_{k \in K_i} \sum_{t=0}^{T - d_{i,k}} s_{i,k,t} = 1$$

### 4.2 Cumulative Rehabilitation Housing Cascade
For every category $q \in Q$ and every period $t \in \{0, \dots, T-1\}$:
$$D_{q,t} = \sum_{i \in I_{\text{req}}} \sum_{k \in K_i} \sum_{\tau=0}^{\min(t, T - d_{i,k})} H_{i,q} \cdot s_{i,k,\tau}$$
$$\text{Cap}_{q,t} = \sum_{i \in I_{\text{req}}} \sum_{k \in K_i} \sum_{\substack{\tau \ge 0 \\ \tau + d_{i,k} \le t}} C_{i,k,q} \cdot s_{i,k,\tau}$$
$$D_{q,t} \le S_q + \text{Cap}_{q,t}$$

### 4.3 Construction Crew Capacity
For every period $t \in \{0, \dots, T-1\}$:
$$\sum_{i \in I_{\text{req}}} \sum_{k \in K_i} \sum_{\substack{\tau \ge 0 \\ \tau \le t < \tau + d_{i,k}}} w_{i,k} \cdot s_{i,k,\tau} \le W$$

A project completing at $t$ ($\tau + d_{i,k} = t$) releases its crews before new starts at $t$.

### 4.4 Phase-Wise Financial Feasibility
For every period $t \in \{0, \dots, T-1\}$:
$$\text{Exp}_t = \sum_{i \in I_{\text{req}}} \sum_{k \in K_i} \sum_{\tau=0}^{\min(t, T - d_{i,k})} c_{i,k,\tau} \cdot s_{i,k,\tau}$$
$$\text{Rev}_t = \sum_{i \in I_{\text{req}}} \sum_{k \in K_i} \sum_{\substack{\tau \ge 0 \\ \tau + d_{i,k} + \text{lag} \le t}} r_{i,k} \cdot s_{i,k,\tau}$$
$$K_t = K_0 + \text{Rev}_t - \text{Exp}_t \ge 0$$

Revenue arriving at $\tau + d_{i,k} + \text{lag} \ge T$ has realization period $\ge T > t$ for all $t \le T-1$ and never finances construction during the horizon.

The terminal state at $t=T$ includes completions and revenue due exactly at $T$. Final cash includes that revenue. Pending revenue is due strictly after $T$. There are no construction starts at $T$.

### 4.5 Makespan Definition
$$M = \max\bigl(\{0\} \cup \{(t + d_{i,k}) \cdot s_{i,k,t} : i \in I_{\text{req}}, k \in K_i, 0 \le t \le T - d_{i,k}\}\bigr)$$

---

## 5. Event Ordering Within Period $t$

1. Complete construction finishing at $t$ ($\tau + d_{i,k} = t$).
2. Release crews from completed construction.
3. Credit completed rehabilitation housing capacity $\Delta\text{Cap}_{q,t}$.
4. Credit sale revenue due at $t$ ($\tau + d_{i,k} + \text{lag} = t$).
5. Select all new starts at $t$ simultaneously.
6. Allocate compatible vacant housing simultaneously for all starts at $t$.
7. Deduct upfront expenditure simultaneously for all starts at $t$.
8. Reserve crews simultaneously for all starts at $t$.
9. Record end-of-period state.

---

## 6. Objective Presets and Integer Scaling

Fixed preset weights $(w_{\text{cost}}, w_{\text{dur}}, w_{\text{liv}})$:

| Preset | Expenditure ($w_{\text{cost}}$) | Duration ($w_{\text{dur}}$) | Livelihood penalty ($w_{\text{liv}}$) |
|---|---:|---:|---:|
| `economic` | 70 | 20 | 10 |
| `accelerated` | 20 | 70 | 10 |
| `balanced` | 40 | 30 | 30 |

Scenario-level deterministic bounds use starts admitted by the timing domain. Costs and penalties for frozen blocks use their committed configuration and period. Base optimizer, exhaustive reference, and baselines use the same bounds for a given scenario and preset.

- $\text{Cost}_{\min} = \sum_{i \in I_{\text{req}}} \min_{k,t} c_{i,k,t}$, $\text{Cost}_{\max} = \sum_{i \in I_{\text{req}}} \max_{k,t} c_{i,k,t}$, $\Delta_{\text{cost}} = \text{Cost}_{\max} - \text{Cost}_{\min}$.
- $\Delta_{\text{dur}} = M_{\max} - M_{\min}$ using the makespan bounds above.
- $L_{\min} = \sum_{i \in I_{\text{req}}} \min_k \ell_{i,k}$, $L_{\max} = \sum_{i \in I_{\text{req}}} \max_k \ell_{i,k}$, $\Delta_{\text{liv}} = L_{\max} - L_{\min}$.

Using integer scale $S_{\text{scale}} = 100\,000$:
- For each $(i, k, t)$:
  $$\alpha_{i,k,t} = \begin{cases} 0 & \Delta_{\text{cost}} = 0 \\ \operatorname{round}\!\left(w_{\text{cost}} \cdot S_{\text{scale}} \cdot \dfrac{c_{i,k,t} - c_{i,\min}}{\Delta_{\text{cost}}}\right) & \Delta_{\text{cost}} > 0 \end{cases}$$
  $$\gamma_{i,k} = \begin{cases} 0 & \Delta_{\text{liv}} = 0 \\ \operatorname{round}\!\left(w_{\text{liv}} \cdot S_{\text{scale}} \cdot \dfrac{\ell_{i,k} - \ell_{i,\min}}{\Delta_{\text{liv}}}\right) & \Delta_{\text{liv}} > 0 \end{cases}$$
- Makespan coefficient:
  $$\beta = \begin{cases} 0 & \Delta_{\text{dur}} = 0 \\ \operatorname{round}\!\left(\dfrac{w_{\text{dur}} \cdot S_{\text{scale}}}{\Delta_{\text{dur}}}\right) & \Delta_{\text{dur}} > 0 \end{cases}$$

CP-SAT minimizes the integer linear objective:
$$Z = \sum_{i \in I_{\text{req}}} \sum_{k \in K_i} \sum_{t=0}^{T - d_{i,k}} (\alpha_{i,k,t} + \gamma_{i,k}) \cdot s_{i,k,t} + \beta \cdot (M - M_{\min})$$

Zero-range components evaluate to zero. Rounding uses the exact integer ratio with ties rounded to the nearest even integer. Each individual component coefficient is at most $7 \times 10^6$. The combined cost and livelihood coefficient for one start is at most $8 \times 10^6$ under the three presets. The exhaustive solver and baselines evaluate the same integer formula $Z$.
