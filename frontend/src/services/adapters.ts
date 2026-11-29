import type {
  OptimizationJob,
  PlanResult,
  VerificationReport,
} from '../domain/planning';
import {
  validateOptimizationJob,
  validatePlanResult,
  validateVerificationReport,
} from '../domain/validation';
import { ApiError, type JobStatus } from './api';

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
  const validate = validatePlanResult as (val: unknown) => {
    valid: boolean;
    errors: string[];
  };
  const validation = validate(raw);
  if (!validation.valid) {
    throw new ApiError(`Invalid plan payload: ${validation.errors.join(' ')}`);
  }
  return raw as PlanResult;
}

export function adaptVerificationReport(raw: unknown): VerificationReport {
  const validate = validateVerificationReport as (val: unknown) => {
    valid: boolean;
    errors: string[];
  };
  const validation = validate(raw);
  if (!validation.valid) {
    throw new ApiError(
      `Invalid verification payload: ${validation.errors.join(' ')}`
    );
  }
  return raw as VerificationReport;
}
