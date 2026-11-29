import { describe, expect, it } from 'vitest';
import {
  formatFinanceMetric,
  formatLedgerRows,
  formatProvenanceMetadata,
  mapEvidenceToBadge,
} from '../components/finance/financePresentation';
import type { PeriodCashFlow } from '../domain/planning';
import { unavailableValue, type EvidenceClass } from '../domain/provenance';

describe('M3.3 financePresentation helpers', () => {
  it('formats source-backed, assumed, synthetic, zero, negative, and decimal values without rounding or invented units', () => {
    const src = formatFinanceMetric({
      value: 1250000.75,
      evidence: 'source-backed',
      derivation: 'direct',
      unit: 'INR',
    });
    expect(src.displayValue).toBe('1250000.75');
    expect(src.unit).toBe('INR');
    expect(src.isUnavailable).toBe(false);
    expect(src.badge).toEqual({ kind: 'source-derived', label: 'Source-backed' });

    const precise = formatFinanceMetric({
      value: 1.23456789,
      evidence: 'source-backed',
      derivation: 'direct',
    });
    expect(precise.displayValue).toBe('1.23456789');
    expect(precise.unit).toBeUndefined();

    const zero = formatFinanceMetric({
      value: 0,
      evidence: 'assumed',
      derivation: 'direct',
    });
    expect(zero.displayValue).toBe('0');
    expect(zero.unit).toBeUndefined();
    expect(zero.isUnavailable).toBe(false);
    expect(zero.badge).toEqual({ kind: 'estimated', label: 'Assumed' });

    const negative = formatFinanceMetric({
      value: -42.5,
      evidence: 'synthetic',
      derivation: 'direct',
    });
    expect(negative.displayValue).toBe('-42.5');
    expect(negative.badge).toEqual({ kind: 'synthetic', label: 'Synthetic' });

    const unavail = formatFinanceMetric(unavailableValue('INR'));
    expect(unavail.displayValue).toBe('—');
    expect(unavail.isUnavailable).toBe(true);
    expect(unavail.badge).toEqual({ kind: 'unavailable', label: 'Unavailable' });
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

  it('formats optional provenance metadata without fabricating missing fields', () => {
    const lines = formatProvenanceMetadata({
      value: 500,
      evidence: 'synthetic',
      derivation: 'calculated',
      calculationRule: 'revenue - cost',
      sourceRef: 'test-fixture',
      assumptions: ['Test-only assumption'],
      inputLineage: [
        { id: 'rev-1', evidence: 'synthetic' },
        { id: 'cost-1', evidence: 'source-backed' },
      ],
    });
    expect(lines).toEqual([
      'Calculated: revenue - cost',
      'Source: test-fixture',
      'Assumptions: Test-only assumption',
      'Lineage: rev-1 (synthetic), cost-1 (source-backed)',
    ]);

    expect(
      formatProvenanceMetadata({
        value: 10,
        evidence: 'source-backed',
        derivation: 'direct',
      })
    ).toEqual(['Derivation: direct']);
  });

  it('presents PeriodCashFlow rows in original order with independent cells and no derived totals', () => {
    expect(formatLedgerRows([])).toEqual([]);
    expect(formatLedgerRows(null)).toEqual([]);

    // Explicitly test-only fixture rows (including duplicate period and independent units)
    const testRows: PeriodCashFlow[] = [
      {
        period: 2,
        inflow: { value: 0, evidence: 'source-backed', derivation: 'direct', unit: 'INR' },
        outflow: { value: 100, evidence: 'assumed', derivation: 'direct' },
        netBalance: unavailableValue(),
      },
      {
        period: 2,
        inflow: { value: 50, evidence: 'synthetic', derivation: 'direct', unit: 'USD' },
        outflow: unavailableValue(),
        netBalance: { value: 50, evidence: 'synthetic', derivation: 'direct' },
      },
    ];

    const formatted = formatLedgerRows(testRows);
    expect(formatted).toHaveLength(2);
    expect(formatted[0].periodLabel).toBe('Period 2');
    expect(formatted[1].periodLabel).toBe('Period 2');
    expect(formatted[0].inflow.displayValue).toBe('0');
    expect(formatted[0].inflow.unit).toBe('INR');
    expect(formatted[0].outflow.unit).toBeUndefined();
    expect(formatted[0].netBalance.displayValue).toBe('—');
    expect(formatted[1].inflow.unit).toBe('USD');
  });
});
