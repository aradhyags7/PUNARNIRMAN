"""Tests for the independent period replay (app/verification/replay.py)."""

from __future__ import annotations

from app.schemas import DiagnosticsResult
from app.verification import replay_events, replay_schedule

from .conftest import (
    make_block,
    make_config,
    make_item,
    make_result,
    make_scenario,
)


class TestOneBlockReplay:
    """B1: households (10,2,1), C1 (cost 40M, revenue 57M, crew 2, d=4),
    starter (20,10,5), capital 100M, crews 4, horizon 6, lag 1, start 0."""

    def test_cash_columns(self, valid_scenario, valid_result):
        states = replay_schedule(valid_scenario, valid_result)
        assert [s.cash_balance_inr for s in states] == [
            60_000_000, 60_000_000, 60_000_000, 60_000_000, 60_000_000, 117_000_000
        ]
        assert [s.opening_cash_balance_inr for s in states] == [
            0, 60_000_000, 60_000_000, 60_000_000, 60_000_000, 60_000_000
        ]
        assert [s.capital_inflow_inr for s in states] == [
            100_000_000, 0, 0, 0, 0, 0
        ]
        assert [s.construction_expenditure_inr for s in states] == [
            40_000_000, 0, 0, 0, 0, 0
        ]
        assert [s.sale_revenue_inr for s in states] == [
            0, 0, 0, 0, 0, 57_000_000
        ]

    def test_revenue_recognition_and_pending(self, valid_scenario, valid_result):
        states = replay_schedule(valid_scenario, valid_result)
        assert [s.revenue_recognized_inr for s in states] == [
            0, 0, 0, 0, 57_000_000, 0
        ]
        assert [s.pending_revenue_inr for s in states] == [
            57_000_000, 57_000_000, 57_000_000, 57_000_000, 57_000_000, 0
        ]

    def test_housing_cascade_columns(self, valid_scenario, valid_result):
        states = replay_schedule(valid_scenario, valid_result)
        # Displacement at start; capacity credited exactly at completion (t=4).
        for state in states[:4]:
            assert state.displaced_households.as_dict() == {
                "standard": 10, "accessible": 2, "livelihood": 1
            }
            assert state.housing_capacity.as_dict() == {
                "standard": 20, "accessible": 10, "livelihood": 5
            }
            assert state.vacant_housing.as_dict() == {
                "standard": 10, "accessible": 8, "livelihood": 4
            }
        assert states[4].housing_capacity.as_dict() == {
            "standard": 30, "accessible": 12, "livelihood": 6
        }
        assert states[4].vacant_housing.as_dict() == {
            "standard": 20, "accessible": 10, "livelihood": 5
        }

    def test_crew_columns(self, valid_scenario, valid_result):
        states = replay_schedule(valid_scenario, valid_result)
        # Crew 2 reserved at t=0 and released at t=4: available = 4 - active.
        assert [s.available_crews for s in states] == [2, 2, 2, 2, 4, 4]

    def test_completions_recorded(self, valid_scenario, valid_result):
        states = replay_schedule(valid_scenario, valid_result)
        assert [s.blocks_completed for s in states] == [[], [], [], [], ["B1"], []]

    def test_penalty_accrues_at_start_period(self):
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(livelihood_penalty=7)])]
        )
        states = replay_schedule(scenario, make_result([make_item()]))
        assert [s.livelihood_penalty_inr for s in states] == [7, 0, 0, 0, 0, 0]

    def test_horizon_length(self, valid_scenario, valid_result):
        states = replay_schedule(valid_scenario, valid_result)
        assert len(states) == 6
        assert [s.period for s in states] == list(range(6))


class TestTimingVariants:
    def test_lag_zero_credits_revenue_at_completion(self):
        scenario = make_scenario(sale_revenue_lag_periods=0)
        states = replay_schedule(scenario, make_result([make_item()]))
        assert states[4].sale_revenue_inr == 57_000_000
        assert states[4].cash_balance_inr == 60_000_000 + 57_000_000

    def test_receipt_beyond_horizon_stays_pending(self):
        # Completion at 5 + lag 1 = receipt 6 >= horizon 6: never received.
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(duration_periods=5)])]
        )
        states = replay_schedule(
            scenario, make_result([make_item(start_period=0, completion_period=5)])
        )
        assert all(s.sale_revenue_inr == 0 for s in states)
        assert all(s.pending_revenue_inr == 57_000_000 for s in states)
        assert states[-1].cash_balance_inr == 60_000_000


class TestTotalReplay:
    """The replay must never crash on invalid schedules — it reports them."""

    def test_negative_cash_is_recorded_not_raised(self):
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(total_cost_inr=150_000_000)])]
        )
        states = replay_schedule(scenario, make_result([make_item()]))
        assert states[0].cash_balance_inr == -50_000_000

    def test_over_allocation_clamps_vacancy_for_recording(self):
        scenario = make_scenario(starter_housing=(0, 0, 0))
        states = replay_schedule(scenario, make_result([make_item()]))
        for state in states:
            assert state.vacant_housing.as_dict() == {
                "standard": 0, "accessible": 0, "livelihood": 0
            }

    def test_crew_overbooking_clamps_available_for_recording(self):
        scenario = make_scenario(
            max_parallel_crews=1,
            blocks=[make_block(households=(0, 0, 0))],
        )
        states = replay_schedule(scenario, make_result([make_item()]))
        assert states[0].available_crews == 0  # 1 - 2 crews reserved


class TestReplayIndependence:
    def test_diagnostics_do_not_influence_replay(self, valid_scenario):
        result_with_junk = make_result([make_item()])
        result_with_junk.diagnostics = DiagnosticsResult(
            status="OPTIMAL",
            summary="optimizer claims everything is perfect",
            checks=[
                {
                    "id": "optimizer_internal",
                    "period_states": [{"period": 0, "cash_balance_inr": 999}],
                }
            ],
        )
        clean = make_result([make_item()])
        assert [s.model_dump() for s in replay_schedule(valid_scenario, result_with_junk)] == [
            s.model_dump() for s in replay_schedule(valid_scenario, clean)
        ]

    def test_replay_derives_everything_from_items(self, valid_scenario):
        """The frozen result has no period states at all — the replay must
        reconstruct the trajectory from schedule items alone."""
        result = make_result([])
        assert replay_schedule(valid_scenario, result)[0].cash_balance_inr == 100_000_000
        # ...and a scheduled block changes the trajectory purely via its items.
        scheduled = replay_schedule(valid_scenario, make_result([make_item()]))
        assert scheduled[0].cash_balance_inr == 60_000_000

    def test_replay_events_equals_replay_schedule(self, valid_scenario, valid_result):
        from app.verification import parse_schedule_result

        events = parse_schedule_result(valid_scenario, valid_result)
        via_events = replay_events(valid_scenario, events)
        via_result = replay_schedule(valid_scenario, valid_result)
        assert [s.model_dump() for s in via_events] == [
            s.model_dump() for s in via_result
        ]
