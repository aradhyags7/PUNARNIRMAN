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
import { api } from './api';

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
    const raw = await api.plan(planId);
    return adaptPlanResult(raw);
  },

  async getVerification(planId: string): Promise<VerificationReport> {
    const raw = await api.verification(planId);
    return adaptVerificationReport(raw);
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
