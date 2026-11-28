"""Tests for the revenue engine (app/finance/revenue.py)."""

from __future__ import annotations

from app.finance import compute_revenue_ledger

from .conftest import make_block, make_config, make_item, make_scenario


class TestRecognitionVsReceipt:
    def test_recognized_at_completion_received_after_lag(self, simple_scenario, simple_schedule):
        ledger = compute_revenue_ledger(simple_scenario, simple_schedule)

        # B1 completes at 4; lag 1 -> receipt at 5.
        assert ledger.recognized_by_period_inr == (0, 0, 0, 0, 57_000_000, 0)
        assert ledger.received_by_period_inr == (0, 0, 0, 0, 0, 57_000_000)

    def test_lag_zero_means_receipt_at_completion(self):
        scenario = make_scenario(sale_revenue_lag_periods=0)
        ledger = compute_revenue_ledger(scenario, [make_item()])

        assert ledger.recognized_by_period_inr == (0, 0, 0, 0, 57_000_000, 0)
        assert ledger.received_by_period_inr == (0, 0, 0, 0, 57_000_000, 0)

    def test_longer_lag_defers_receipt_further(self):
        scenario = make_scenario(
            horizon_periods=8, sale_revenue_lag_periods=2
        )
        ledger = compute_revenue_ledger(scenario, [make_item()])

        assert ledger.received_by_period_inr == (0, 0, 0, 0, 0, 0, 57_000_000, 0)

    def test_delayed_revenue_never_available_before_receipt_period(self, simple_scenario):
        """Revenue arriving at period 5 must not appear in any earlier period."""
        ledger = compute_revenue_ledger(simple_scenario, [make_item()])

        for t in range(5):
            assert ledger.received_by_period_inr[t] == 0
            assert ledger.cumulative_received_inr[t] == 0


class TestCumulativeReceived:
    def test_cumulative_received_is_running_sum(self, simple_scenario, simple_schedule):
        ledger = compute_revenue_ledger(simple_scenario, simple_schedule)

        expected = tuple(
            sum(ledger.received_by_period_inr[: i + 1]) for i in range(6)
        )
        assert ledger.cumulative_received_inr == expected
        assert ledger.cumulative_received_inr[-1] == ledger.realized_within_horizon_inr


class TestPendingRevenue:
    def test_pending_is_total_minus_cumulative_received(self, simple_scenario, simple_schedule):
        ledger = compute_revenue_ledger(simple_scenario, simple_schedule)

        for t in range(6):
            assert (
                ledger.pending_at_period_end_inr[t]
                == ledger.total_projected_revenue_inr - ledger.cumulative_received_inr[t]
            )

    def test_pending_falls_to_zero_after_final_receipt(self, simple_scenario, simple_schedule):
        ledger = compute_revenue_ledger(simple_scenario, simple_schedule)

        # Receipt at 5 < horizon 6: fully received -> pending ends at 0.
        assert ledger.pending_at_period_end_inr == (57_000_000,) * 5 + (0,)

    def test_revenue_after_horizon_is_pending(self):
        """Block completes at 5 with lag 1 -> receipt at 6 >= horizon 6."""
        scenario = make_scenario()
        ledger = compute_revenue_ledger(scenario, [make_item(start_period=1, completion_period=5)])

        assert ledger.realized_within_horizon_inr == 0
        assert ledger.pending_after_horizon_inr == 57_000_000
        # Never received within the horizon:
        assert sum(ledger.received_by_period_inr) == 0
        assert ledger.pending_at_period_end_inr[-1] == 57_000_000

    def test_realized_uses_reference_definition(self):
        """Reference implementation: realized iff completion + lag < horizon."""
        scenario = make_scenario()  # horizon 6, lag 1
        # completion 4 + 1 = 5 < 6 -> realized
        realized = compute_revenue_ledger(
            scenario, [make_item("B1", "C1", start_period=0, completion_period=4)]
        )
        assert realized.realized_within_horizon_inr == 57_000_000
        assert realized.pending_after_horizon_inr == 0

        # completion 5 + 1 = 6 >= 6 -> pending (never finances construction)
        pending = compute_revenue_ledger(
            scenario, [make_item("B1", "C1", start_period=1, completion_period=5)]
        )
        assert pending.realized_within_horizon_inr == 0
        assert pending.pending_after_horizon_inr == 57_000_000


class TestMultipleBlocks:
    def test_revenue_from_multiple_completions(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    configurations=[make_config("C1", total_cost_inr=10_000_000, sale_revenue_inr=15_000_000)],
                ),
                make_block(
                    "B2",
                    configurations=[make_config("C2", total_cost_inr=20_000_000, sale_revenue_inr=35_000_000)],
                ),
            ]
        )
        schedule = [
            make_item("B1", "C1", start_period=0, completion_period=2),
            make_item("B2", "C2", start_period=1, completion_period=4),
        ]
        ledger = compute_revenue_ledger(scenario, schedule)

        # B1 completes at 2 -> receipt 3; B2 completes at 4 -> receipt 5.
        assert ledger.recognized_by_period_inr == (0, 0, 15_000_000, 0, 35_000_000, 0)
        assert ledger.received_by_period_inr == (0, 0, 0, 15_000_000, 0, 35_000_000)
        assert ledger.total_projected_revenue_inr == 50_000_000


class TestZeroRevenue:
    def test_zero_revenue_configuration(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    configurations=[make_config("C1", sale_revenue_inr=0)],
                )
            ]
        )
        ledger = compute_revenue_ledger(scenario, [make_item()])

        assert ledger.total_projected_revenue_inr == 0
        assert ledger.realized_within_horizon_inr == 0
        assert ledger.pending_after_horizon_inr == 0
        assert sum(ledger.received_by_period_inr) == 0
        assert sum(ledger.recognized_by_period_inr) == 0
