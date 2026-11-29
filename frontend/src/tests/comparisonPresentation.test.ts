import { describe, expect, it } from 'vitest';
import {
  formatComparisonDeltas,
  formatComparisonMetric,
  formatProvenanceMetadata,
  mapEvidenceToBadge,
} from '../components/comparison/comparisonPresentation';
import type { PlanComparison } from '../domain/comparison';
import { unavailableValue, type EvidenceClass } from '../domain/provenance';

describe('M3.5 comparisonPresentation helpers', () => {
  it('formats exact numeric values (zero, negative, high-precision) and unavailable values', () => {
    const precise = formatComparisonMetric({
      value: 1.23456789,
      evidence: 'source-backed',
      derivation: 'direct',
      unit: 'INR',
    });
    expect(precise.displayValue).toBe('1.23456789');
    expect(precise.unit).toBe('INR');
    expect(precise.isUnavailable).toBe(false);

    expect(
      formatComparisonMetric({
        value: 0,
        evidence: 'assumed',
        derivation: 'direct',
      }).displayValue
    ).toBe('0');

    expect(
      formatComparisonMetric({
        value: -42.5,
        evidence: 'synthetic',
        derivation: 'direct',
      }).displayValue
    ).toBe('-42.5');

    const unavail = formatComparisonMetric(unavailableValue('INR'));
    expect(unavail.displayValue).toBe('—');
    expect(unavail.isUnavailable).toBe(true);
    expect(formatComparisonMetric(null).displayValue).toBe('—');
  });

  it('exhaustively maps all four EvidenceClass values', () => {
    const cases: Array<[EvidenceClass, string, string]> = [
      ['source-backed', 'source-derived', 'Source-backed'],
      ['assumed', 'estimated', 'Assumed'],
      ['synthetic', 'synthetic', 'Synthetic'],
      ['unavailable', 'unavailable', 'Unavailable'],
    ];
    for (const [evidence, kind, label] of cases) {
      expect(mapEvidenceToBadge(evidence)).toEqual({ kind, label });
    }
  });

  it('formats direct and calculated provenance metadata', () => {
    expect(
      formatProvenanceMetadata({
        value: 10,
        evidence: 'source-backed',
        derivation: 'direct',
      })
    ).toEqual(['Derivation: direct']);

    expect(
      formatProvenanceMetadata({
        value: 50,
        evidence: 'synthetic',
        derivation: 'calculated',
        calculationRule: 'alt - base',
        sourceRef: 'test-fixture',
        assumptions: ['Test assumption'],
        inputLineage: [
          { id: 'plan-1', evidence: 'synthetic' },
          { id: 'plan-2', evidence: 'source-backed' },
        ],
      })
    ).toEqual([
      'Calculated: alt - base',
      'Source: test-fixture',
      'Assumptions: Test assumption',
      'Lineage: plan-1 (synthetic), plan-2 (source-backed)',
    ]);
  });

  it('preserves delta insertion order, independent provenance, and does not mutate input', () => {
    expect(formatComparisonDeltas(null)).toEqual([]);
    expect(
      formatComparisonDeltas({
        comparisonId: 'c0',
        baselinePlanId: 'p1',
        alternativePlanId: 'p2',
        deltas: {},
      })
    ).toEqual([]);

    const testComparison: PlanComparison = {
      comparisonId: 'cmp-1',
      baselinePlanId: 'plan-base',
      alternativePlanId: 'plan-alt',
      deltas: {
        secondKeyFirst: {
          value: -10,
          evidence: 'assumed',
          derivation: 'calculated',
          calculationRule: 'alt - base',
          unit: 'periods',
          inputLineage: [
            { id: 'plan-base', evidence: 'assumed' },
            { id: 'plan-alt', evidence: 'assumed' },
          ],
        },
        firstKeySecond: unavailableValue(),
      },
    };
    const snapshot = JSON.stringify(testComparison);

    const rows = formatComparisonDeltas(testComparison);
    expect(rows.map((r) => r.metricKey)).toEqual([
      'secondKeyFirst',
      'firstKeySecond',
    ]);
    expect(rows[0].metric.displayValue).toBe('-10');
    expect(rows[0].metric.unit).toBe('periods');
    expect(rows[0].metric.badge).toEqual({ kind: 'estimated', label: 'Assumed' });
    expect(rows[1].metric.displayValue).toBe('—');
    expect(rows[1].metric.badge).toEqual({
      kind: 'unavailable',
      label: 'Unavailable',
    });
    expect(JSON.stringify(testComparison)).toBe(snapshot);
  });
});
