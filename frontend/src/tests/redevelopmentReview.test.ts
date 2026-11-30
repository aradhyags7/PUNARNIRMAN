import { describe, expect, it } from 'vitest';
import demo from '../redevelopment/demo.json';
import type { Review } from '../redevelopment/contracts';
import { reviewRequirements } from '../redevelopment/reviewRequirements';
import { siteKey } from '../redevelopment/reviewDraft';

const reviewed = demo.review as unknown as Review;
const approved = reviewed.sites[0];

describe('redevelopment review requirements', () => {
  it('accepts one approved site while the extra candidates need work', () => {
    const alternate = { ...approved, availability_confirmed: false };
    const result = reviewRequirements({ ...reviewed, sites: [alternate, approved] }, {}, Object.keys(reviewed.households));
    expect(result.readySites.map(site => site.id)).toEqual(['T02']);
    expect(result.candidates[0].confirmations).toEqual(['availability']);
    expect(result.pendingBlocks).toEqual([]);
  });

  it('distinguishes a failed site check from unfinished household forms', () => {
    const { B01 } = reviewed.households;
    const review = { ...reviewed, households: { ...reviewed.households, B01: { ...B01, source: ' ', eligible: false } } };
    const issues = ['Mapped building footprints intersect the proposed transit site.'];
    const result = reviewRequirements(review, { [siteKey(approved.geometry)]: {
      geometry: approved.geometry, area_m2: 600, mapped_overlap_m2: 10, road_distance_m: 20, issues,
    } }, Object.keys(reviewed.households));
    expect(result.pendingBlocks).toEqual([{ id: 'B01', issues: [
      'Add source notes of 3 to 160 characters.', 'Confirm the household assumptions.',
    ] }]);
    expect(result.readySites).toEqual([]);
    expect(result.candidates[0].mapIssues).toEqual(issues);
  });
});
