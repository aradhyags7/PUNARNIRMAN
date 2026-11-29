import type {
  OptimizationJob,
  PeriodBlockTransition,
  PlanResult,
  VerificationReport,
} from '../domain/planning';
import { unavailableValue, type EvidenceClass, type ProvenanceValue } from '../domain/provenance';
import {
  validateOptimizationJob,
  validatePlanResult,
  validateVerificationReport,
} from '../domain/validation';
import { ApiError, type JobStatus } from './api';

type WireObject = Record<string, unknown>;
const housingCategories = ['standard', 'accessible', 'livelihood'] as const;

function isObject(value: unknown): value is WireObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readObject(value: unknown, field: string): WireObject {
  if (!isObject(value)) throw new ApiError(`Invalid backend field: ${field}.`);
  return value;
}

function readArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new ApiError(`Invalid backend field: ${field}.`);
  return value;
}

function readText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(`Invalid backend field: ${field}.`);
  }
  return value;
}

function readInteger(value: unknown, field: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new ApiError(`Invalid backend field: ${field}.`);
  }
  return value;
}

function optionalInteger(value: unknown, field: string): number | undefined {
  return value == null ? undefined : readInteger(value, field);
}

function readHousing(value: unknown) {
  if (value == null) return undefined;
  const counts = readObject(value, 'housing_capacity');
  const [standard, accessible, livelihood] = housingCategories.map((category) =>
    readInteger(counts[category], `housing_capacity.${category}`),
  );
  return { standard, accessible, livelihood };
}

function housingTotal(counts: NonNullable<ReturnType<typeof readHousing>>): number {
  return counts.standard + counts.accessible + counts.livelihood;
}

function adaptBackendPlan(raw: WireObject): PlanResult {
  const planId = readText(raw.plan_id, 'plan_id');
  const scenarioId = readText(raw.scenario_id, 'scenario_id');
  const metrics = readObject(raw.metrics, 'metrics');
  const states = readArray(raw.period_states, 'period_states').map(
    (state) => readObject(state, 'period_state'),
  );
  const schedule = readArray(raw.schedule, 'schedule');
  const sourceRef = `Verified plan ${planId}`;
  const evidence: EvidenceClass = raw.dataset_kind === 'synthetic' ? 'synthetic' : 'assumed';

  function metric(value: number | undefined, unit: string, calculationRule?: string): ProvenanceValue<number> {
    if (value === undefined) return unavailableValue(unit);
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
      return unavailableValue(unit, sourceRef);
    }
    return calculationRule
      ? {
          value, unit, evidence, sourceRef, derivation: 'calculated', calculationRule,
          inputLineage: [{ id: planId, evidence }],
        }
      : { value, unit, evidence, sourceRef, derivation: 'direct' };
  }

  const transitions = new Map<number, PeriodBlockTransition[]>();
  const seen = new Set<string>();
  for (const item of schedule) {
    const row = readObject(item, 'schedule entry');
    const blockId = readText(row.block_id, 'block_id');
    const start = readInteger(row.start_period, 'start_period');
    const completion = readInteger(row.completion_period, 'completion_period', start + 1);
    if (seen.has(blockId)) throw new ApiError('The backend schedule contains a duplicate block.');
    seen.add(blockId);
    transitions.set(start, [...(transitions.get(start) ?? []), { blockId, fromState: 'Existing', toState: 'Active' }]);
    transitions.set(completion, [...(transitions.get(completion) ?? []), { blockId, fromState: 'Active', toState: 'Complete' }]);
  }

  const crewLimit = optionalInteger(raw.max_parallel_crews, 'max_parallel_crews');
  const capacities = states.map((state) => readHousing(state.housing_capacity));
  const initialCapacity = capacities[0];
  const finalCapacity = capacities[capacities.length - 1];
  const horizon = optionalInteger(raw.horizon_periods, 'horizon_periods');
  const periods: PlanResult['phasing']['periods'] = [];
  const ledger: PlanResult['finance']['ledger'] = [];
  for (const [index, state] of states.entries()) {
    const period = readInteger(state.period, 'period');
    if (period !== index) throw new ApiError('The backend period states are not contiguous.');
    const capacity = capacities[index];
    const previous = capacities[Math.max(0, index - 1)];
    const availableCrews = readInteger(state.available_crews, 'available_crews');
    periods.push({
      period,
      transitions: transitions.get(period) ?? [],
      housingDelivered: metric(
        capacity && previous ? housingTotal(capacity) - housingTotal(previous) : undefined,
        'units', 'Cumulative rehabilitation capacity added during the period.',
      ),
      crewAllocated: metric(
        crewLimit === undefined ? undefined : crewLimit - availableCrews,
        'crews', 'Scenario crew limit minus the replayed available crews.',
      ),
    });
    ledger.push({
      period,
      inflow: metric(
        readInteger(state.capital_inflow_inr, 'capital_inflow_inr') +
          readInteger(state.sale_revenue_inr, 'sale_revenue_inr'),
        'INR', 'Capital inflow plus realized sale revenue.',
      ),
      outflow: metric(readInteger(state.construction_expenditure_inr, 'construction_expenditure_inr'), 'INR'),
      netBalance: metric(readInteger(state.cash_balance_inr, 'cash_balance_inr', Number.MIN_SAFE_INTEGER), 'INR'),
    });
  }

  const householdTotal = optionalInteger(metrics.total_modelled_households, 'total_modelled_households');
  const householdsAccountedFor = optionalInteger(metrics.households_accounted_for, 'households_accounted_for');
  return {
    planId, scenarioId,
    jobId: readText(raw.job_id, 'job_id'),
    createdAt: raw.created_at == null ? undefined : readText(raw.created_at, 'created_at'),
    parentPlanId: raw.parent_plan_id == null ? undefined : readText(raw.parent_plan_id, 'parent_plan_id'),
    phasing: {
      horizonPeriods: metric(horizon, 'periods'),
      makespanPeriods: metric(readInteger(metrics.makespan_periods, 'makespan_periods'), 'periods'),
      scheduledBlocks: metric(schedule.length, 'blocks', 'Count of blocks in the verified schedule.'),
      totalHousingDelivered: metric(
        finalCapacity && initialCapacity ? housingTotal(finalCapacity) - housingTotal(initialCapacity) : undefined,
        'units', 'Final rehabilitation capacity less initial starter housing.',
      ),
      periods,
    },
    finance: {
      totalCost: metric(readInteger(metrics.total_cost_inr, 'total_cost_inr'), 'INR'),
      projectedRevenue: metric(
        readInteger(metrics.realized_revenue_within_horizon_inr, 'realized_revenue_within_horizon_inr') +
          readInteger(metrics.pending_revenue_after_horizon_inr, 'pending_revenue_after_horizon_inr'),
        'INR', 'Realized and pending sale revenue.',
      ),
      finalCash: metric(readInteger(metrics.final_cash_balance_inr, 'final_cash_balance_inr', Number.MIN_SAFE_INTEGER), 'INR'),
      netViability: unavailableValue('INR'),
      ledger,
    },
    social: {
      rehabilitationCoverage: metric(
        householdTotal && householdsAccountedFor !== undefined ? 100 * householdsAccountedFor / householdTotal : undefined,
        '%', 'Modelled households accounted for divided by total modelled households.',
      ),
      livelihoodUnits: metric(
        finalCapacity && initialCapacity ? finalCapacity.livelihood - initialCapacity.livelihood : undefined,
        'units', 'Final livelihood capacity less initial starter capacity.',
      ),
      accessibleUnits: metric(
        finalCapacity && initialCapacity ? finalCapacity.accessible - initialCapacity.accessible : undefined,
        'units', 'Final accessible capacity less initial starter capacity.',
      ),
    },
    infrastructure: {
      waterDemand: unavailableValue(),
      sanitationCapacity: unavailableValue(),
      openSpaceRatio: unavailableValue(),
    },
  };
}

