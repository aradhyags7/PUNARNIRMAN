import type { PlanComparison } from './comparison';
import type {
  JobExecutionStatus,
  OptimizationJob,
  OptimizationObjective,
  PlanResult,
  ScenarioInput,
  StudyAreaContext,
  VerificationReport,
  VerificationStatus,
} from './planning';
import type {
  DerivationType,
  EvidenceClass,
  ProvenanceValue,
} from './provenance';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

const EVIDENCE_CLASSES = new Set<EvidenceClass>([
  'source-backed',
  'assumed',
  'synthetic',
  'unavailable',
]);

const DERIVATION_TYPES = new Set<DerivationType>(['direct', 'calculated']);
const OBJECTIVES = new Set<OptimizationObjective>(['balanced', 'cost', 'time']);
const JOB_STATUSES = new Set<JobExecutionStatus>([
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
]);
const VERIFICATION_STATUSES = new Set<VerificationStatus>([
  'verified',
  'not-verified',
  'unavailable',
]);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isOptionalNonEmptyString(val: unknown): boolean {
  return val === undefined || isNonEmptyString(val);
}

function isStringOrNull(val: unknown): boolean {
  return val === null || typeof val === 'string';
}

export function validateProvenanceValue<T>(
  pv: ProvenanceValue<T>,
  label = 'value'
): ValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(pv)) {
    return { valid: false, errors: [`${label} must be an object.`] };
  }

  if (!EVIDENCE_CLASSES.has(pv.evidence as EvidenceClass)) {
    errors.push(`${label}: invalid evidence class.`);
  }

  if (!DERIVATION_TYPES.has(pv.derivation as DerivationType)) {
    errors.push(`${label}: invalid derivation type.`);
  }

  if (pv.value === null && pv.evidence !== 'unavailable') {
    errors.push(
      `${label}: null value requires evidence to be 'unavailable' (got '${String(pv.evidence)}').`
    );
  }

  if (pv.value !== null && pv.evidence === 'unavailable') {
    errors.push(`${label}: non-null value cannot have evidence 'unavailable'.`);
  }

  if (typeof pv.value === 'number' && !Number.isFinite(pv.value)) {
    errors.push(`${label}: numeric value must be finite (no NaN or Infinity).`);
  }

  if (!isOptionalNonEmptyString(pv.unit)) {
    errors.push(`${label}: unit must be a non-empty string when provided.`);
  }

  if (!isOptionalNonEmptyString(pv.sourceRef)) {
    errors.push(`${label}: sourceRef must be a non-empty string when provided.`);
  }

  if (pv.assumptions !== undefined) {
    if (
      !Array.isArray(pv.assumptions) ||
      pv.assumptions.some((a) => !isNonEmptyString(a))
    ) {
      errors.push(`${label}: assumptions must be an array of non-empty strings.`);
    }
  }

  if (pv.inputLineage !== undefined) {
    if (!Array.isArray(pv.inputLineage)) {
      errors.push(`${label}: inputLineage must be an array.`);
    } else {
      pv.inputLineage.forEach((ref, idx) => {
        if (!isPlainObject(ref)) {
          errors.push(`${label}.inputLineage[${idx}] must be an object.`);
          return;
        }
        if (!isNonEmptyString(ref.id)) {
          errors.push(`${label}.inputLineage[${idx}].id must be a non-empty string.`);
        }
        if (!EVIDENCE_CLASSES.has(ref.evidence as EvidenceClass)) {
          errors.push(`${label}.inputLineage[${idx}].evidence is invalid.`);
        }
      });
    }
  }

  if (pv.derivation === 'calculated' && pv.evidence !== 'unavailable') {
    if (!isNonEmptyString(pv.calculationRule)) {
      errors.push(
        `${label}: calculated value requires a non-empty calculationRule.`
      );
    }
    if (!Array.isArray(pv.inputLineage) || pv.inputLineage.length === 0) {
      errors.push(`${label}: calculated value requires non-empty inputLineage.`);
    } else {
      if (pv.inputLineage.some((ref) => isPlainObject(ref) && ref.evidence === 'unavailable')) {
        errors.push(
          `${label}: unavailable inputLineage cannot produce a non-null calculated result.`
        );
      }
      if (
        pv.inputLineage.some((ref) => isPlainObject(ref) && ref.evidence === 'synthetic') &&
        pv.evidence !== 'synthetic'
      ) {
        errors.push(
          `${label}: calculated value with synthetic input lineage must retain 'synthetic' evidence.`
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateStudyAreaContext(ctx: StudyAreaContext): ValidationResult {
  if (!isPlainObject(ctx)) {
    return { valid: false, errors: ['StudyAreaContext must be an object.'] };
  }
  const errors: string[] = [];
  if (!isNonEmptyString(ctx.id)) errors.push('StudyAreaContext.id is required.');
  if (!isNonEmptyString(ctx.name)) errors.push('StudyAreaContext.name is required.');
  if (!isNonEmptyString(ctx.boundaryAssetUrl)) {
    errors.push('StudyAreaContext.boundaryAssetUrl is required.');
  }
  errors.push(...validateProvenanceValue(ctx.blockCount, 'blockCount').errors);
  errors.push(...validateProvenanceValue(ctx.buildingCount, 'buildingCount').errors);
  return { valid: errors.length === 0, errors };
}

export function validateScenarioInput(scenario: ScenarioInput): ValidationResult {
  if (!isPlainObject(scenario)) {
    return { valid: false, errors: ['ScenarioInput must be an object.'] };
  }
  const errors: string[] = [];
  if (!isNonEmptyString(scenario.scenarioId)) {
    errors.push('ScenarioInput.scenarioId is required.');
  }
  if (!isNonEmptyString(scenario.name)) {
    errors.push('ScenarioInput.name is required.');
  }
  if (!OBJECTIVES.has(scenario.objective)) {
    errors.push('ScenarioInput.objective is invalid.');
  }
  if (!isPlainObject(scenario.parameters)) {
    errors.push('ScenarioInput.parameters must be an object.');
  } else {
    for (const [key, val] of Object.entries(scenario.parameters)) {
      errors.push(
        ...validateProvenanceValue(val as ProvenanceValue<unknown>, `parameters.${key}`)
          .errors
      );
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateOptimizationJob(job: OptimizationJob): ValidationResult {
  if (!isPlainObject(job)) {
    return { valid: false, errors: ['OptimizationJob must be an object.'] };
  }
  const errors: string[] = [];
  if (!isNonEmptyString(job.jobId)) errors.push('OptimizationJob.jobId is required.');
  if (!isNonEmptyString(job.scenarioId)) {
    errors.push('OptimizationJob.scenarioId is required.');
  }
  if (!JOB_STATUSES.has(job.status)) {
    errors.push('OptimizationJob.status is invalid.');
  }
  if (!isStringOrNull(job.solverOutcome)) {
    errors.push('OptimizationJob.solverOutcome must be string or null.');
  }
  if (!isStringOrNull(job.planId)) {
    errors.push('OptimizationJob.planId must be string or null.');
  }
  if (!isStringOrNull(job.error)) {
    errors.push('OptimizationJob.error must be string or null.');
  }
  if (job.progress !== undefined) {
    errors.push(...validateProvenanceValue(job.progress, 'progress').errors);
  }
  return { valid: errors.length === 0, errors };
}

export function validatePlanResult(plan: PlanResult): ValidationResult {
  if (!isPlainObject(plan)) {
    return { valid: false, errors: ['PlanResult must be an object.'] };
  }
  const errors: string[] = [];
  if (!isNonEmptyString(plan.planId)) errors.push('PlanResult.planId is required.');
  if (!isNonEmptyString(plan.scenarioId)) {
    errors.push('PlanResult.scenarioId is required.');
  }
  if (!isOptionalNonEmptyString(plan.createdAt)) {
    errors.push('PlanResult.createdAt must be a non-empty string when provided.');
  }
  if (!isOptionalNonEmptyString(plan.jobId)) {
    errors.push('PlanResult.jobId must be a non-empty string when provided.');
  }
  if (!isOptionalNonEmptyString(plan.parentPlanId)) {
    errors.push('PlanResult.parentPlanId must be a non-empty string when provided.');
  }

  if (!isPlainObject(plan.phasing)) {
    errors.push('PlanResult.phasing must be an object.');
  } else {
    if (plan.phasing.makespanPeriods !== undefined) {
      errors.push(...validateProvenanceValue(plan.phasing.makespanPeriods, 'phasing.makespanPeriods').errors);
    }
    errors.push(
      ...validateProvenanceValue(plan.phasing.horizonPeriods, 'phasing.horizonPeriods').errors,
      ...validateProvenanceValue(plan.phasing.scheduledBlocks, 'phasing.scheduledBlocks').errors,
      ...validateProvenanceValue(
        plan.phasing.totalHousingDelivered,
        'phasing.totalHousingDelivered'
      ).errors
    );
    if (!Array.isArray(plan.phasing.periods)) {
      errors.push('PlanResult.phasing.periods must be an array.');
    } else {
      plan.phasing.periods.forEach((p, idx) => {
        if (!isPlainObject(p)) {
          errors.push(`phasing.periods[${idx}] must be an object.`);
          return;
        }
        if (typeof p.period !== 'number' || !Number.isFinite(p.period)) {
          errors.push(`phasing.periods[${idx}].period must be a finite number.`);
        }
        if (!Array.isArray(p.transitions)) {
          errors.push(`phasing.periods[${idx}].transitions must be an array.`);
        } else {
          p.transitions.forEach((t, tIdx) => {
            if (
              !isPlainObject(t) ||
              !isNonEmptyString(t.blockId) ||
              !isNonEmptyString(t.fromState) ||
              !isNonEmptyString(t.toState)
            ) {
              errors.push(`phasing.periods[${idx}].transitions[${tIdx}] is invalid.`);
            }
          });
        }
        errors.push(
          ...validateProvenanceValue(
            p.housingDelivered,
            `phasing.periods[${idx}].housingDelivered`
          ).errors,
          ...validateProvenanceValue(
            p.crewAllocated,
            `phasing.periods[${idx}].crewAllocated`
          ).errors
        );
      });
    }
  }

  if (!isPlainObject(plan.finance)) {
    errors.push('PlanResult.finance must be an object.');
  } else {
    if (plan.finance.finalCash !== undefined) {
      errors.push(...validateProvenanceValue(plan.finance.finalCash, 'finance.finalCash').errors);
    }
    errors.push(
      ...validateProvenanceValue(plan.finance.totalCost, 'finance.totalCost').errors,
      ...validateProvenanceValue(plan.finance.projectedRevenue, 'finance.projectedRevenue').errors,
      ...validateProvenanceValue(plan.finance.netViability, 'finance.netViability').errors
    );
    if (!Array.isArray(plan.finance.ledger)) {
      errors.push('PlanResult.finance.ledger must be an array.');
    } else {
      plan.finance.ledger.forEach((row, idx) => {
        if (!isPlainObject(row)) {
          errors.push(`finance.ledger[${idx}] must be an object.`);
          return;
        }
        if (typeof row.period !== 'number' || !Number.isFinite(row.period)) {
          errors.push(`finance.ledger[${idx}].period must be a finite number.`);
        }
        errors.push(
          ...validateProvenanceValue(row.inflow, `finance.ledger[${idx}].inflow`).errors,
          ...validateProvenanceValue(row.outflow, `finance.ledger[${idx}].outflow`).errors,
          ...validateProvenanceValue(row.netBalance, `finance.ledger[${idx}].netBalance`).errors
        );
      });
    }
  }

  if (!isPlainObject(plan.social)) {
    errors.push('PlanResult.social must be an object.');
  } else {
    errors.push(
      ...validateProvenanceValue(
        plan.social.rehabilitationCoverage,
        'social.rehabilitationCoverage'
      ).errors,
      ...validateProvenanceValue(plan.social.livelihoodUnits, 'social.livelihoodUnits').errors,
      ...validateProvenanceValue(plan.social.accessibleUnits, 'social.accessibleUnits').errors
    );
  }

  if (!isPlainObject(plan.infrastructure)) {
    errors.push('PlanResult.infrastructure must be an object.');
  } else {
    errors.push(
      ...validateProvenanceValue(
        plan.infrastructure.waterDemand,
        'infrastructure.waterDemand'
      ).errors,
      ...validateProvenanceValue(
        plan.infrastructure.sanitationCapacity,
        'infrastructure.sanitationCapacity'
      ).errors,
      ...validateProvenanceValue(
        plan.infrastructure.openSpaceRatio,
        'infrastructure.openSpaceRatio'
      ).errors
    );
  }

  return { valid: errors.length === 0, errors };
}

export function validateVerificationReport(
  report: VerificationReport
): ValidationResult {
  if (!isPlainObject(report)) {
    return { valid: false, errors: ['VerificationReport must be an object.'] };
  }
  const errors: string[] = [];
  if (!isNonEmptyString(report.reportId)) {
    errors.push('VerificationReport.reportId is required.');
  }
  if (!isNonEmptyString(report.planId)) {
    errors.push('VerificationReport.planId is required.');
  }
  if (!VERIFICATION_STATUSES.has(report.status)) {
    errors.push('VerificationReport.status is invalid.');
  }
  if (!isOptionalNonEmptyString(report.verifiedAt)) {
    errors.push('VerificationReport.verifiedAt must be a non-empty string when provided.');
  }
  if (!Array.isArray(report.checks)) {
    errors.push('VerificationReport.checks must be an array.');
  } else {
    report.checks.forEach((chk, idx) => {
      if (
        !isPlainObject(chk) ||
        !isNonEmptyString(chk.checkId) ||
        !isNonEmptyString(chk.name) ||
        typeof chk.passed !== 'boolean'
      ) {
        errors.push(`VerificationReport.checks[${idx}] is invalid.`);
      }
    });
  }
  return { valid: errors.length === 0, errors };
}

export function validatePlanComparison(comp: PlanComparison): ValidationResult {
  if (!isPlainObject(comp)) {
    return { valid: false, errors: ['PlanComparison must be an object.'] };
  }
  const errors: string[] = [];
  if (!isNonEmptyString(comp.comparisonId)) {
    errors.push('PlanComparison.comparisonId is required.');
  }
  if (!isNonEmptyString(comp.baselinePlanId)) {
    errors.push('PlanComparison.baselinePlanId is required.');
  }
  if (!isNonEmptyString(comp.alternativePlanId)) {
    errors.push('PlanComparison.alternativePlanId is required.');
  }
  if (
    isNonEmptyString(comp.baselinePlanId) &&
    comp.baselinePlanId === comp.alternativePlanId
  ) {
    errors.push('PlanComparison requires two distinct plan IDs.');
  }
  if (!isPlainObject(comp.deltas)) {
    errors.push('PlanComparison.deltas must be an object.');
  } else {
    for (const [key, delta] of Object.entries(comp.deltas)) {
      const res = validateProvenanceValue(delta, `deltas.${key}`);
      errors.push(...res.errors);
      if (
        isPlainObject(delta) &&
        delta.value !== null &&
        typeof delta.value !== 'number'
      ) {
        errors.push(`deltas.${key}: delta value must be numeric or null.`);
      }
      if (
        isPlainObject(delta) &&
        delta.evidence !== 'unavailable' &&
        (!Array.isArray(delta.inputLineage) ||
          !delta.inputLineage.some((l) => isPlainObject(l) && l.id === comp.baselinePlanId) ||
          !delta.inputLineage.some((l) => isPlainObject(l) && l.id === comp.alternativePlanId))
      ) {
        errors.push(
          `deltas.${key}: must reference both baselinePlanId and alternativePlanId in inputLineage.`
        );
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
