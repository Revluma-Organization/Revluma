import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '@/lib/api';
import Integrations from './Integrations';

const storesResponse = (stores: unknown[]) => ({ ok: true, status: 200, data: { success: true, data: { stores } } });
const journeyResponse = { ok: true, status: 200, data: { success: true, data: { contract_version: 'rev-merchant-journey-v1', organization_id: 'org-1', selected_store_id: null, selected: { state: 'authenticated_setup_required', title: 'Connect your Shopify store', explanation: 'Authorize Shopify access.', next_route: '/dashboard/integrations', can_enter_workspace: false, store: null, required_resources: [], limited_capabilities: [] }, stores: [] } } };
const statesResponse = (states: unknown[]) => ({ ok: true, status: 200, data: { success: true, data: { contract_version: 'rev-integration-state-v1', states } } });

// A minimal-but-valid rev-integration-state-v1 block (server contract shape).
const canonicalState = (overallStatus: string, storeId = 'shop', overrides: Record<string, unknown> = {}) => ({
  contract_version: 'rev-integration-state-v1',
  organization_id: 'org-1',
  integration_id: `int-${storeId}`,
  store: { id: storeId, shop_domain: `${storeId}.myshopify.com`, provider: 'shopify', installed_at: null, last_synced_at: null },
  overall_status: overallStatus,
  status_reason: 'test_reason',
  status_explanation: 'Test explanation.',
  merchant_action_required: overallStatus !== 'connected',
  recommended_next_step: null,
  authorization: { verification: 'unknown', valid: false, verified: false, last_verified_at: null, missing_app_scopes: [] },
  synchronization: { state: 'unknown', running_domains: [], failed_domains: [], partial_domains: [], last_succeeded_at: null },
  evaluated_at: '2026-11-07T12:00:00Z',
  ...overrides,
});

const connectedStore = {
  id: 'shop', platform: 'shopify', shop_domain: 'shop.myshopify.com',
  connection_status: 'connected', setup_status: 'complete', sync_status: 'complete',
  webhooks_registered: 9, webhooks_required: 9, last_synced_at: '2026-10-30', installed_at: '2026-10-29',
};

// Route mocks by URL so the store list and the canonical states endpoint are
// independent sources (the UI joins them).
function mockApi({ stores = [], states = [] }: { stores?: unknown[]; states?: unknown[] } = {}) {
  return vi.spyOn(api, 'get').mockImplementation((url: string) => {
    if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
    if (String(url).includes('/integration-states')) return Promise.resolve(statesResponse(states));
    return Promise.resolve(storesResponse(stores));
  });
}

