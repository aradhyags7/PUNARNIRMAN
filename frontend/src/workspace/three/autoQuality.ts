export type QualityTier = 'high_4096' | 'balanced_2048' | 'no_shadows' | 'minimal';

export const QUALITY_TIER_ORDER: readonly QualityTier[] = [
  'high_4096',
  'balanced_2048',
  'no_shadows',
  'minimal',
];

export interface AutoQualityStep {
  nextTier: QualityTier;
  message: string;
}

export const AUTO_QUALITY_P95_BUDGET_MS = 24.0;

export function getNextLowerQualityTier(current: QualityTier): QualityTier | null {
  const idx = QUALITY_TIER_ORDER.indexOf(current);
  if (idx < 0 || idx >= QUALITY_TIER_ORDER.length - 1) return null;
  return QUALITY_TIER_ORDER[idx + 1];
}

export function evaluateAutoQualityStep(
  currentTier: QualityTier,
  p95FrameMs: number,
  explicitQualityParam: 'low' | 'high' | null,
): AutoQualityStep | null {
  if (explicitQualityParam !== null) return null;
  if (!Number.isFinite(p95FrameMs) || p95FrameMs <= AUTO_QUALITY_P95_BUDGET_MS) return null;

  const nextTier = getNextLowerQualityTier(currentTier);
  if (!nextTier) return null;

  const labelByTier: Record<QualityTier, string> = {
    high_4096: 'High (4096px shadows)',
    balanced_2048: '2048px shadows',
    no_shadows: 'Shadows off',
    minimal: 'Minimal detail (facade & props off)',
  };

  return {
    nextTier,
    message: `Auto quality: stepped down to ${labelByTier[nextTier]} (p95 ${p95FrameMs.toFixed(1)} ms > ${AUTO_QUALITY_P95_BUDGET_MS} ms). Adjust in Map layers.`,
  };
}
