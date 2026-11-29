import { describe, expect, it } from 'vitest';
import { phaseAt, readVerifiedPlan } from '../workspace/model';

describe('workspace timeline', () => {
  it('changes phase on the verified start and completion periods', () => {
    const item = { block_id: 'block', configuration_id: 'standard', start_period: 2, completion_period: 4 };
    expect([1, 2, 3, 4].map((period) => phaseAt(item, period))).toEqual([
      'existing', 'active', 'active', 'complete',
    ]);
  });

  it('requires matching independent replay and contiguous period states', () => {
    const plan = {
      plan_id: 'plan', scenario_id: 'scenario', solver_status: 'OPTIMAL',
      schedule: [], metrics: {}, period_states: [{ period: 0 }, { period: 1 }],
    };
    const report = {
      plan_id: 'plan', scenario_id: 'scenario', verdict: 'ACCEPTED', checks: [{ passed: true }],
    };
    expect(readVerifiedPlan(plan, report, 'plan', 'scenario')).toEqual({ plan, report });
    expect(() => readVerifiedPlan(plan, { ...report, plan_id: 'another' }, 'plan', 'scenario')).toThrow();
    expect(() => readVerifiedPlan(plan, { ...report, checks: [{ passed: false }] }, 'plan', 'scenario')).toThrow();
    expect(() => readVerifiedPlan({ ...plan, period_states: [{ period: 1 }] }, report, 'plan', 'scenario')).toThrow();
  });
});
