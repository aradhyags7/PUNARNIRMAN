import type { ProvenanceValue } from './provenance';

export interface PlanComparison {
  comparisonId: string;
  baselinePlanId: string;
  alternativePlanId: string;
  deltas: Record<string, ProvenanceValue<number>>;
}
