import type { Boundary, Project, Review, SiteInspection } from './contracts';

export type SiteInspections = Record<string, SiteInspection>;
type ReviewDraft = { review: Review; inspections: SiteInspections };
const key = (project: Project) => `punarnirman-review:${project.id}:${project.version}`;
export const siteKey = (geometry: Boundary) => JSON.stringify(geometry.coordinates);

export function readReviewDraft(project: Project): ReviewDraft | null {
  try {
    const saved = localStorage.getItem(key(project));
    if (!saved) return null;
    const draft: ReviewDraft = JSON.parse(saved);
    return Array.isArray(draft.review?.sites) && draft.review.households ? draft : null;
  } catch { return null; }
}

export function saveReviewDraft(project: Project, draft: ReviewDraft | null) {
  try {
    if (draft) localStorage.setItem(key(project), JSON.stringify(draft));
    else localStorage.removeItem(key(project));
  } catch { /* Editing remains available when storage is restricted. */ }
}
