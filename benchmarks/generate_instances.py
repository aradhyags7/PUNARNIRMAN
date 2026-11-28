"""Generate seeded synthetic benchmark suites (10-block and 25-block).

Section 15.7:
- Seeded synthetic datasets containing 10 and 25 redevelopment blocks.
- Heterogeneous housing-category demand, construction duration, capital
  requirements, revenue timing, configuration choices, and crew requirements.
- Explicitly marked synthetic; not claimed to be statistically representative of Dharavi.
"""

from __future__ import annotations

import json
import random
from pathlib import Path
import sys

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.optimizer.contracts import (
    Block,
    BlockConfiguration,
    FinancePolicy,
    HousingCounts,
    LandStatus,
    ProvenanceRecord,
    Scenario,
)


def build_synthetic_instance(
    scenario_id: str,
    name: str,
    num_blocks: int,
    seed: int,
    horizon_periods: int,
    max_parallel_crews: int,
    capital_tightness: float = 0.45,
) -> Scenario:
    """Create a deterministic heterogeneous synthetic redevelopment scenario."""
    rng = random.Random(seed)
    prov_id = "SYNTH_BENCH_001"
    blocks: list[Block] = []

    total_std = 0
    total_acc = 0
    total_liv = 0
    first_wave_costs: list[int] = []

    for idx in range(num_blocks):
        bid = f"B{idx + 1:03d}"
        std_hh = rng.randint(15, 65)
        acc_hh = rng.randint(1, 8) if idx % 2 == 0 else rng.randint(0, 4)
        liv_hh = rng.randint(2, 14) if idx % 3 != 0 else rng.randint(0, 5)
        total_std += std_hh
        total_acc += acc_hh
        total_liv += liv_hh

        base_dur = rng.randint(1, 3)
        base_cost = rng.randint(25, 75) * 1_000_000
        first_wave_costs.append(base_cost)

        # Two to three configurations representing cost / speed / livelihood trade-offs
        cfgs = [
            BlockConfiguration(
                configuration_id=f"{bid}_STD",
                duration_periods=base_dur + 1,
                crew_requirement=1,
                rehab_capacity=HousingCounts(
                    standard=std_hh + rng.randint(10, 35),
                    accessible=acc_hh + rng.randint(1, 4),
                    livelihood=liv_hh + rng.randint(1, 5),
                ),
                total_cost_inr=base_cost,
                sale_revenue_inr=int(base_cost * rng.uniform(0.9, 1.55)) // 1_000_000 * 1_000_000,
                livelihood_penalty=rng.randint(2, 8),
                provenance_ref=prov_id,
            ),
            BlockConfiguration(
                configuration_id=f"{bid}_FAST",
                duration_periods=base_dur,
                crew_requirement=min(max_parallel_crews, 2),
                rehab_capacity=HousingCounts(
                    standard=std_hh + rng.randint(15, 40),
                    accessible=acc_hh + rng.randint(1, 5),
                    livelihood=liv_hh + rng.randint(2, 6),
                ),
                total_cost_inr=int(base_cost * 1.25) // 1_000_000 * 1_000_000,
                sale_revenue_inr=int(base_cost * rng.uniform(1.0, 1.65)) // 1_000_000 * 1_000_000,
                livelihood_penalty=rng.randint(1, 5),
                provenance_ref=prov_id,
            ),
        ]
        if idx % 2 == 0:
            cfgs.append(
                BlockConfiguration(
                    configuration_id=f"{bid}_LOWLIV",
                    duration_periods=base_dur + 1,
                    crew_requirement=1,
                    rehab_capacity=HousingCounts(
                        standard=std_hh + rng.randint(12, 30),
                        accessible=acc_hh + rng.randint(1, 4),
                        livelihood=liv_hh + rng.randint(3, 8),
                    ),
                    total_cost_inr=int(base_cost * 1.1) // 1_000_000 * 1_000_000,
                    sale_revenue_inr=int(base_cost * rng.uniform(0.85, 1.4)) // 1_000_000 * 1_000_000,
                    livelihood_penalty=0,
                    provenance_ref=prov_id,
                )
            )

        blocks.append(
            Block(
                block_id=bid,
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(
                    standard=std_hh,
                    accessible=acc_hh,
                    livelihood=liv_hh,
                ),
                provenance_ref=prov_id,
                configurations=cfgs,
            )
        )

    # Set bounded starter housing & capital so sequencing and revenue recycling matter
    starter = HousingCounts(
        standard=max(65, int(total_std * 0.16)),
        accessible=max(8, int(total_acc * 0.22)),
        livelihood=max(12, int(total_liv * 0.20)),
    )
    avg_block_cost = sum(first_wave_costs) // len(first_wave_costs)
    initial_capital = int(avg_block_cost * max(2, int(num_blocks * capital_tightness / 2.5)))

    return Scenario(
        scenario_id=scenario_id,
        name=name,
        dataset_kind="synthetic",
        horizon_periods=horizon_periods,
        initial_capital_inr=initial_capital,
        max_parallel_crews=max_parallel_crews,
        starter_housing=starter,
        finance_policy=FinancePolicy(construction_payment="upfront", sale_revenue_lag_periods=1),
        blocks=blocks,
        provenance=[
            ProvenanceRecord(
                id=prov_id,
                category="synthetic",
                source_name="PUNARNIRMAN Seeded Synthetic Benchmark Generator",
                dataset_version="1.0",
                method=f"Deterministic pseudo-random generation (seed={seed}, blocks={num_blocks})",
                limitations=[
                    "Synthetic benchmark instance only",
                    "Not statistically representative of Dharavi demographics or real estate prices",
                ],
            )
        ],
    )


def main() -> None:
    out_dir = REPO_ROOT / "data" / "synthetic"
    out_dir.mkdir(parents=True, exist_ok=True)

    s10 = build_synthetic_instance(
        scenario_id="SYNTH_BENCH_10_S42",
        name="Seeded 10-block heterogeneous synthetic benchmark",
        num_blocks=10,
        seed=42,
        horizon_periods=18,
        max_parallel_crews=3,
        capital_tightness=0.55,
    )
    s25 = build_synthetic_instance(
        scenario_id="SYNTH_BENCH_25_S101",
        name="Seeded 25-block heterogeneous synthetic benchmark",
        num_blocks=25,
        seed=101,
        horizon_periods=28,
        max_parallel_crews=4,
        capital_tightness=0.40,
    )

    (out_dir / "benchmark_10.json").write_text(
        json.dumps(s10.model_dump(mode="json"), indent=2), encoding="utf-8"
    )
    (out_dir / "benchmark_25.json").write_text(
        json.dumps(s25.model_dump(mode="json"), indent=2), encoding="utf-8"
    )
    print(f"Wrote {out_dir / 'benchmark_10.json'} and {out_dir / 'benchmark_25.json'}")


if __name__ == "__main__":
    main()
