import { describe, expect, it } from 'vitest';
import { compareReplan } from '../domain/comparison';
import { adaptPlanResult, adaptVerificationReport } from '../services/adapters';

function backendPlan(id: string, parent: string | null, cost: number, finalCash: number) {
  return {
    schema_version: '1.0',
    plan_id: id,
    parent_plan_id: parent,
    scenario_id: 'TEST_FIXTURE',
    job_id: `job-${id}`,
    created_at: '2026-11-29T00:00:00Z',
    dataset_kind: 'synthetic',
    horizon_periods: 1,
    max_parallel_crews: 1,
    schedule: [{ block_id: 'B', start_period: 0, completion_period: 1 }],
    metrics: {
      makespan_periods: 1,
      total_cost_inr: cost,
      realized_revenue_within_horizon_inr: 0,
      pending_revenue_after_horizon_inr: 60_000_000,
      final_cash_balance_inr: finalCash,
      total_modelled_households: 3,
      households_accounted_for: 3,
    },
    period_states: [
      {
        period: 0, available_crews: 0, capital_inflow_inr: 60_000_000,
        sale_revenue_inr: 0, construction_expenditure_inr: cost, cash_balance_inr: finalCash,
        housing_capacity: { standard: 3, accessible: 0, livelihood: 0 },
      },
      {
        period: 1, available_crews: 1, capital_inflow_inr: 0,
        sale_revenue_inr: 0, construction_expenditure_inr: 0, cash_balance_inr: finalCash,
        housing_capacity: { standard: 8, accessible: 1, livelihood: 1 },
      },
    ],
  };
}

describe('canonical backend payloads', () => {
  it('uses verified terminal cash and housing increments without inventing infrastructure values', () => {
    const plan = adaptPlanResult(backendPlan('base', null, 40_000_000, 20_000_000));
    expect(plan.finance.finalCash).toMatchObject({ value: 20_000_000, evidence: 'synthetic' });
    expect(plan.finance.ledger[0].inflow.value).toBe(60_000_000);
    expect(plan.phasing.periods[0].crewAllocated.value).toBe(1);
    expect(plan.phasing.periods[1].transitions).toEqual([
      { blockId: 'B', fromState: 'Active', toState: 'Complete' },
    ]);
    expect(plan.phasing.periods[1].housingDelivered.value).toBe(7);
    expect(plan.social.rehabilitationCoverage.value).toBe(100);
    expect(plan.infrastructure.waterDemand.evidence).toBe('unavailable');
  });

  it('calculates comparison deltas only for a linked replan', () => {
    const original = adaptPlanResult(backendPlan('base', null, 40_000_000, 20_000_000));
    const revised = adaptPlanResult(backendPlan('shock', 'base', 50_000_000, 10_000_000));
    const result = compareReplan(original, revised);
    expect(result?.deltas.construction_cost).toMatchObject({ value: 10_000_000, evidence: 'synthetic' });
    expect(result?.deltas.final_cash.value).toBe(-10_000_000);
    expect(result?.deltas.completion.value).toBe(0);
    expect(compareReplan(revised, original)).toBeNull();
  });

  it('requires the backend replay verdict to agree with its independent checks', () => {
    const report = {
      plan_id: 'base', verdict: 'ACCEPTED', checks: [{ check_id: 'cash_balance', passed: true }],
    };
    expect(adaptVerificationReport(report)).toMatchObject({ planId: 'base', status: 'verified' });
    expect(() => adaptVerificationReport({ ...report, checks: [] })).toThrow();
    expect(() => adaptVerificationReport({
      ...report, checks: [{ check_id: 'cash_balance', passed: false }],
    })).toThrow();
  });
});
