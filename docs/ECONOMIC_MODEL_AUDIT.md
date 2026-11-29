# PUNARNIRMAN — Economic Model & Parametric Cost Audit

**Audit Scope:** `DHARAVI_PARAMETRIC_CPWD_V2` ([dharavi_parametric_cpwd_v2.json](../data/synthetic/dharavi_parametric_cpwd_v2.json)) vs preserved synthetic benchmark `DHARAVI_SPATIAL_DEMO` ([dharavi_spatial_demo.json](../data/synthetic/dharavi_spatial_demo.json))  
**Generator:** [generate_parametric_scenario.py](../scripts/generate_parametric_scenario.py)

---

## 1. Audit Summary & Defect Fixed

During the release audit of `DHARAVI_PARAMETRIC_CPWD_V1`, an initial draft charged construction expenditure only on rehabilitation gross floor area (`rehab_gfa_m2`) while crediting assumed revenue from an additional 32% cross-subsidy market-sale envelope (`saleable_gfa_m2`). That omitted the construction expenditure required to build the saleable inventory itself.

**Corrected Formulation (v1.1):**
- Rehabilitation GFA (`rehab_gfa_m2` = `52 m² × total_rehab_units`, summing to `27,248.0 m²` across 524 units) is **never sold** and never counted as market-sale inventory.
- A separate hypothetical cross-subsidy market-sale area (`saleable_gfa_m2 = 0.32 × rehab_gfa_m2`, summing to `8,719.3 m²`) is explicitly budgeted **on the cost side as well as the revenue side**.
- Total built area per block = `rehab_gfa_m2 + saleable_gfa_m2` (`35,967.3 m²` total across all 8 required blocks).

---

## 2. Parametric Cost & Revenue Derivation

- **Base RCC Residential Construction Rate:** `₹28,500 / m²` applied to `total_built_gfa_m2` (`rehab_gfa_m2 + saleable_gfa_m2`), aligned as an illustrative parametric benchmark within CPWD Plinth Area Rates / Maharashtra PWD Schedule of Rates multi-storey residential bands (not a binding contractor quotation).
- **Demolition & Site Clearance Allowance:** `₹1,200 / m²` applied to `rehab_gfa_m2`.
- **External Infrastructure & Utilities Allowance:** `8%` of base construction expenditure.
- **Contingency Allowance:** `5%` of base construction expenditure.
- **Accelerated (1-period) Mobilization Premium:** `+18%` applied to the block subtotal for `Accelerated` configurations (double-shift formwork/precast mobilization).
- **Rounding:** Block configuration expenditures and assumed sale revenues are rounded to the nearest `₹1,00,000` (`₹1 lakh`).
- **Hypothetical Cross-Subsidy Sale Revenue:** `saleable_gfa_m2 × ₹1,35,000 / m²`, realized `1` period after block completion (`sale_revenue_lag_periods = 1`). This assumes market absorption of free-sale inventory and does not represent guaranteed sales or statutory FSI approval.

### Block-by-Block Itemized Breakdown (`Standard` / `Accelerated`)

| Block | Rehab GFA (m²) | Saleable GFA (m²) | Total Built GFA (m²) | Standard Cost (INR) | Accelerated Cost (INR) | Assumed Sale Revenue (INR) |
|---|---:|---:|---:|---:|---:|---:|
| `DRH_08F7822FE908` | 3,016.0 | 965.1 | 3,981.1 | 131,800,000 | 155,600,000 | 130,300,000 |
| `DRH_1B769FB2D934` | 3,796.0 | 1,214.7 | 5,010.7 | 165,900,000 | 195,800,000 | 164,000,000 |
| `DRH_3570DD2B078F` | 3,588.0 | 1,148.2 | 4,736.2 | 156,800,000 | 185,100,000 | 155,000,000 |
| `DRH_4B1402CB1162` | 2,860.0 | 915.2 | 3,775.2 | 125,000,000 | 147,500,000 | 123,600,000 |
| `DRH_9BBA096DF68A` | 3,952.0 | 1,264.6 | 5,216.6 | 172,700,000 | 203,800,000 | 170,700,000 |
| `DRH_BDC7D7237146` | 3,224.0 | 1,031.7 | 4,255.7 | 140,900,000 | 166,300,000 | 139,300,000 |
| `DRH_D96AD8532171` | 3,640.0 | 1,164.8 | 4,804.8 | 159,100,000 | 187,700,000 | 157,200,000 |
| `DRH_E10EE4011D2C` | 3,172.0 | 1,015.0 | 4,187.0 | 138,600,000 | 163,600,000 | 137,000,000 |

---

## 3. Omitted Expenses & Starter Housing Treatment

1. **Starter Housing (`64` standard, `9` accessible, `15` livelihood = `88` units):** Assumed completed, vacant, and available at Period 0. Prior construction expenditure for starter units is **not** deducted from `initial_capital_inr` (`₹45 crore`).
2. **Omitted Expenses:** Land acquisition/compensation, debt interest (IDC), monthly transit rent/relocation allowances, SRA/MCGM statutory scrutiny/development premiums, GST/stamp duty adjustments beyond base rates, and sales brokerage/marketing costs are explicitly omitted.
3. **Preserved Synthetic Benchmark:** `DHARAVI_SPATIAL_DEMO` (`dharavi_spatial_demo.json`) remains completely unchanged for regression and benchmark reproducibility.

---

## 4. Independent Verification Results

Executed via `scripts/generate_parametric_scenario.py` (`preset="balanced"`, `num_search_workers=1`, `seed=42`):

| Run | Solver Status | Independent Replay | Total Expenditure (INR) | Realized Revenue Within Horizon (INR) | Min Cash Headroom (INR) | Final Cash Balance (INR) |
|---|---|---|---:|---:|---:|---:|
| Original (`DHARAVI_PARAMETRIC_CPWD_V1`) | `OPTIMAL` | `ACCEPTED` | 1,190,800,000 | 1,177,100,000 | 8,300,000 | 436,300,000 |
| +25% Cost Shock at Period 2 | `OPTIMAL` | `ACCEPTED` | 1,445,325,000 | — | 8,075,000 | 42,475,000 |
