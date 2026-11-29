import type {
  OptimizationJob,
  PlanResult,
  VerificationReport,
} from '../domain/planning';
import {
  adaptJob,
  adaptPlanResult,
  adaptVerificationReport,
} from './adapters';
import { api, ApiError } from './api';

export const planningService = {
  async startOptimization(
    scenarioId: string,
    payload: unknown
  ): Promise<OptimizationJob> {
    const raw = await api.optimize(payload);
    return adaptJob(raw, scenarioId);
  },

  async getJob(jobId: string, scenarioId: string): Promise<OptimizationJob> {
    const raw = await api.job(jobId);
    return adaptJob(raw, scenarioId);
  },

  async getPlan(planId: string): Promise<PlanResult> {
    const plan = adaptPlanResult(await api.plan(planId));
    if (plan.planId !== planId) throw new ApiError('The backend returned a different plan.');
    return plan;
  },

  async getVerification(planId: string): Promise<VerificationReport> {
    const report = adaptVerificationReport(await api.verification(planId));
    if (report.planId !== planId) throw new ApiError('Verification belongs to a different plan.');
    return report;
  },

  async startReplan(
    planId: string,
    scenarioId: string,
    payload: unknown
  ): Promise<OptimizationJob> {
    const raw = await api.replan(planId, payload);
    return adaptJob(raw, scenarioId);
  },
};
