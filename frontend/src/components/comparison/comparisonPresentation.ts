import type { PlanComparison } from '../../domain/comparison';
import type { EvidenceClass, ProvenanceValue } from '../../domain/provenance';
import type { ProvenanceKind } from '../common/ProvenanceBadge';

export interface BadgeMapping {
  kind: ProvenanceKind;
  label: string;
}

export interface FormattedComparisonMetric {
  displayValue: string;
  unit?: string;
  isUnavailable: boolean;
  evidence: EvidenceClass;
  badge: BadgeMapping;
  metadataLines: string[];
}

export interface FormattedComparisonDeltaRow {
  metricKey: string;
  metric: FormattedComparisonMetric;
}

const EVIDENCE_BADGE_MAP: Record<EvidenceClass, BadgeMapping> = {
  'source-backed': { kind: 'source-derived', label: 'Source-backed' },
  assumed: { kind: 'estimated', label: 'Assumed' },
  synthetic: { kind: 'synthetic', label: 'Synthetic' },
  unavailable: { kind: 'unavailable', label: 'Unavailable' },
};
const numberFormat = new Intl.NumberFormat('en-IN');

export function mapEvidenceToBadge(evidence: EvidenceClass): BadgeMapping {
  return EVIDENCE_BADGE_MAP[evidence];
}

export function formatProvenanceMetadata<T>(
  pv: ProvenanceValue<T>
): string[] {
  const lines: string[] = [];

  if (pv.derivation === 'calculated') {
    lines.push(
      pv.calculationRule && pv.calculationRule.trim().length > 0
        ? `Calculated: ${pv.calculationRule.trim()}`
        : 'Derivation: calculated'
    );
  } else if (pv.derivation === 'direct') {
    lines.push('Derivation: direct');
  }

  if (pv.sourceRef && pv.sourceRef.trim().length > 0) {
    lines.push(`Source: ${pv.sourceRef.trim()}`);
  }

  if (pv.assumptions && pv.assumptions.length > 0) {
    const clean = pv.assumptions
      .map((a) => a.trim())
      .filter((a) => a.length > 0);
    if (clean.length > 0) {
      lines.push(`Assumptions: ${clean.join('; ')}`);
    }
  }

  if (pv.inputLineage && pv.inputLineage.length > 0) {
    const refs = pv.inputLineage.map((ref) => `${ref.id} (${ref.evidence})`);
    lines.push(`Lineage: ${refs.join(', ')}`);
  }

  return lines;
}

export function formatComparisonMetric(
  pv: ProvenanceValue<number> | undefined | null
): FormattedComparisonMetric {
  if (
    !pv ||
    pv.evidence === 'unavailable' ||
    pv.value === null ||
    !Number.isFinite(pv.value)
  ) {
    return {
      displayValue: '—',
      isUnavailable: true,
      evidence: 'unavailable',
      badge: mapEvidenceToBadge('unavailable'),
      metadataLines: pv ? formatProvenanceMetadata(pv) : [],
    };
  }

  const trimmedUnit =
    typeof pv.unit === 'string' && pv.unit.trim().length > 0
      ? pv.unit.trim()
      : undefined;

  return {
    displayValue: Number.isSafeInteger(pv.value) ? numberFormat.format(pv.value) : String(pv.value),
    ...(trimmedUnit !== undefined ? { unit: trimmedUnit } : {}),
    isUnavailable: false,
    evidence: pv.evidence,
    badge: mapEvidenceToBadge(pv.evidence),
    metadataLines: formatProvenanceMetadata(pv),
  };
}

export function formatComparisonDeltas(
  comparison: PlanComparison | undefined | null
): FormattedComparisonDeltaRow[] {
  if (!comparison || !comparison.deltas) return [];
  return Object.entries(comparison.deltas).map(([metricKey, pv]) => ({
    metricKey,
    metric: formatComparisonMetric(pv),
  }));
}
