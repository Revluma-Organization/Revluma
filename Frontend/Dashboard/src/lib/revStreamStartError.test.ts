import { describe, expect, it, vi } from 'vitest';
import { streamStartError } from './revStream';
import { classifyRevFailure, REV_PLAN_BLOCK_CODES } from './revError';

vi.mock('@/lib/api', () => ({
  getApiBaseUrl: () => '/api/v1',
  getStreamingAuthHeaders: async () => ({}),
  handleUnauthorized: vi.fn(),
}));

describe('streamStartError', () => {
  it('reads the standard nested envelope', () => {
    expect(streamStartError({ success: false, error: { code: 'RATE_LIMITED', message: 'Slow down.' } }))
      .toEqual({ code: 'RATE_LIMITED', message: 'Slow down.' });
  });
  it('reads the subscription gate envelope (top-level code, string error)', () => {
    expect(streamStartError({ success: false, code: 'SUBSCRIPTION_EXPIRED', error: 'Your trial has ended.', data: { read_only: true } }))
      .toEqual({ code: 'SUBSCRIPTION_EXPIRED', message: 'Your trial has ended.' });
  });
  it('prefers the nested code when both are present', () => {
    expect(streamStartError({ code: 'OUTER', error: { code: 'INNER', message: 'm' } }).code).toBe('INNER');
  });
  it('returns nulls for bodies it cannot read', () => {
    for (const body of [null, undefined, 'Bad gateway', [], { error: 42 }, { code: '' }]) {
      expect(streamStartError(body)).toEqual({ code: null, message: null });
    }
  });
});

describe('subscription codes', () => {
  it('never offers a retry for a plan block, but does for an unverified plan', () => {
    for (const code of REV_PLAN_BLOCK_CODES) {
      expect(classifyRevFailure({ status: 402 }, code)).toMatchObject({ kind: 'read_only', retryable: false });
    }
    expect(classifyRevFailure({ status: 503 }, 'SUBSCRIPTION_UNVERIFIED')).toMatchObject({ retryable: true });
  });
});
