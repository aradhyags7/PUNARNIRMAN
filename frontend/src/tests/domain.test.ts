import { describe, expect, it } from 'vitest';
import type { PlanComparison } from '../domain/comparison';
import type {
  OptimizationJob,
  PlanResult,
  VerificationReport,
} from '../domain/planning';
import {
  resolveCalculatedEvidence,
  unavailableValue,
  type ProvenanceValue,
} from '../domain/provenance';
import {
  validateOptimizationJob,
  validatePlanComparison,
  validatePlanResult,
  validateProvenanceValue,
  validateScenarioInput,
  validateStudyAreaContext,
  validateVerificationReport,
} from '../domain/validation';

describe('M3.1 domain provenance and validation', () => {
  it('accepts valid source-backed, assumed, and unavailable values', () => {
    const src: ProvenanceValue<number> = {
      value: 15,
      evidence: 'source-backed',
      derivation: 'direct',
      sourceRef: 'blocks.geojson',
    };
    const assumed: ProvenanceValue<number> = {
      value: 2500,
      evidence: 'assumed',
      derivation: 'direct',
      assumptions: ['Baseline unit cost assumption'],
    };
    const unavail = unavailableValue<number>('INR');

    expect(validateProvenanceValue(src).valid).toBe(true);
    expect(validateProvenanceValue(assumed).valid).toBe(true);
    expect(validateProvenanceValue(unavail).valid).toBe(true);
  });

  it('retains synthetic evidence when calculated from synthetic lineage', () => {
    const lineage = [
      { id: 'input-a', evidence: 'source-backed' as const },
      { id: 'input-b', evidence: 'synthetic' as const },
    ];
    expect(resolveCalculatedEvidence(lineage)).toBe('synthetic');

    const validCalc: ProvenanceValue<number> = {
      value: 100,
      evidence: 'synthetic',
      derivation: 'calculated',
      calculationRule: 'a + b',
      inputLineage: lineage,
    };
    expect(validateProvenanceValue(validCalc).valid).toBe(true);

    const invalidCalc: ProvenanceValue<number> = {
      ...validCalc,
      evidence: 'source-backed',
    };
    expect(validateProvenanceValue(invalidCalc).valid).toBe(false);
  });

  it('rejects null/evidence mismatches, NaN, and Infinity', () => {
    expect(
      validateProvenanceValue({
        value: null,
        evidence: 'source-backed',
        derivation: 'direct',
      }).valid
    ).toBe(false);

    expect(
      validateProvenanceValue({
        value: 42,
        evidence: 'unavailable',
        derivation: 'direct',
      }).valid
    ).toBe(false);

    expect(
      validateProvenanceValue({
        value: NaN,
        evidence: 'assumed',
        derivation: 'direct',
      }).valid
    ).toBe(false);

    expect(
      validateProvenanceValue({
        value: Infinity,
        evidence: 'assumed',
        derivation: 'direct',
      }).valid
    ).toBe(false);
  });

  it('keeps PlanResult independent of VerificationReport and separates Job status from solverOutcome', () => {
    const job: OptimizationJob = {
      jobId: 'job-1',
      scenarioId: 'scen-1',
      status: 'SUCCEEDED',
      solverOutcome: 'OPTIMAL',
      planId: 'plan-1',
      error: null,
    };
    expect(validateOptimizationJob(job).valid).toBe(true);

    const plan: PlanResult = {
      planId: 'plan-1',
      scenarioId: 'scen-1',
      jobId: 'job-1',
      createdAt: '2026-11-29T00:00:00Z',
      phasing: {
        horizonPeriods: unavailableValue(),
        scheduledBlocks: unavailableValue(),
        totalHousingDelivered: unavailableValue(),
        periods: [],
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
    expect(validatePlanResult(plan).valid).toBe(true);

    const report: VerificationReport = {
      reportId: 'ver-1',
      planId: 'plan-1',
      status: 'not-verified',
      checks: [{ checkId: 'c1', name: 'Capacity', passed: false }],
    };
    expect(validateVerificationReport(report).valid).toBe(true);
  });

  it('validates comparison source plan identities and calculation lineage', () => {
    const validComp: PlanComparison = {
      comparisonId: 'cmp-1',
      baselinePlanId: 'plan-1',
      alternativePlanId: 'plan-2',
      deltas: {
        netViability: {
          value: 50,
          evidence: 'assumed',
          derivation: 'calculated',
          calculationRule: 'alt - base',
          inputLineage: [
            { id: 'plan-1', evidence: 'assumed' },
            { id: 'plan-2', evidence: 'assumed' },
          ],
        },
      },
    };
    expect(validatePlanComparison(validComp).valid).toBe(true);

    const samePlanComp: PlanComparison = {
      ...validComp,
      alternativePlanId: 'plan-1',
    };
    expect(validatePlanComparison(samePlanComp).valid).toBe(false);
  });

  it('rejects invalid evidence, derivation, lineage, and missing calculationRule', () => {
    expect(
      validateProvenanceValue({
        value: 10,
        evidence: 'guessed' as never,
        derivation: 'direct',
      }).valid
    ).toBe(false);

    expect(
      validateProvenanceValue({
        value: 10,
        evidence: 'assumed',
        derivation: 'inferred' as never,
      }).valid
    ).toBe(false);

    expect(
      validateProvenanceValue({
        value: 10,
        evidence: 'assumed',
        derivation: 'calculated',
        inputLineage: [{ id: '', evidence: 'assumed' }],
      }).valid
    ).toBe(false);

    expect(
      validateProvenanceValue({
        value: 10,
        evidence: 'assumed',
        derivation: 'calculated',
        calculationRule: 'a + b',
        inputLineage: [{ id: 'x', evidence: 'unavailable' }],
      }).valid
    ).toBe(false);
  });

  it('validates StudyAreaContext, ScenarioInput, OptimizationJob, and VerificationReport enums/checks', () => {
    expect(
      validateStudyAreaContext({
        id: 'dharavi',
        name: 'Dharavi',
        boundaryAssetUrl: '/data/processed/dharavi/boundary.geojson',
        blockCount: { value: 15, evidence: 'source-backed', derivation: 'direct' },
        buildingCount: unavailableValue(),
      }).valid
    ).toBe(true);

    expect(
      validateScenarioInput({
        scenarioId: 's1',
        name: 'Base',
        objective: 'invalid' as never,
        parameters: {},
      }).valid
    ).toBe(false);

    expect(
      validateOptimizationJob({
        jobId: 'j1',
        scenarioId: 's1',
        status: 'CANCELLED' as never,
        solverOutcome: null,
        planId: null,
        error: null,
      }).valid
    ).toBe(false);

    expect(
      validateVerificationReport({
        reportId: 'r1',
        planId: 'p1',
        status: 'verified',
        checks: [{ checkId: '', name: 'Check', passed: true }],
      }).valid
    ).toBe(false);
  });

  it('rejects malformed nested plan objects, periods, ledger entries, and comparison delta types', () => {
    expect(validatePlanResult(null as never).valid).toBe(false);

    const badPeriodPlan: PlanResult = {
      planId: 'p1',
      scenarioId: 's1',
      createdAt: '2026-11-29T00:00:00Z',
      phasing: {
        horizonPeriods: unavailableValue(),
        scheduledBlocks: unavailableValue(),
        totalHousingDelivered: unavailableValue(),
        periods: [
          {
            period: NaN,
            transitions: [{ blockId: '', fromState: 'a', toState: 'b' }],
            housingDelivered: unavailableValue(),
            crewAllocated: unavailableValue(),
          },
        ],
      },
      finance: {
        totalCost: unavailableValue(),
        projectedRevenue: unavailableValue(),
        netViability: unavailableValue(),
        ledger: [
          {
            period: 1,
            inflow: { value: null, evidence: 'assumed', derivation: 'direct' },
            outflow: unavailableValue(),
            netBalance: unavailableValue(),
          },
        ],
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
    expect(validatePlanResult(badPeriodPlan).valid).toBe(false);

    expect(
      validatePlanComparison({
        comparisonId: 'c1',
        baselinePlanId: 'p1',
        alternativePlanId: 'p2',
        deltas: {
          bad: {
            value: 'not-a-number' as never,
            evidence: 'assumed',
            derivation: 'calculated',
            calculationRule: 'alt - base',
            inputLineage: [
              { id: 'p1', evidence: 'assumed' },
              { id: 'p2', evidence: 'assumed' },
            ],
          },
        },
      }).valid
    ).toBe(false);
  });

  it('rejects malformed comparison lineage entries and missing plan references', () => {
    expect(
      validatePlanComparison({
        comparisonId: 'c1',
        baselinePlanId: 'p1',
        alternativePlanId: 'p2',
        deltas: {
          missingAlt: {
            value: 10,
            evidence: 'assumed',
            derivation: 'calculated',
            calculationRule: 'alt - base',
            inputLineage: [{ id: 'p1', evidence: 'assumed' }],
          },
          badEvidence: {
            value: 10,
            evidence: 'assumed',
            derivation: 'calculated',
            calculationRule: 'alt - base',
            inputLineage: [
              { id: 'p1', evidence: 'assumed' },
              { id: 'p2', evidence: 'bogus' as never },
            ],
          },
        },
      }).valid
    ).toBe(false);
  });

  it('returns invalid ValidationResult instead of throwing on null, arrays, and malformed nested objects', () => {
    for (const bad of [null, []]) {
      expect(validateProvenanceValue(bad as never).valid).toBe(false);
      expect(validateStudyAreaContext(bad as never).valid).toBe(false);
      expect(validateScenarioInput(bad as never).valid).toBe(false);
      expect(validateOptimizationJob(bad as never).valid).toBe(false);
      expect(validatePlanResult(bad as never).valid).toBe(false);
      expect(validateVerificationReport(bad as never).valid).toBe(false);
      expect(validatePlanComparison(bad as never).valid).toBe(false);
    }

    expect(
      validatePlanResult({
        planId: 'p1',
        scenarioId: 's1',
        createdAt: '2026-11-29',
        phasing: [] as never,
        finance: null as never,
        social: {} as never,
        infrastructure: {} as never,
      }).valid
    ).toBe(false);
  });
});