function adaptBackendVerification(raw: WireObject): VerificationReport {
  const planId = readText(raw.plan_id, 'plan_id');
  const verdict = raw.verdict;
  if (verdict !== 'ACCEPTED' && verdict !== 'REJECTED') {
    throw new ApiError('Invalid independent verification verdict.');
  }
  const checks = readArray(raw.checks, 'checks').map((entry) => {
    const check = readObject(entry, 'verification check');
    const checkId = readText(check.check_id, 'check_id');
    if (typeof check.passed !== 'boolean') throw new ApiError('Invalid verification check outcome.');
    return {
      checkId,
      name: checkId.replaceAll('_', ' '),
      passed: check.passed,
      message: typeof check.explanation === 'string' ? check.explanation :
        typeof check.message === 'string' ? check.message : undefined,
    };
  });
  if (!checks.length || (verdict === 'ACCEPTED') !== checks.every((check) => check.passed)) {
    throw new ApiError('The verification verdict disagrees with its checks.');
  }
  return { reportId: planId, planId, status: verdict === 'ACCEPTED' ? 'verified' : 'not-verified', checks };
}

export function adaptJob(raw: unknown, scenarioId: string): OptimizationJob {
  if (typeof scenarioId !== 'string' || scenarioId.trim().length === 0) {
    throw new ApiError('A valid scenarioId is required to adapt a job.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError('Malformed job payload.');
  }

  const obj = raw as Record<string, unknown>;
  const job: OptimizationJob = {
    jobId: obj.job_id as string,
    scenarioId,
    status: obj.status as JobStatus,
    solverOutcome:
      obj.solver_status === undefined ? null : (obj.solver_status as string | null),
    planId: obj.plan_id === undefined ? null : (obj.plan_id as string | null),
    error: obj.error === undefined ? null : (obj.error as string | null),
  };

  const validation = validateOptimizationJob(job);
  if (!validation.valid) {
    throw new ApiError(`Invalid job payload: ${validation.errors.join(' ')}`);
  }
  return job;
}

export function adaptPlanResult(raw: unknown): PlanResult {
  const plan = isObject(raw) && 'plan_id' in raw ? adaptBackendPlan(raw) : raw;
  const validate = validatePlanResult as (val: unknown) => {
    valid: boolean;
    errors: string[];
  };
  const validation = validate(plan);
  if (!validation.valid) {
    throw new ApiError(`Invalid plan payload: ${validation.errors.join(' ')}`);
  }
  return plan as PlanResult;
}

export function adaptVerificationReport(raw: unknown): VerificationReport {
  const report = isObject(raw) && 'plan_id' in raw ? adaptBackendVerification(raw) : raw;
  const validate = validateVerificationReport as (val: unknown) => {
    valid: boolean;
    errors: string[];
  };
  const validation = validate(report);
  if (!validation.valid) {
    throw new ApiError(
      `Invalid verification payload: ${validation.errors.join(' ')}`
    );
  }
  return report as VerificationReport;
}
