import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanResult, VerificationReport } from '../domain/planning';
import { unavailableValue } from '../domain/provenance';
import {
  adaptJob,
  adaptPlanResult,
  adaptVerificationReport,
} from '../services/adapters';
import { ApiError, api } from '../services/api';
import { planningService } from '../services/planningService';

// Explicitly labelled test fixtures (not real backend responses)
const TEST_PLAN_FIXTURE: PlanResult = {
  planId: 'test-plan-1',
  scenarioId: 'test-scen-1',
  jobId: 'test-job-1',
  createdAt: '2026-11-29T00:00:00Z',
  phasing: {
    horizonPeriods: { value: 6, evidence: 'synthetic', derivation: 'direct' },
    scheduledBlocks: unavailableValue(),
    totalHousingDelivered: unavailableValue(),
    periods: [],
  },
  finance: {
    totalCost: unavailableValue(),
    projectedRevenue: unavailableValue(),
    netViability: unavailableValue(),
    ledger: [],
  },
  social: {
    rehabilitationCoverage: unavailableValue(),
    livelihoodUnits: unavailableValue(),
    accessibleUnits: unavailableValue(),
  },
  infrastructure: {
    waterDemand: unavailableValue(),
    sanitationCapacity: unavailableValue(),
    openSpaceRatio: unavailableValue(),
  },
};

const TEST_VERIFICATION_FIXTURE: VerificationReport = {
  reportId: 'test-ver-1',
  planId: 'test-plan-1',
  status: 'not-verified',
  checks: [{ checkId: 'chk-1', name: 'Test check', passed: false }],
};

describe('M3.2 adapters and planningService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps a valid API Job and preserves solver_status, plan_id, and error', () => {
    const job = adaptJob(
      {
        job_id: 'j-1',
        status: 'SUCCEEDED',
        solver_status: 'OPTIMAL',
        plan_id: 'p-1',
        error: null,
      },
      'scen-1'
    );
    expect(job).toEqual({
      jobId: 'j-1',
      scenarioId: 'scen-1',
      status: 'SUCCEEDED',
      solverOutcome: 'OPTIMAL',
      planId: 'p-1',
      error: null,
    });
  });

  it('normalizes missing optional Job fields to null', () => {
    const job = adaptJob({ job_id: 'j-2', status: 'QUEUED' }, 'scen-1');
    expect(job.solverOutcome).toBeNull();
    expect(job.planId).toBeNull();
    expect(job.error).toBeNull();
  });

  it('rejects invalid job status, malformed payload, and missing scenarioId with ApiError', () => {
    expect(() =>
      adaptJob({ job_id: 'j-1', status: 'UNKNOWN' }, 'scen-1')
    ).toThrow(ApiError);
    expect(() => adaptJob(null, 'scen-1')).toThrow(ApiError);
    expect(() =>
      adaptJob({ job_id: 'j-1', status: 'QUEUED' }, '')
    ).toThrow(ApiError);
  });

  it('validates PlanResult and VerificationReport independently and preserves provenance', () => {
    const plan = adaptPlanResult(TEST_PLAN_FIXTURE);
    const report = adaptVerificationReport(TEST_VERIFICATION_FIXTURE);

    expect(plan.phasing.horizonPeriods.evidence).toBe('synthetic');
    expect(plan.finance.totalCost.value).toBeNull();
    expect(plan.finance.totalCost.evidence).toBe('unavailable');
    expect(report.status).toBe('not-verified');

    expect(() => adaptPlanResult({ planId: 'only-id' })).toThrow(ApiError);
    expect(() => adaptVerificationReport({ reportId: 'r1' })).toThrow(ApiError);
  });

  it('preserves ApiError from underlying api calls in planningService', async () => {
    vi.spyOn(api, 'job').mockRejectedValue(new ApiError('Job not found', 404));
    await expect(planningService.getJob('missing', 'scen-1')).rejects.toThrow(
      'Job not found'
    );

    vi.spyOn(api, 'plan').mockResolvedValue(TEST_PLAN_FIXTURE);
    const loadedPlan = await planningService.getPlan('test-plan-1');
    expect(loadedPlan.planId).toBe('test-plan-1');

    vi.spyOn(api, 'verification').mockResolvedValue(TEST_VERIFICATION_FIXTURE);
    const loadedReport = await planningService.getVerification('test-plan-1');
    expect(loadedReport.planId).toBe('test-plan-1');
  });

  it('delegates startOptimization and startReplan to api and passes caller scenarioId', async () => {
    const optSpy = vi
      .spyOn(api, 'optimize')
      .mockResolvedValue({ job_id: 'j-opt', status: 'QUEUED' });
    const optJob = await planningService.startOptimization('scen-opt', {
      preset: 'balanced',
    });
    expect(optSpy).toHaveBeenCalledWith({ preset: 'balanced' });
    expect(optJob.scenarioId).toBe('scen-opt');
    expect(optJob.jobId).toBe('j-opt');

    const replanSpy = vi
      .spyOn(api, 'replan')
      .mockResolvedValue({ job_id: 'j-rep', status: 'RUNNING' });
    const repJob = await planningService.startReplan('p-1', 'scen-rep', {
      shock: true,
    });
    expect(replanSpy).toHaveBeenCalledWith('p-1', { shock: true });
    expect(repJob.scenarioId).toBe('scen-rep');
    expect(repJob.jobId).toBe('j-rep');
  });

  it('rejects whitespace-only scenarioId, wrong optional job field types, and malformed API jobs', async () => {
    expect(() =>
      adaptJob({ job_id: 'j-1', status: 'QUEUED' }, '   ')
    ).toThrow(ApiError);
    expect(() =>
      adaptJob(
        { job_id: 'j-1', status: 'SUCCEEDED', solver_status: 123 },
        'scen-1'
      )
    ).toThrow(ApiError);
    expect(() =>
      adaptJob({ job_id: 'j-1', status: 'SUCCEEDED', plan_id: {} }, 'scen-1')
    ).toThrow(ApiError);
    expect(() =>
      adaptJob({ job_id: 'j-1', status: 'FAILED', error: [] }, 'scen-1')
    ).toThrow(ApiError);

    vi.spyOn(api, 'job').mockResolvedValue({ invalid: true } as never);
    await expect(planningService.getJob('j-1', 'scen-1')).rejects.toThrow(
      ApiError
    );

    vi.spyOn(api, 'optimize').mockRejectedValue(
      new ApiError('Service unavailable', 503)
    );
    await expect(
      planningService.startOptimization('scen-1', {})
    ).rejects.toThrow('Service unavailable');
  });
});
