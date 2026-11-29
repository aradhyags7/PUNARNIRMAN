import type { ProvenanceValue } from './provenance';

export interface StudyAreaContext {
  id: string;
  name: string;
  boundaryAssetUrl: string;
  blockCount: ProvenanceValue<number>;
  buildingCount: ProvenanceValue<number>;
}

export type OptimizationObjective = 'balanced' | 'cost' | 'time';

export interface ScenarioInput {
  scenarioId: string;
  name: string;
  objective: OptimizationObjective;
  parameters: Record<string, ProvenanceValue<number | string | boolean>>;
}

export type JobExecutionStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface OptimizationJob {
  jobId: string;
  scenarioId: string;
  status: JobExecutionStatus;
  solverOutcome: string | null;
  planId: string | null;
  error: string | null;
  progress?: ProvenanceValue<number>;
}

export interface PeriodBlockTransition {
  blockId: string;
  fromState: string;
  toState: string;
}

export interface PeriodSchedule {
  period: number;
  label?: string;
  transitions: PeriodBlockTransition[];
  housingDelivered: ProvenanceValue<number>;
  crewAllocated: ProvenanceValue<number>;
}

export interface PhasingSchedule {
  horizonPeriods: ProvenanceValue<number>;
  scheduledBlocks: ProvenanceValue<number>;
  totalHousingDelivered: ProvenanceValue<number>;
  periods: PeriodSchedule[];
  makespanPeriods?: ProvenanceValue<number>;
}

export interface PeriodCashFlow {
  period: number;
  inflow: ProvenanceValue<number>;
  outflow: ProvenanceValue<number>;
  netBalance: ProvenanceValue<number>;
}

export interface FinancialSummary {
  totalCost: ProvenanceValue<number>;
  projectedRevenue: ProvenanceValue<number>;
  netViability: ProvenanceValue<number>;
  ledger: PeriodCashFlow[];
  finalCash?: ProvenanceValue<number>;
}

export interface SocialImpactSummary {
  rehabilitationCoverage: ProvenanceValue<number>;
  livelihoodUnits: ProvenanceValue<number>;
  accessibleUnits: ProvenanceValue<number>;
}

export interface InfrastructureSummary {
  waterDemand: ProvenanceValue<number>;
  sanitationCapacity: ProvenanceValue<number>;
  openSpaceRatio: ProvenanceValue<number>;
}

/**
 * Frontend-owned plan output. Deliberately independent of VerificationReport.
 */
export interface PlanResult {
  planId: string;
  scenarioId: string;
  jobId?: string;
  createdAt?: string;
  parentPlanId?: string;
  phasing: PhasingSchedule;
  finance: FinancialSummary;
  social: SocialImpactSummary;
  infrastructure: InfrastructureSummary;
}

export type VerificationStatus = 'verified' | 'not-verified' | 'unavailable';

export interface VerificationCheck {
  checkId: string;
  name: string;
  passed: boolean;
  message?: string;
}

/**
 * Independent verification report referencing a PlanResult by planId.
 */
export interface VerificationReport {
  reportId: string;
  planId: string;
  status: VerificationStatus;
  checks: VerificationCheck[];
  verifiedAt?: string;
}
