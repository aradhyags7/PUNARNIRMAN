export type EvidenceClass =
  | 'source-backed'
  | 'assumed'
  | 'synthetic'
  | 'unavailable';

export type DerivationType = 'direct' | 'calculated';

export interface LineageRef {
  id: string;
  evidence: EvidenceClass;
}

export interface ProvenanceValue<T> {
  value: T | null;
  evidence: EvidenceClass;
  derivation: DerivationType;
  unit?: string;
  calculationRule?: string;
  sourceRef?: string;
  assumptions?: string[];
  inputLineage?: LineageRef[];
}

export function unavailableValue<T>(
  unit?: string,
  sourceRef?: string
): ProvenanceValue<T> {
  return {
    value: null,
    evidence: 'unavailable',
    derivation: 'direct',
    ...(unit !== undefined ? { unit } : {}),
    ...(sourceRef !== undefined ? { sourceRef } : {}),
  };
}

/**
 * Resolves the evidence class for a calculated value from its upstream lineage.
 * Any synthetic input taints the derived output as 'synthetic'.
 */
export function resolveCalculatedEvidence(
  lineage: LineageRef[]
): EvidenceClass {
  if (lineage.length === 0) return 'unavailable';
  if (lineage.some((ref) => ref.evidence === 'unavailable')) return 'unavailable';
  if (lineage.some((ref) => ref.evidence === 'synthetic')) return 'synthetic';
  if (lineage.some((ref) => ref.evidence === 'assumed')) return 'assumed';
  return 'source-backed';
}
