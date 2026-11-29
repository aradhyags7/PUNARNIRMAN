import type { PlanResult } from './planning';
import { resolveCalculatedEvidence, unavailableValue, type ProvenanceValue } from './provenance';

export interface PlanComparison {
  comparisonId: string;
  baselinePlanId: string;
  alternativePlanId: string;
  deltas: Record<string, ProvenanceValue<number>>;
}

export function compareReplan(original: PlanResult, revised: PlanResult): PlanComparison | null {
  if (revised.parentPlanId !== original.planId || original.scenarioId !== revised.scenarioId) {
    return null;
  }
  function delta(
    base: ProvenanceValue<number> | undefined,
    alternative: ProvenanceValue<number> | undefined,
  ): ProvenanceValue<number> {
    const unit = alternative?.unit ?? base?.unit;
    if (base?.value == null || alternative?.value == null || base.unit !== alternative.unit) {
      return unavailableValue(unit);
    }
    const value = alternative.value - base.value;
    const inputLineage = [
      { id: original.planId, evidence: base.evidence },
      { id: revised.planId, evidence: alternative.evidence },
    ];
    const evidence = resolveCalculatedEvidence(inputLineage);
    if (evidence === 'unavailable' || !Number.isSafeInteger(value)) return unavailableValue(unit);
    return {
      value, unit, evidence, derivation: 'calculated',
      calculationRule: 'Revised plan value minus original plan value.',
      inputLineage,
    };
  }
  return {
    comparisonId: revised.planId,
    baselinePlanId: original.planId,
    alternativePlanId: revised.planId,
    deltas: {
      construction_cost: delta(original.finance.totalCost, revised.finance.totalCost),
      final_cash: delta(original.finance.finalCash, revised.finance.finalCash),
      completion: delta(original.phasing.makespanPeriods, revised.phasing.makespanPeriods),
    },
  };
}