describe('Task 213 — canonical integration state on the integrations page', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('renders green Connected ONLY for the verified canonical state', async () => {
    mockApi({ stores: [connectedStore], states: [canonicalState('connected')] });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    // Both the platform card and the store card carry the verified state.
    expect((await screen.findAllByText('Connected', { exact: true })).length).toBeGreaterThanOrEqual(1);
  });

  it('renders limited_access as Limited access, never as Connected', async () => {
    mockApi({ stores: [connectedStore], states: [canonicalState('limited_access')] });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect((await screen.findAllByText('Limited access', { exact: true })).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryAllByText('Connected', { exact: true })).toHaveLength(0);
  });

  it('does not contradict completed setup with a legacy UNKNOWN warning', async () => {
    mockApi({
      stores: [{
        ...connectedStore,
        diagnostic: {
          reason_code: 'UNKNOWN', severity: 'warning',
          explanation: 'We could not verify the integration state. Refresh diagnostics before taking action.',
          merchant_action_required: false, recommended_action: 'retry_diagnostics',
          retry_eligible: true, reconnect_eligible: false,
        },
      }],
      states: [canonicalState('limited_access')],
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Your store is ready!')).toBeInTheDocument();
    expect((await screen.findAllByText('Limited access', { exact: true })).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('We could not verify the integration state. Refresh diagnostics before taking action.')).not.toBeInTheDocument();
  });

  it('aggregates the worst canonical state across stores', async () => {
    mockApi({
      stores: [connectedStore, { ...connectedStore, id: 'bad', shop_domain: 'bad.myshopify.com' }],
      states: [canonicalState('connected'), canonicalState('needs_attention', 'bad')],
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    // The platform badge takes the WORST state (needs_attention), while the
    // healthy store's own badge may still truthfully read Connected.
    expect((await screen.findAllByText('Needs attention', { exact: true })).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('2 Shopify stores connected')).toBeInTheDocument();
  });

  it('fail-closed: a connected store with an INVALID canonical block is never green', async () => {
    // The states endpoint serves a block with the wrong contract version.
    mockApi({
      stores: [connectedStore],
      states: [{ ...canonicalState('connected'), contract_version: 'rev-integration-state-v0' }],
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    // Platform badge: no valid canonical state while store records exist.
    expect((await screen.findAllByText('Status unknown', { exact: true })).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryAllByText('Connected', { exact: true })).toHaveLength(0);
  });

  it('fail-closed: a failed states endpoint with store records renders Status unknown', async () => {
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
    if (String(url).includes('/integration-states')) return Promise.reject(new Error('offline'));
      return Promise.resolve(storesResponse([connectedStore]));
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect((await screen.findAllByText('Status unknown', { exact: true })).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryAllByText('Connected', { exact: true })).toHaveLength(0);
  });

  it('per-store badge falls back to the store list additive block when polling has no state', async () => {
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
    if (String(url).includes('/integration-states')) return Promise.reject(new Error('offline'));
      return Promise.resolve(storesResponse([{ ...connectedStore, integration_state: canonicalState('synchronizing') }]));
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    // The store card's own badge still tells the truth from the additive block.
    // This store has synchronized before, so a running sync is a refresh.
    expect((await screen.findAllByText('Refreshing', { exact: true })).length).toBeGreaterThan(0);
    expect(screen.queryByText('Synchronizing', { exact: true })).not.toBeInTheDocument();
  });

  it('a store that has never completed a sync reads Synchronizing, not Refreshing', async () => {
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
      if (String(url).includes('/integration-states')) return Promise.reject(new Error('offline'));
      return Promise.resolve(storesResponse([{ ...connectedStore, last_synced_at: null, integration_state: canonicalState('synchronizing') }]));
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect((await screen.findAllByText('Synchronizing', { exact: true })).length).toBeGreaterThan(0);
    expect(screen.queryByText('Refreshing', { exact: true })).not.toBeInTheDocument();
  });

  it('no store records and no canonical states renders Not Connected (honest empty state)', async () => {
    mockApi({ stores: [], states: [] });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText('No Store Connected')).toBeInTheDocument();
    expect(screen.getByText('Not Connected', { exact: true })).toBeInTheDocument();
  });
});

describe('Shopify integrations store list (failure + retry)', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('shows an honest failure and performs a visible refetch on Retry', async () => {
    let complete: (value: ReturnType<typeof storesResponse>) => void;
    let storesCalls = 0;
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
    if (String(url).includes('/integration-states')) return Promise.resolve(statesResponse([]));
      storesCalls += 1;
      // First store-list call fails; the Retry call hangs until resolved.
      if (storesCalls === 1) return Promise.reject(new Error('offline'));
      return new Promise(resolve => { complete = resolve; });
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Connection status unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('button', { name: 'Retrying…' })).toBeDisabled();
    complete!(storesResponse([]));
    expect(await screen.findByText('No Store Connected')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'WooCommerce' })).not.toBeInTheDocument();
  });

  it('reports a repeated retry failure', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
    if (String(url).includes('/integration-states')) return Promise.resolve(statesResponse([]));
      return Promise.reject(new Error('offline'));
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    // mount: /integration-states + /stores; retry click: /stores again.
    await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.queryByText('No Store Connected')).not.toBeInTheDocument();
  });
  const disconnectedStore = {
    id: '11111111-1111-4111-8111-111111111111', platform: 'shopify', shop_domain: 'revluma-test-store-v1.myshopify.com',
    status: 'disconnected', installed_at: '2026-10-29', connection_status: 'disconnected', connection_state: 'authorization_required',
    setup_status: 'disconnected', sync_status: 'failed', reconnect_eligible: true,
    diagnostic: { reason_code: 'AUTHORIZATION_REQUIRED', severity: 'error', explanation: 'Your Shopify connection needs to be renewed. Reconnect your store to restore access.', merchant_action_required: true, recommended_action: 'reconnect', retry_eligible: false, reconnect_eligible: true },
    diagnostics: {
      connection: { authorization: 'verification_unavailable', authorization_verified_at: null },
      webhooks: { registration: { complete: false }, delivery: { status: 'no_evidence', note: 'No delivery evidence.' } },
      synchronization: { status: 'failed', attempt_count: 1, required_resources_complete: false, resources: [
        { resource: 'products', required: true, status: 'ok', retrieved_record_count: 8, persisted_record_count: 8, pagination_complete: true, last_successful_sync: '2026-11-01', error_code: null },
        { resource: 'orders', required: true, status: 'failed', retrieved_record_count: null, persisted_record_count: null, pagination_complete: false, last_successful_sync: null, error_code: 'SHOPIFY_AUTHORIZATION_REQUIRED' },
      ] },
    },
  };

  it('starts a store-bound reconnect and prevents duplicate submissions', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/stores') return storesResponse([disconnectedStore]) as never;
      return { ok: true, status: 200, data: { success: true, redirectUrl: 'https://revluma-test-store-v1.myshopify.com/admin/oauth/authorize?state=secure' } } as never;
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify reconnect required')).toBeInTheDocument();
    expect(screen.queryByText('Your store is ready!')).not.toBeInTheDocument();
    const reconnect = screen.getByRole('button', { name: 'Reconnect Shopify' });
    fireEvent.click(reconnect);
    fireEvent.click(reconnect);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/shopify/install', { shop: disconnectedStore.shop_domain, store_id: disconnectedStore.id, mode: 'reconnect' }));
    expect(get.mock.calls.filter(([path]) => path === '/shopify/install')).toHaveLength(1);
  });

  it('explains a rejected Shopify callback in plain language with a reference', async () => {
    mockApi({ stores: [] });
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shopify=error&reason=session_expired&stage=oauth_state_validation&reference=0f8fad5b-d9cb-469f-a165-70867728950e&shop=shop.myshopify.com']}><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify Connection Timed Out')).toBeInTheDocument();
    expect(screen.getByText(/Nothing was changed\. Click Connect Shopify to try again\. Reference: 0f8fad5b-d9cb-469f-a165-70867728950e\./)).toBeInTheDocument();
    expect(screen.queryByText(/oauth state validation/i)).not.toBeInTheDocument();
  });

  it('confirms a successful Shopify return even though the URL cleanup refreshes the store list', async () => {
    const get = mockApi({ stores: [connectedStore], states: [canonicalState('connected')] });
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shopify=authorized&shop=shop.myshopify.com']}><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify Store Connected')).toBeInTheDocument();
    expect(screen.queryByText('Connection Could Not Be Verified')).not.toBeInTheDocument();
    expect(get.mock.calls.filter(([path]) => path === '/stores').length).toBeGreaterThanOrEqual(2);
  });

  it('shows success, not an error, when a reloaded callback finds the store connected', async () => {
    mockApi({ stores: [connectedStore], states: [canonicalState('connected')] });
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shopify=error&reason=already_processed&reference=0f8fad5b-d9cb-469f-a165-70867728950e&shop=shop.myshopify.com']}><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify Store Connected')).toBeInTheDocument();
    expect(screen.queryByText('This Approval Was Already Used')).not.toBeInTheDocument();
  });

  it('never restores cached connected UI after a failed reconnect callback', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(storesResponse([{ ...disconnectedStore, connection_state: 'reconnect_failed', diagnostic: { ...disconnectedStore.diagnostic, reason_code: 'TOKEN_EXCHANGE_FAILED' } }]));
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shopify=reconnect_failed&shop=revluma-test-store-v1.myshopify.com']}><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify reconnect required')).toBeInTheDocument();
    expect(screen.queryByText('Your store is ready!')).not.toBeInTheDocument();
    expect(screen.queryByText('Shopify Store Connected')).not.toBeInTheDocument();
  });

  it('shows actual resource failures and preserves independent product results', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(storesResponse([disconnectedStore]));
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'View diagnostics' }));
    expect(await screen.findByText('Resource coverage')).toBeInTheDocument();
    expect(screen.getByText(/Products · required/)).toBeInTheDocument();
    expect(screen.getByText(/Connected · 8 retrieved/)).toBeInTheDocument();
    expect(screen.getByText(/Connection needs attention/)).toBeInTheDocument();
    expect(screen.getByText(/not progress estimates/)).toBeInTheDocument();
  });
});

