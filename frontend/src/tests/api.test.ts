import { describe, expect, it } from 'vitest';
import { ApiError } from '../services/api';

describe('ApiError', () => {
  it('preserves an HTTP status for actionable request failures', () => {
    const error = new ApiError('Scenario rejected', 422);
    expect(error.message).toBe('Scenario rejected');
    expect(error.status).toBe(422);
    expect(error.name).toBe('ApiError');
  });

  it('allows network errors without inventing an HTTP status', () => {
    const error = new ApiError('API unavailable');
    expect(error.status).toBeUndefined();
  });
});
