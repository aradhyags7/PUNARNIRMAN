import { describe, expect, it } from 'vitest';
import {
  formatProvenanceMetadata,
  formatSocialMetric,
  mapEvidenceToBadge,
} from '../components/social/socialPresentation';
import { unavailableValue, type EvidenceClass } from '../domain/provenance';

describe('M3.4 socialPresentation helpers', () => {
  it('formats source-backed, assumed, synthetic, zero, negative, and decimal values without rounding or invented units', () => {
    const src = formatSocialMetric({
      value: 94.25,
      evidence: 'source-backed',
      derivation: 'direct',
      unit: '%',
    });
    expect(src.displayValue).toBe('94.25');
    expect(src.unit).toBe('%');
    expect(src.isUnavailable).toBe(false);
    expect(src.badge).toEqual({ kind: 'source-derived', label: 'Source-backed' });

    const precise = formatSocialMetric({
      value: 0.123456,
      evidence: 'assumed',
      derivation: 'direct',
    });
    expect(precise.displayValue).toBe('0.123456');
    expect(precise.unit).toBeUndefined();
    expect(precise.badge).toEqual({ kind: 'estimated', label: 'Assumed' });

    const zero = formatSocialMetric({
      value: 0,
      evidence: 'synthetic',
      derivation: 'direct',
    });
    expect(zero.displayValue).toBe('0');
    expect(zero.isUnavailable).toBe(false);

    const negative = formatSocialMetric({
      value: -5.5,
      evidence: 'synthetic',
      derivation: 'direct',
    });
    expect(negative.displayValue).toBe('-5.5');

    const unavail = formatSocialMetric(unavailableValue('units'));
    expect(unavail.displayValue).toBe('—');
    expect(unavail.isUnavailable).toBe(true);
    expect(unavail.badge).toEqual({ kind: 'unavailable', label: 'Unavailable' });

    expect(formatSocialMetric(null).displayValue).toBe('—');
    expect(formatSocialMetric(undefined).displayValue).toBe('—');
  });

  it('exhaustively maps all four EvidenceClass values to ProvenanceBadge kind and explicit label', () => {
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

  it('formats direct and calculated provenance metadata without fabricating missing fields', () => {
    expect(
      formatProvenanceMetadata({
        value: 10,
        evidence: 'source-backed',
        derivation: 'direct',
      })
    ).toEqual(['Derivation: direct']);

    expect(
      formatProvenanceMetadata({
        value: 500,
        evidence: 'synthetic',
        derivation: 'calculated',
        calculationRule: 'units / households',
        sourceRef: 'test-fixture',
        assumptions: ['Test-only assumption'],
        inputLineage: [{ id: 'hh-1', evidence: 'synthetic' }],
      })
    ).toEqual([
      'Calculated: units / households',
      'Source: test-fixture',
      'Assumptions: Test-only assumption',
      'Lineage: hh-1 (synthetic)',
    ]);
  });
});