describe('Task 214 — secure reconnect, diagnostics and truthful resource state', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  // A tenant-owned store whose authorization needs renewal; webhooks/sync are
  // independent evidence. The diagnostics block is the authoritative shape.
  const disconnectedStore = {
    id: '11111111-1111-4111-8111-111111111111', platform: 'shopify', shop_domain: 'revluma-test-store-v1.myshopify.com',
    status: 'disconnected', installed_at: '2026-10-29', connection_status: 'disconnected', connection_state: 'authorization_required',
    setup_status: 'disconnected', sync_status: 'failed', reconnect_eligible: true,
    diagnostic: { reason_code: 'AUTHORIZATION_REQUIRED', severity: 'error', explanation: 'Your Shopify connection needs to be renewed. Reconnect your store to restore access.', merchant_action_required: true, recommended_action: 'reconnect', retry_eligible: false, reconnect_eligible: true },
    diagnostics: {
      connection: { authorization: 'verification_unavailable', authorization_verified_at: null },
      webhooks: { registration: { complete: false }, delivery: { status: 'no_evidence', note: 'No delivery evidence.' } },
      synchronization: { status: 'failed', attempt_count: 1, required_resources_complete: false, resources: [
        { resource: 'products', required: true, status: 'ok', retrieved_record_count: 8, persisted_record_count: 8, pagination_complete: true, last_successful_sync: '2026-11-01', error_code: null },
        { resource: 'orders', required: true, status: 'failed', retrieved_record_count: null, persisted_record_count: null, pagination_complete: false, last_successful_sync: null, error_code: 'SHOPIFY_AUTHORIZATION_REQUIRED' },
      ] },
    },
  };

  it('starts a store-bound reconnect and prevents duplicate submissions', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (String(path).includes('/integration-states')) return statesResponse([]) as never;
      if (path === '/stores') return storesResponse([disconnectedStore]) as never;
      // /shopify/install (reconnect) returns a provider redirect.
      return { ok: true, status: 200, data: { success: true, redirectUrl: 'https://revluma-test-store-v1.myshopify.com/admin/oauth/authorize?state=secure' } } as never;
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify reconnect required')).toBeInTheDocument();
    expect(screen.queryByText('Your store is ready!')).not.toBeInTheDocument();
    const reconnect = screen.getByRole('button', { name: 'Reconnect Shopify' });
    fireEvent.click(reconnect);
    fireEvent.click(reconnect);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/shopify/install', { shop: disconnectedStore.shop_domain, store_id: disconnectedStore.id, mode: 'reconnect' }));
    expect(get.mock.calls.filter(([path]) => path === '/shopify/install')).toHaveLength(1);
  });

  it('never restores cached connected UI after a failed reconnect callback', async () => {
    // A stale optimistic cache must not override the authoritative failed state.
    sessionStorage.setItem('revluma:integration-store-status:v1', JSON.stringify([{ ...disconnectedStore, connection_status: 'connected', connection_state: 'connected', setup_status: 'complete' }]));
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (String(path).includes('/integration-states')) return statesResponse([]) as never;
      return storesResponse([{ ...disconnectedStore, connection_state: 'reconnect_failed', diagnostic: { ...disconnectedStore.diagnostic, reason_code: 'TOKEN_EXCHANGE_FAILED' } }]) as never;
    });
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shopify=reconnect_failed&shop=revluma-test-store-v1.myshopify.com']}><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify reconnect required')).toBeInTheDocument();
    expect(screen.queryByText('Your store is ready!')).not.toBeInTheDocument();
  });

  it('shows actual resource failures and preserves independent product results', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (String(path).includes('/integration-states')) return statesResponse([]) as never;
      return storesResponse([disconnectedStore]) as never;
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'View diagnostics' }));
    expect(await screen.findByText('Resource coverage')).toBeInTheDocument();
    expect(screen.getByText(/Products · required/)).toBeInTheDocument();
    expect(screen.getByText(/Connected · 8 retrieved/)).toBeInTheDocument();
    expect(screen.getByText(/Connection needs attention/)).toBeInTheDocument();
    expect(screen.getByText(/not progress estimates/)).toBeInTheDocument();
  });
});

