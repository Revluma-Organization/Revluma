import { Route, Routes, Navigate } from "react-router-dom";
import { DashboardLayout } from "../components/layout/DashboardLayout";
import Overview from "../pages/Overview";
import TodaysBrief from "../pages/TodaysBrief";
import StorePerformance from "../pages/StorePerformance";
import RevIntell from "../pages/RevIntell";
import Integrations from "../pages/Integrations";
import CartRecovery from "../pages/CartRecovery";
import Watchdog from "../pages/Watchdog";
import NetProfit from "../pages/NetProfit";
import Customers from "../pages/Customers";
import NotFound from "../pages/NotFound";
import Checkout from "../pages/Checkout";
import PayoutReports from "../pages/PayoutReports";


// Settings Pages
import SettingsLayout, { SettingsIndex } from "../pages/settings/SettingsLayout";
import Profile from "../pages/settings/Profile";
import DangerZone from "../pages/settings/DangerZone";
import Organization from "../pages/settings/Organization";
import Branding from "../pages/settings/Branding";
import Notifications from "../pages/settings/Notifications";
import ActiveSessions from "../pages/settings/ActiveSessions";
import SupportAccess from "../pages/settings/SupportAccess";
import Subscription from "../pages/settings/Subscription";
import PaymentMethods from "../pages/settings/PaymentMethods";
import InvoiceHistory from "../pages/settings/InvoiceHistory";
import BillingOverview from "../pages/settings/BillingOverview";
import Automation from "../pages/settings/Automation";
import WatchdogChannelsPage from "../pages/settings/WatchdogChannelsPage";

/**
 * Every route below renders a real page. There are no `alert()` waitlist traps,
 * no timed fake zeros and no "coming soon" cards: a URL that a merchant can
 * reach — from the sidebar, the command palette, a bookmark or a support
 * reply — either works or lands somewhere that works.
 *
 * Routes that used to exist but have no built page permanently redirect to the
 * closest real screen instead of a placeholder. Redirects (not removal) keep
 * old bookmarks and emails landing on something useful.
 */
export function DashboardRoutes() {
  return (
    <Routes>
      <Route path="checkout" element={<Checkout />} />
      <Route element={<DashboardLayout />}>
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview"      element={<Overview />} />
        {/* Brief and performance were bands inside the Command Center; they are
            now their own screens. Their own routes rather than `?section=`
            deep links: each is a destination a merchant navigates *to*, not a
            view of the overview, and a real route gives it a title, a
            bookmarkable URL and its own place in the sidebar. */}
        <Route path="brief"         element={<TodaysBrief />} />
        <Route path="performance"   element={<StorePerformance />} />
        <Route path="net-profit"    element={<NetProfit />} />
        <Route path="rev-intell"    element={<RevIntell />} />
        <Route path="rev-intell/:conversationId" element={<RevIntell />} />
        <Route path="integrations"  element={<Integrations />} />
        <Route path="watchdog"      element={<Watchdog />} />
        <Route path="payout-reports" element={<PayoutReports />} />
        <Route path="cart-recovery" element={<CartRecovery />} />
        <Route path="customers"     element={<Customers />} />

        {/* Unbuilt surfaces. Campaigns belong in Cart Recovery until a campaign
            builder ships; there is no separate analytics screen because the
            Command Center, Today's Brief and Store Performance already carry
            the store's numbers; Beta Features was a nav-only promise. */}
        <Route path="campaigns" element={<Navigate to="/dashboard/cart-recovery" replace />} />
        <Route path="analytics" element={<Navigate to="/dashboard/performance" replace />} />
        <Route path="beta"      element={<Navigate to="/dashboard/overview" replace />} />

        {/* Settings Routes */}
        <Route path="settings" element={<SettingsLayout />}>
          <Route index element={<SettingsIndex />} />
          <Route path="profile" element={<Profile />} />

          {/* Account */}
          {/* Preferences was removed; send old links and bookmarks to Settings. */}
          <Route path="preferences" element={<Navigate to="/dashboard/settings" replace />} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="notification" element={<Notifications />} />
          <Route path="active-sessions" element={<ActiveSessions />} />
          <Route path="support-access" element={<SupportAccess />} />

          {/* Workspace */}
          <Route path="organization" element={<Organization />} />
          {/* Members and roles are not offered yet; old links land on Settings. */}
          <Route path="team" element={<Navigate to="/dashboard/settings" replace />} />
          <Route path="roles" element={<Navigate to="/dashboard/settings" replace />} />
          <Route path="branding" element={<Branding />} />

          {/* Billing */}
          <Route path="billing" element={<BillingOverview />} />
          <Route path="subscription" element={<Subscription />} />
          <Route path="payment-methods" element={<PaymentMethods />} />
          <Route path="invoices" element={<InvoiceHistory />} />
          <Route path="invoice-history" element={<InvoiceHistory />} />

          {/* Intelligence & Automation */}
          <Route path="automation" element={<Automation />} />

          {/* Communication — every channel that has a real page. */}
          <Route path="communication" element={<WatchdogChannelsPage />} />
          <Route path="email" element={<WatchdogChannelsPage title="Email Alert Routing" subtitle="Send real-time Watchdog incidents straight to your ops & founder inbox." focusChannel="email" />} />
          <Route path="whatsapp" element={<WatchdogChannelsPage title="WhatsApp Watchdog Alerts" subtitle="Receive immediate WhatsApp alerts when checkout, theme publishes, or paid ads break." focusChannel="whatsapp" />} />
          <Route path="webhooks" element={<WatchdogChannelsPage title="Slack & Signed Webhooks" subtitle="Deliver signed Watchdog webhook JSON & Slack incident blocks in real time." focusChannel="all" />} />

          {/* Unbuilt settings pages redirect to the page that actually holds the
              setting today, instead of rendering a "Coming Soon" card. */}
          <Route path="ai" element={<Navigate to="/dashboard/settings/automation" replace />} />
          <Route path="customer-data" element={<Navigate to="/dashboard/settings/support-access" replace />} />
          <Route path="analytics" element={<Navigate to="/dashboard/settings/notifications" replace />} />
          <Route path="sms" element={<Navigate to="/dashboard/settings/notifications" replace />} />
          <Route path="api-keys" element={<Navigate to="/dashboard/settings" replace />} />
          <Route path="feature-flags" element={<Navigate to="/dashboard/settings" replace />} />
          <Route path="security" element={<Navigate to="/dashboard/settings/active-sessions" replace />} />
          <Route path="privacy" element={<Navigate to="/dashboard/settings/support-access" replace />} />
          <Route path="compliance" element={<Navigate to="/dashboard/settings" replace />} />
          <Route path="domains" element={<Navigate to="/dashboard/integrations" replace />} />
          <Route path="backups" element={<Navigate to="/dashboard/settings" replace />} />
          <Route path="audit-log" element={<Navigate to="/dashboard/settings/active-sessions" replace />} />
          <Route path="data-export" element={<Navigate to="/dashboard/settings/danger-zone" replace />} />
          <Route path="danger-zone" element={<DangerZone />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export default DashboardRoutes;
