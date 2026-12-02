/* @vitest-environment jsdom */
// A failed session check must only sign the merchant out on a confirmed 401.
// Network errors, timeouts and server errors keep the session and retry.
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { useAuthStore, isTransientSessionError } from './authStore';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { notifySessionTokenChanged } from '@/lib/auth/organization';

const persistedUser = { id: 'user', email: 'owner@example.test', full_name: 'Test Account', role: 'unknown', tenant_id: 'B', email_verified: true, onboarding_status: 'completed' };
const profile = { id: 'user', email: 'owner@example.test', full_name: 'Test Account', email_verified: true, onboarding_completed: true, active_organization_id: 'B', organization_members: [{ id: 'm', organization_id: 'B', role: 'owner', status: 'active', joined_at: null, organizations: { id: 'B', company_name: 'B' } }] };
const reply = { ok: true, status: 200, data: { success: true, data: profile } };

describe('session check resilience', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    useAuthStore.setState({ user: persistedUser, csrfToken: 'token', sessionVerified: false, sessionUnavailable: false, isHydrated: true, loading: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.getState().resetLocalAuthState();
  });

  it('classifies only transport, rate-limit and server failures as transient', () => {
    expect(isTransientSessionError(new ApiError(0, 'The service could not be reached.'))).toBe(true);
    expect(isTransientSessionError(new ApiError(503, 'Unavailable'))).toBe(true);
    expect(isTransientSessionError(new ApiError(429, 'Slow down'))).toBe(true);
    expect(isTransientSessionError(new ApiError(0, 'The request was cancelled.'))).toBe(false);
    expect(isTransientSessionError(new ApiError(401, 'Unauthorized'))).toBe(false);
    expect(isTransientSessionError(new ApiError(403, 'Forbidden'))).toBe(false);
    expect(isTransientSessionError(new Error('Session could not be verified.'))).toBe(false);
  });

  it('keeps the merchant signed in when /auth/me cannot be reached, then retries', async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(api, 'get')
      .mockRejectedValueOnce(new ApiError(0, 'The service could not be reached.'))
      .mockResolvedValueOnce(reply as never);
    await useAuthStore.getState().checkSession();
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'user' }, csrfToken: 'token', sessionVerified: false, sessionUnavailable: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(get).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState()).toMatchObject({ sessionVerified: true, sessionUnavailable: false, user: { role: 'owner' } });
  });

  it('still clears the session for a non-transient failure', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new ApiError(401, 'Unauthorized'));
    await useAuthStore.getState().checkSession();
    expect(useAuthStore.getState()).toMatchObject({ user: null, csrfToken: null, sessionUnavailable: false });
  });

  it('shows a reconnecting screen, not the sign-in page, while Revluma is unreachable', async () => {
    const replace = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, replace } });
    vi.spyOn(api, 'get').mockRejectedValue(new ApiError(503, 'Unavailable'));
    await useAuthStore.getState().checkSession();
    render(<MemoryRouter><ProtectedRoute><div>Secret dashboard</div></ProtectedRoute></MemoryRouter>);
    expect(screen.getByText('Reconnecting to Revluma')).toBeInTheDocument();
    expect(screen.queryByText('Secret dashboard')).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it('re-checks roles after a token refresh without hiding the dashboard', async () => {
    useAuthStore.setState({ sessionVerified: true, user: { ...persistedUser, role: 'owner' } });
    localStorage.setItem('rv-auth', JSON.stringify({ state: { user: persistedUser, csrfToken: 'rotated' }, version: 0 }));
    let complete!: (value: unknown) => void;
    vi.spyOn(api, 'get').mockImplementation(() => new Promise(resolve => { complete = resolve; }) as never);
    notifySessionTokenChanged('rotated');
    expect(useAuthStore.getState()).toMatchObject({ csrfToken: 'rotated', sessionVerified: true });
    await act(async () => { complete(reply); });
    expect(useAuthStore.getState()).toMatchObject({ sessionVerified: true, user: { role: 'owner' } });
  });

  it('keeps the verified dashboard when the background re-check hits a network error', async () => {
    useAuthStore.setState({ sessionVerified: true, user: { ...persistedUser, role: 'owner' } });
    vi.spyOn(api, 'get').mockRejectedValue(new ApiError(0, 'The service could not be reached.'));
    await useAuthStore.getState().checkSession({ background: true });
    expect(useAuthStore.getState()).toMatchObject({ sessionVerified: true, sessionUnavailable: false, csrfToken: 'token', user: { role: 'owner' } });
  });
});
