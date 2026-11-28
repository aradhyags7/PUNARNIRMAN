"""Tests for the construction cost engine (app/finance/construction.py)."""

from __future__ import annotations

import pytest

from app.finance import FinanceConventionError, compute_construction_ledger
from app.finance.construction import ConstructionLedger

from .conftest import make_block, make_config, make_item, make_scenario


class TestUpfrontPaymentProfile:
    def test_single_block_pays_full_cost_at_start(self, simple_scenario, simple_schedule):
        ledger = compute_construction_ledger(simple_scenario, simple_schedule)

        assert ledger.period_expenditure_inr == (40_000_000, 0, 0, 0, 0, 0)
        assert ledger.total_cost_inr == 40_000_000

    def test_expenditure_matches_approved_payment_schedule(self, simple_scenario):
        """Upfront profile: cost lands entirely in the start period, nothing
        in later periods regardless of duration."""
        scenario = make_scenario(
            blocks=[
                make_block(
                    configurations=[
                        make_config("C1", duration_periods=4, total_cost_inr=30_000_000)
                    ]
                )
            ]
        )
        ledger = compute_construction_ledger(scenario, [make_item(start_period=1, completion_period=5)])

        assert ledger.period_expenditure_inr == (0, 30_000_000, 0, 0, 0, 0)


class TestCumulativeExpenditure:
    def test_cumulative_is_running_sum(self, simple_scenario, simple_schedule):
        ledger = compute_construction_ledger(simple_scenario, simple_schedule)

        expected = tuple(
            sum(ledger.period_expenditure_inr[: i + 1])
            for i in range(6)
        )
        assert ledger.cumulative_expenditure_inr == expected
        assert ledger.cumulative_expenditure_inr[-1] == ledger.total_cost_inr


class TestRemainingCommitment:
    def test_commitment_falls_to_zero_after_all_starts(self, simple_scenario, simple_schedule):
        ledger = compute_construction_ledger(simple_scenario, simple_schedule)

        # After period 0 (start), no future starts remain -> commitment 0.
        assert ledger.remaining_commitment_inr == (0, 0, 0, 0, 0, 0)

    def test_commitment_tracks_blocks_not_yet_started(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    configurations=[
                        make_config("C1", total_cost_inr=20_000_000),
                    ],
                ),
                make_block(
                    "B2",
                    configurations=[
                        make_config("C2", total_cost_inr=30_000_000),
                    ],
                ),
            ]
        )
        schedule = [
            make_item("B1", "C1", start_period=0, completion_period=3),
            make_item("B2", "C2", start_period=2, completion_period=5),
        ]
        ledger = compute_construction_ledger(scenario, schedule)

        # After t=0: B2 (30M) outstanding; after t=1: B2; after t>=2: none.
        assert ledger.remaining_commitment_inr == (30_000_000, 30_000_000, 0, 0, 0, 0)
        assert ledger.total_cost_inr == 50_000_000


class TestMultiplePhases:
    def test_phase_wise_expenditure_summary(self):
        """Two blocks starting in different periods (multiple phases)."""
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    configurations=[make_config("C1", total_cost_inr=15_000_000)],
                ),
                make_block(
                    "B2",
                    configurations=[make_config("C2", total_cost_inr=25_000_000)],
                ),
            ]
        )
        schedule = [
            make_item("B1", "C1", start_period=0, completion_period=3),
            make_item("B2", "C2", start_period=2, completion_period=5),
        ]
        ledger = compute_construction_ledger(scenario, schedule)

        assert ledger.period_expenditure_inr == (15_000_000, 0, 25_000_000, 0, 0, 0)
        assert ledger.cumulative_expenditure_inr == (15_000_000, 15_000_000, 40_000_000, 40_000_000, 40_000_000, 40_000_000)
        assert ledger.total_cost_inr == 40_000_000

    def test_simultaneous_starts_accumulate_in_same_period(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    configurations=[make_config("C1", total_cost_inr=10_000_000)],
                ),
                make_block(
                    "B2",
                    configurations=[make_config("C2", total_cost_inr=20_000_000)],
                ),
                make_block(
                    "B3",
                    configurations=[make_config("C3", total_cost_inr=30_000_000)],
                ),
            ]
        )
        schedule = [
            make_item("B1", "C1", start_period=2, completion_period=4),
            make_item("B2", "C2", start_period=2, completion_period=5),
            make_item("B3", "C3", start_period=3, completion_period=5),
        ]
        ledger = compute_construction_ledger(scenario, schedule)

        assert ledger.period_expenditure_inr == (0, 0, 30_000_000, 30_000_000, 0, 0)
        assert ledger.total_cost_inr == 60_000_000


class TestReferentialIntegrity:
    def test_unknown_block_id_rejected(self, simple_scenario):
        with pytest.raises(FinanceConventionError, match="unknown block_id"):
            compute_construction_ledger(simple_scenario, [make_item(block_id="NOPE")])

    def test_unknown_configuration_id_rejected(self, simple_scenario):
        with pytest.raises(FinanceConventionError, match="no configuration"):
            compute_construction_ledger(simple_scenario, [make_item(configuration_id="NOPE")])

    def test_duplicate_block_entry_rejected(self, simple_scenario):
        with pytest.raises(FinanceConventionError, match="duplicate entry"):
            compute_construction_ledger(
                simple_scenario,
                [make_item(), make_item(start_period=1, completion_period=5)],
            )

    def test_start_outside_horizon_rejected(self, simple_scenario):
        with pytest.raises(FinanceConventionError, match="outside the horizon"):
            compute_construction_ledger(simple_scenario, [make_item(start_period=6)])


class TestEmptySchedule:
    def test_empty_schedule_yields_zero_ledger(self, simple_scenario):
        ledger = compute_construction_ledger(simple_scenario, [])

        assert ledger.period_expenditure_inr == (0, 0, 0, 0, 0, 0)
        assert ledger.cumulative_expenditure_inr == (0, 0, 0, 0, 0, 0)
        assert ledger.remaining_commitment_inr == (0, 0, 0, 0, 0, 0)
        assert ledger.total_cost_inr == 0


class TestLedgerShape:
    def test_all_series_span_the_horizon(self, simple_scenario, simple_schedule):
        ledger = compute_construction_ledger(simple_scenario, simple_schedule)

        assert ledger.horizon_periods == 6
        assert len(ledger.period_expenditure_inr) == 6
        assert len(ledger.cumulative_expenditure_inr) == 6
        assert len(ledger.remaining_commitment_inr) == 6
        assert isinstance(ledger, ConstructionLedger)
