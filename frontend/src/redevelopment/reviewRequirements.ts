import { categories, total, type Candidate, type Household, type Review } from './contracts';
import { siteKey, type SiteInspections } from './reviewDraft';

export const transitConfirmations = [
  ['availability_confirmed', 'Available for use under scenario assumptions', 'availability'],
  ['no_existing_occupancy_confirmed', 'Existing occupancy reviewed', 'existing occupancy'],
  ['utilities_and_access_confirmed', 'Utilities and access reviewed', 'utilities and access'],
] as const;

const transitSiteId = (index: number) => `T${String(index + 1).padStart(2, '0')}`;
export const maxHouseholdsPerCategory = 36_000;

export function householdIssues(block: Household | undefined) {
  if (!block) return ['Review this block.'];
  const issues = [];
  if (!total(block.counts) || categories.some(category => !Number.isInteger(block.counts[category]) ||
      block.counts[category] < 0 || block.counts[category] > maxHouseholdsPerCategory)) {
    issues.push('Enter a positive block total using whole household counts from 0 to 36,000 per category.');
  }
  if (block.source.trim().length < 3 || block.source.length > 160) issues.push('Add source notes of 3 to 160 characters.');
  if (!block.eligible) issues.push('Confirm the household assumptions.');
  return issues;
}

function checkTransitSite(site: Candidate, index: number, inspections: SiteInspections) {
  const inspection = inspections[siteKey(site.geometry)];
  const mapIssues = inspection?.issues ?? [];
  const confirmations = transitConfirmations.filter(([key]) => !site[key]).map(([, , name]) => name);
  return { id: transitSiteId(index), inspection, mapIssues, confirmations,
    ready: mapIssues.length === 0 && confirmations.length === 0 };
}

export function reviewRequirements(review: Review, sites: SiteInspections, blockIds: string[]) {
  const blocks = blockIds.map(id => ({ id, issues: householdIssues(review.households[id]) }));
  const candidates = review.sites.map((site, index) => checkTransitSite(site, index, sites));
  return { blocks, candidates, pendingBlocks: blocks.filter(block => block.issues.length > 0),
    readySites: candidates.filter(site => site.ready) };
}
