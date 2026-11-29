import { describe, expect, it } from 'vitest';
import {
  formatPhasingMetric,
  formatPhasingPeriods,
  formatPhasingSummary,
  formatPhasingTransitions,
  formatProvenanceMetadata,
  mapEvidenceToBadge,
} from '../components/phasing/phasingPresentation';
import type { PlanResult } from '../domain/planning';
import { unavailableValue, type EvidenceClass } from '../domain/provenance';

function makePlanResult(overrides?: Partial<PlanResult['phasing']>): PlanResult {
  return {
    planId: 'plan-1',
    scenarioId: 'scen-1',
    jobId: 'job-1',
    createdAt: '2026-11-29T00:00:00Z',
    phasing: {
      horizonPeriods: {
        value: 8,
        evidence: 'source-backed',
        derivation: 'direct',
        unit: 'periods',
      },
      scheduledBlocks: {
        value: 12,
        evidence: 'assumed',
        derivation: 'direct',
      },
      totalHousingDelivered: {
        value: 450,
        evidence: 'calculated' as unknown as EvidenceClass,
        derivation: 'calculated',
      },
      periods: [],
      ...overrides,
    },
    finance: {
      totalCost: unavailableValue(),
      projectedRevenue: unavailableValue(),
      netViability: unavailableValue(),
      ledger: [],
    },
    social: {
      rehabilitationCoverage: unavailableValue(),
      livelihoodUnits: unavailableValue(),
      accessibleUnits: unavailableValue(),
    },
    infrastructure: {
      waterDemand: unavailableValue(),
      sanitationCapacity: unavailableValue(),
      openSpaceRatio: unavailableValue(),
    },
  };
}

describe('M3.7 phasingPresentation helpers', () => {
  it('formats exact numeric values and unavailable values', () => {
    const precise = formatPhasingMetric({
      value: 1.23456789,
      evidence: 'source-backed',
      derivation: 'direct',
      unit: ' units ',
    });
    expect(precise.displayValue).toBe('1.23456789');
    expect(precise.unit).toBe('units');
    expect(precise.isUnavailable).toBe(false);

    expect(
      formatPhasingMetric({
        value: 0,
        evidence: 'assumed',
        derivation: 'direct',
      }).displayValue
    ).toBe('0');

    expect(
      formatPhasingMetric({
        value: -42.5,
        evidence: 'synthetic',
        derivation: 'direct',
      }).displayValue
    ).toBe('-42.5');

    const unavail = formatPhasingMetric(unavailableValue('periods'));
    expect(unavail.displayValue).toBe('—');
    expect(unavail.isUnavailable).toBe(true);
    expect(formatPhasingMetric(null).displayValue).toBe('—');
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
        calculationRule: 'sum(periods)',
        sourceRef: 'test-fixture',
        assumptions: ['Test assumption'],
        inputLineage: [{ id: 'p-1', evidence: 'assumed' }],
      })
    ).toEqual([
      'Calculated: sum(periods)',
      'Source: test-fixture',
      'Assumptions: Test assumption',
      'Lineage: p-1 (assumed)',
    ]);
  });

  it('formats summary, ordered periods, and flattened transitions without mutating input', () => {
    const emptySummary = formatPhasingSummary(null);
    expect(emptySummary.horizonPeriods.displayValue).toBe('—');
    expect(emptySummary.scheduledBlocks.displayValue).toBe('—');
    expect(emptySummary.totalHousingDelivered.displayValue).toBe('—');
    expect(formatPhasingPeriods(null)).toEqual([]);
    expect(formatPhasingTransitions(null)).toEqual([]);

    const plan = makePlanResult({
      totalHousingDelivered: {
        value: 150,
        evidence: 'synthetic',
        derivation: 'calculated',
        calculationRule: 'sum(housingDelivered)',
        unit: 'units',
      },
      periods: [
        {
          period: 2,
          label: 'P2',
          transitions: [
            { blockId: 'B2', fromState: 'cleared', toState: 'construction' },
          ],
          housingDelivered: {
            value: 100,
            evidence: 'assumed',
            derivation: 'direct',
            unit: 'units',
          },
          crewAllocated: {
            value: 3,
            evidence: 'source-backed',
            derivation: 'direct',
            unit: 'crews',
          },
        },
        {
          period: 1,
          transitions: [
            { blockId: 'B1', fromState: 'existing', toState: 'cleared' },
            { blockId: 'B3', fromState: 'existing', toState: 'staging' },
          ],
          housingDelivered: unavailableValue('units'),
          crewAllocated: {
            value: 2,
            evidence: 'synthetic',
            derivation: 'direct',
          },
        },
      ],
    });
    const snapshot = JSON.stringify(plan);

    const periods = formatPhasingPeriods(plan);
    expect(periods.map((p) => p.period)).toEqual([2, 1]);
    expect(periods[0].label).toBe('P2');
    expect(periods[0].transitionCount).toBe(1);
    expect(periods[1].housingDelivered.displayValue).toBe('—');

    const transitions = formatPhasingTransitions(plan);
    expect(transitions).toEqual([
      {
        period: 2,
        label: 'P2',
        blockId: 'B2',
        fromState: 'cleared',
        toState: 'construction',
      },
      {
        period: 1,
        blockId: 'B1',
        fromState: 'existing',
        toState: 'cleared',
      },
      {
        period: 1,
        blockId: 'B3',
        fromState: 'existing',
        toState: 'staging',
      },
    ]);

    expect(JSON.stringify(plan)).toBe(snapshot);
  });
});