describe('Arriving from a Shopify install link', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('opens Connect Shopify with the store Shopify sent, so the merchant does not retype it', async () => {
    mockApi();
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shop=live-merchant.myshopify.com&hmac=abc&timestamp=1']}><Integrations /></MemoryRouter>);
    await waitFor(() => expect(document.getElementById('shopify-domain')).not.toBeNull());
    expect((document.getElementById('shopify-domain') as HTMLInputElement).value).toBe('live-merchant');
  });

  it('does not open it when that store is already connected', async () => {
    mockApi({ stores: [connectedStore], states: [canonicalState('connected')] });
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shop=shop.myshopify.com&hmac=abc']}><Integrations /></MemoryRouter>);
    expect(await screen.findAllByText(/shop\.myshopify\.com/)).not.toHaveLength(0);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(document.getElementById('shopify-domain')).toBeNull();
  });

  it('ignores a value that is not a myshopify domain', async () => {
    window.sessionStorage.clear();
    mockApi();
    render(<MemoryRouter initialEntries={['/dashboard/integrations?shop=evil.example.com']}><Integrations /></MemoryRouter>);
    expect(await screen.findAllByText(/Shopify/)).not.toHaveLength(0);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(document.getElementById('shopify-domain')).toBeNull();
  });

  it('auto-opens Connect Shopify from sessionStorage.revluma_scanned_shop when ?shop= is absent', async () => {
    window.sessionStorage.setItem('revluma_scanned_shop', 'scanned-brand.myshopify.com');
    window.sessionStorage.setItem('revluma_scan_id', 'scanned-brand-12345678');
    mockApi();
    render(<MemoryRouter initialEntries={['/dashboard/integrations']}><Integrations /></MemoryRouter>);
    await waitFor(() => expect(document.getElementById('shopify-domain')).not.toBeNull());
    expect((document.getElementById('shopify-domain') as HTMLInputElement).value).toBe('scanned-brand');
    expect(window.sessionStorage.getItem('revluma_scanned_shop')).toBeNull();
  });

  it('opens Connect Shopify with domain guidance instead of corrupting input when revluma_scanned_shop is a custom domain', async () => {
    window.sessionStorage.setItem('revluma_scanned_shop', 'casa-carlini.com');
    mockApi();
    render(<MemoryRouter initialEntries={['/dashboard/integrations']}><Integrations /></MemoryRouter>);
    await waitFor(() => expect(document.getElementById('shopify-domain')).not.toBeNull());
    expect((document.getElementById('shopify-domain') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/Scanned/i)).toHaveTextContent('casa-carlini.com');
  });
});

