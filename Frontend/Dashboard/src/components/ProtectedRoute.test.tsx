import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ProtectedRoute } from "./ProtectedRoute";
import { useAuthStore } from "@/store/authStore";
import { LOGIN_PATH } from "@/lib/auth/constants";

describe("ProtectedRoute", () => {
  beforeEach(() => {
    useAuthStore.setState({
      user: null,
      csrfToken: null,
      isHydrated: true,
      loading: false,
      error: null,
      sessionVerified: false,
    });
  });

  it("renders children when authenticated", () => {
    useAuthStore.setState({
      user: {
        id: "1",
        email: "a@b.com",
        full_name: "Ada",
        role: "admin",
        tenant_id: "t1",
        email_verified: true,
        onboarding_status: "completed",
      },
      csrfToken: "token",
      sessionVerified: true,
      isHydrated: true,
    });

    render(
      <MemoryRouter>
        <ProtectedRoute>
          <div>Secret dashboard</div>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByText("Secret dashboard")).toBeInTheDocument();
  });

  it("redirects unauthenticated users to login", () => {
    const replace = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        pathname: "/dashboard/overview",
        search: "",
        replace,
      },
    });

    render(
      <MemoryRouter initialEntries={["/dashboard/overview"]}>
        <ProtectedRoute>
          <div>Secret dashboard</div>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.queryByText("Secret dashboard")).toBeNull();
    expect(replace).toHaveBeenCalledWith(
      expect.stringContaining(LOGIN_PATH),
    );
  });

  it("does not flash protected content while hydrating", () => {
    useAuthStore.setState({ isHydrated: false, user: null, csrfToken: null });

    render(
      <MemoryRouter>
        <ProtectedRoute>
          <div>Secret dashboard</div>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.queryByText("Secret dashboard")).toBeNull();
    expect(screen.getByLabelText("Loading session")).toBeInTheDocument();
  });
});

it('does not render persisted permissions before the session is verified', () => {
  useAuthStore.setState({ user: { id: 'u', email: 'owner@example.test', full_name: 'Owner', role: 'owner', tenant_id: 'A', email_verified: true, onboarding_status: 'completed' }, csrfToken: 'old-token', isHydrated: true, sessionVerified: false });
  render(<MemoryRouter><ProtectedRoute><div>Unverified management controls</div></ProtectedRoute></MemoryRouter>);
  expect(screen.queryByText('Unverified management controls')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Loading session')).toBeInTheDocument();
});

it('waits for standalone Shopify cookie session bootstrap when ?shopify=connected is present', () => {
  const replace = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { pathname: '/dashboard', search: '?shopify=connected&shop=demo.myshopify.com', replace },
  });
  useAuthStore.setState({
    user: null,
    csrfToken: null,
    isHydrated: true,
    sessionVerified: false,
    shopifyBootstrapAttempted: false,
  });

  render(
    <MemoryRouter initialEntries={['/dashboard?shopify=connected&shop=demo.myshopify.com']}>
      <ProtectedRoute>
        <div>Secret dashboard</div>
      </ProtectedRoute>
    </MemoryRouter>,
  );

  expect(screen.getByLabelText('Loading session')).toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
});

it('waits for standalone Shopify cookie session bootstrap when ?shop=demo.myshopify.com is present on admin reopen', () => {
  const replace = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { pathname: '/dashboard', search: '?shop=demo.myshopify.com', replace },
  });
  useAuthStore.setState({
    user: null,
    csrfToken: null,
    isHydrated: true,
    sessionVerified: false,
    shopifyBootstrapAttempted: false,
  });

  render(
    <MemoryRouter initialEntries={['/dashboard?shop=demo.myshopify.com']}>
      <ProtectedRoute>
        <div>Secret dashboard</div>
      </ProtectedRoute>
    </MemoryRouter>,
  );

  expect(screen.getByLabelText('Loading session')).toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
});