describe('Integrations page stays responsive while a store is being set up', () => {
  const settingUpStore = { ...connectedStore, setup_status: 'in_progress', sync_status: 'in_progress' };

  beforeEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('bounds the store list request so a spinner can never run forever', async () => {
    const spy = mockApi({ stores: [connectedStore], states: [canonicalState('connected')] });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    await screen.findByText('1 Shopify store connected');
    const storeCall = spy.mock.calls.find(([url]) => url === '/stores');
    expect(storeCall?.[2]).toMatchObject({ timeoutMs: 15_000 });
  });

  it('a slow background refresh is never cancelled by the next poll and never brings back "Checking status"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let slow = false;
    let storeCalls = 0;
    let resolveSlow: ((value: unknown) => void) | null = null;
    const slowSignals: (AbortSignal | undefined)[] = [];
    vi.spyOn(api, 'get').mockImplementation((url: string, _params?: unknown, options?: { signal?: AbortSignal }) => {
      if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
      if (String(url).includes('/integration-states')) return Promise.resolve(statesResponse([canonicalState('synchronizing')]));
      storeCalls += 1;
      if (!slow) return Promise.resolve(storesResponse([settingUpStore]));
      slowSignals.push(options?.signal);
      // Every later answer is slower than the poll interval.
      return new Promise((resolve) => { resolveSlow = resolve; }) as never;
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    await screen.findByText('1 Shopify store connected');
    await vi.advanceTimersByTimeAsync(100);
    slow = true;
    const baseline = storeCalls;

    await vi.advanceTimersByTimeAsync(5_000);
    expect(storeCalls).toBe(baseline + 1);
    // Two more poll ticks while the slow answer is still outstanding.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(storeCalls).toBe(baseline + 1);
    expect(slowSignals[0]?.aborted).toBe(false);
    expect(screen.queryByText('Checking status')).not.toBeInTheDocument();
    expect(screen.queryByText('Loading saved connection…')).not.toBeInTheDocument();
    expect(screen.getByText('1 Shopify store connected')).toBeInTheDocument();

    resolveSlow!(storesResponse([connectedStore]));
    expect(await screen.findByText('Your store is ready!')).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('a failed background refresh keeps the last verified list on screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let failing = false;
    let storeCalls = 0;
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/funnel/pixel')) {
      return Promise.resolve({
        ok: true, status: 200,
        data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
      });
    }
    if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
      if (String(url).includes('/integration-states')) return Promise.resolve(statesResponse([canonicalState('synchronizing')]));
      storeCalls += 1;
      return failing ? Promise.reject(new Error('timeout')) : Promise.resolve(storesResponse([settingUpStore]));
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    await screen.findByText('1 Shopify store connected');
    await vi.advanceTimersByTimeAsync(100);
    failing = true;
    const baseline = storeCalls;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(storeCalls).toBe(baseline + 1);
    expect(screen.queryByText('Saved connections unavailable')).not.toBeInTheDocument();
    expect(screen.getByText('1 Shopify store connected')).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('a background refresh of a synchronized store does not start setup polling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spy = mockApi({ stores: [{ ...connectedStore, sync_refreshing: true }], states: [canonicalState('synchronizing')] });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText(/refreshing your store data in the background/)).toBeInTheDocument();
    const before = spy.mock.calls.filter(([url]) => url === '/stores').length;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(spy.mock.calls.filter(([url]) => url === '/stores').length).toBe(before);
    vi.useRealTimers();
  });

});

describe('Storefront insight placement', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('shows the pixel control without opening diagnostics', async () => {
    // The pixel is the only way to measure checkout drop-off, and it was
    // installed on zero stores because the control lived inside the "Shopify
    // setup" modal (opened by "View diagnostics"). That is three disclosures
    // deep, so no merchant ever found it. This test pins the placement: the
    // control must be reachable on the page itself.
    mockApi({ stores: [connectedStore], states: [canonicalState('connected')] });
    render(<MemoryRouter><Integrations /></MemoryRouter>);

    // No dialog is open.
    expect(screen.queryByRole('dialog')).toBeNull();

    // The card is on the page, inside the store card, and offers the action.
    const card = await screen.findByRole('region', { name: 'Storefront insight' });
    expect(card).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Turn on storefront insight' })).toBeEnabled();

    // It must not be inside any modal that a diagnostics click would open.
    expect(card.closest('[role="dialog"]')).toBeNull();
  });

  it('does not show the pixel control for a disconnected store', async () => {
    mockApi({
      stores: [{ ...connectedStore, connection_status: 'disconnected' }],
      states: [canonicalState('disconnected')],
    });
    render(<MemoryRouter><Integrations /></MemoryRouter>);
    await screen.findByText(/Connect Your Store/i);
    expect(screen.queryByRole('region', { name: 'Storefront insight' })).toBeNull();
  });
});

describe('Shopify disconnect and live revocation sync', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('refreshes Integrations into disconnected state when StoreConnectionCheck discovers SHOPIFY_AUTHORIZATION_INVALID', async () => {
    let revoked = false;
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/connection-check')) {
        revoked = true;
        return Promise.resolve({
          ok: true, status: 200,
          data: {
            success: true,
            data: {
              contract_version: 'rev-connection-check-v1',
              store_id: 'shop',
              overall: 'error',
              checked_at: '2026-12-08T12:00:00Z',
              duration_ms: 420,
              checks: [
                { id: 'connection', status: 'error', title: 'Shopify connection', code: 'SHOPIFY_AUTHORIZATION_INVALID', action: 'reconnect', message: 'Shopify did not accept Revluma’s access.' },
              ],
            },
          },
        });
      }
      if (String(url).includes('/funnel/pixel')) {
        return Promise.resolve({
          ok: true, status: 200,
          data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
        });
      }
      if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
      if (String(url).includes('/integration-states')) {
        return Promise.resolve(statesResponse([canonicalState(revoked ? 'authorization_revoked' : 'connected')]));
      }
      return Promise.resolve(storesResponse([
        revoked
          ? { ...connectedStore, connection_status: 'disconnected', reconnect_eligible: true }
          : connectedStore,
      ]));
    });

    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText('0 Shopify stores connected')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Reconnect Shopify/i })).toBeInTheDocument();
  });

  it('allows disconnecting a connected Shopify store with inline confirmation', async () => {
    let disconnected = false;
    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/funnel/pixel')) {
        return Promise.resolve({
          ok: true, status: 200,
          data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
        });
      }
      if (String(url).includes('/stores/journey')) return Promise.resolve(journeyResponse);
      if (String(url).includes('/integration-states')) {
        return Promise.resolve(statesResponse([canonicalState(disconnected ? 'disconnected' : 'connected')]));
      }
      return Promise.resolve(storesResponse([
        disconnected
          ? { ...connectedStore, connection_status: 'disconnected', reconnect_eligible: true }
          : connectedStore,
      ]));
    });
    const postSpy = vi.spyOn(api, 'post').mockImplementation(async (url: string) => {
      if (url === '/shopify/disconnect') {
        disconnected = true;
        return { ok: true, status: 200, data: { success: true, data: { store_id: 'shop', connection_state: 'disconnected' } } } as never;
      }
      return { ok: true, status: 200, data: { success: true } } as never;
    });

    render(<MemoryRouter><Integrations /></MemoryRouter>);
    const disconnectBtn = await screen.findByRole('button', { name: 'Disconnect' });
    fireEvent.click(disconnectBtn);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm disconnect' }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/shopify/disconnect', { store_id: 'shop' }));
    expect(await screen.findByText('0 Shopify stores connected')).toBeInTheDocument();
  });

  it('keeps MerchantJourneyStatus synchronized when polled sync/integration states settle', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let phase: 'running' | 'completed' = 'running';
    let journeyCalls = 0;

    vi.spyOn(api, 'get').mockImplementation((url: string) => {
      if (String(url).includes('/stores/journey')) {
        journeyCalls += 1;
        const state = phase === 'running' ? 'authorization_required' : 'returning_merchant';
        const title = phase === 'running' ? 'Shopify authorization is required again' : 'Welcome back';
        return Promise.resolve({
          ok: true, status: 200,
          data: {
            success: true,
            data: {
              contract_version: 'rev-merchant-journey-v1',
              organization_id: 'org-1',
              selected_store_id: 'shop',
              selected: {
                state, title, explanation: 'Authoritative status explanation.',
                next_route: phase === 'running' ? '/dashboard/integrations' : '/dashboard/overview',
                can_enter_workspace: phase === 'completed',
                store: { id: 'shop', shop_domain: 'shop.myshopify.com' },
                required_resources: [{ resource: 'orders', state: phase === 'running' ? 'running' : 'succeeded', pagination_complete: phase === 'completed' }],
                limited_capabilities: [],
              },
              stores: [{ id: 'shop', shop_domain: 'shop.myshopify.com', state, can_enter_workspace: phase === 'completed' }],
            },
          },
        });
      }
      if (String(url).includes('/sync-progress')) {
        const jobStatus = phase === 'running' ? 'running' : 'completed';
        return Promise.resolve({
          ok: true, status: 200,
          data: {
            success: true,
            data: {
              contract_version: 'rev-sync-progress-v1',
              store: { id: 'shop', shop_domain: 'shop.myshopify.com' },
              job: {
                id: 'job-1', status: jobStatus, reason: 'x', started_at: '2026-12-08T14:48:28Z',
                updated_at: '2026-12-08T14:51:31Z', completed_at: phase === 'completed' ? '2026-12-08T14:51:31Z' : null,
                heartbeat_at: '2026-12-08T14:50:00Z', stalled: false, stall_threshold_seconds: 7200,
              },
              overall: {
                stage: phase === 'running' ? 'orders_sync' : 'completed',
                work: { total_units: phase === 'completed' ? 10 : null, completed_units: phase === 'completed' ? 10 : 0, failed_units: 0, remaining_units: phase === 'completed' ? 0 : null, total_known: phase === 'completed' },
                records: { retrieved: 10, persisted: 10 },
                measurable: phase === 'completed', estimated: false, percent: phase === 'completed' ? 100 : null,
              },
              domains: [
                { domain: 'products', required: true, status: 'ok', work: { total_units: 5, completed_units: 5, failed_units: 0, remaining_units: 0, total_known: true }, records: { discovered: 5, persisted: 5, pages_completed: 1, pagination_complete: true }, checkpoint_available: true, error_code: null, percent: 100, failure: null },
                { domain: 'orders', required: true, status: phase === 'running' ? 'running' : 'ok', work: { total_units: phase === 'completed' ? 5 : null, completed_units: phase === 'completed' ? 5 : 0, failed_units: 0, remaining_units: phase === 'completed' ? 0 : null, total_known: phase === 'completed' }, records: { discovered: 5, persisted: 5, pages_completed: 1, pagination_complete: phase === 'completed' }, checkpoint_available: true, error_code: null, percent: phase === 'completed' ? 100 : null, failure: null },
                { domain: 'abandoned_checkouts', required: true, status: 'ok', work: { total_units: 1, completed_units: 1, failed_units: 0, remaining_units: 0, total_known: true }, records: { discovered: 1, persisted: 1, pages_completed: 1, pagination_complete: true }, checkpoint_available: true, error_code: null, percent: 100, failure: null },
              ],
              retry: { actionable: false, scope: 'all', reason_code: null, retry_eligible: false, manual_retry_eligible: false, merchant_action_required: false, next_step: 'none', next_eligible_at: null, attempt: 0, max_auto_attempts: 5, backoff_exhausted: false },
            },
          },
        });
      }
      if (String(url).includes('/funnel/pixel')) {
        return Promise.resolve({
          ok: true, status: 200,
          data: { success: true, data: { state: 'not_installed', missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null } },
        });
      }
      if (String(url).includes('/integration-states')) {
        return Promise.resolve(statesResponse([canonicalState(phase === 'running' ? 'synchronizing' : 'connected')]));
      }
      return Promise.resolve(storesResponse([
        phase === 'running'
          ? { ...connectedStore, setup_status: 'in_progress', sync_status: 'in_progress' }
          : connectedStore,
      ]));
    });

    render(<MemoryRouter><Integrations /></MemoryRouter>);
    expect(await screen.findByText('Shopify authorization is required again')).toBeInTheDocument();
    const initialJourneyCalls = journeyCalls;

    phase = 'completed';
    await vi.advanceTimersByTimeAsync(4_500);

    await waitFor(() => expect(screen.getByText('Welcome back')).toBeInTheDocument());
    expect(journeyCalls).toBeGreaterThan(initialJourneyCalls);
    vi.useRealTimers();
  });

  it('links to live privacy security section and shows accurate live automation capabilities without deferred or read-only copy', async () => {
    mockApi({ stores: [], states: [] });
    render(<MemoryRouter><Integrations /></MemoryRouter>);

    const learnMore = await screen.findByRole('link', { name: /Learn more/i });
    expect(learnMore).toHaveAttribute('href', 'https://getrevluma.com/pages/privacyPolicy#security');
    expect(document.body.innerHTML).not.toContain('revlumaai.com');
    expect(document.body.textContent).not.toMatch(/automated recovery is deferred|read[\s-]?only/i);
    expect(document.body.textContent).toMatch(/Cart Recovery/i);
    expect(document.body.textContent).toMatch(/Watchdog/i);
    expect(document.body.textContent).toMatch(/Discount Shield/i);
    expect(document.body.textContent).toMatch(/Flow triggers/i);
  });
});
