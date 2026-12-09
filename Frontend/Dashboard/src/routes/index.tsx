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
import PlaceholderPage from "../pages/PlaceholderPage";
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
import SettingsPlaceholder from "../pages/settings/SettingsPlaceholder";
import Automation from "../pages/settings/Automation";
import WatchdogChannelsPage from "../pages/settings/WatchdogChannelsPage";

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
        <Route path="rev-intell"     element={<RevIntell />} />
        <Route path="rev-intell/:conversationId" element={<RevIntell />} />
        <Route path="integrations"  element={<Integrations />} />
        <Route path="watchdog"      element={<Watchdog />} />
        <Route path="payout-reports" element={<PayoutReports />} />
        <Route path="cart-recovery" element={<CartRecovery />} />
        <Route path="customers"     element={<Customers />} />
        <Route path="campaigns"     element={<PlaceholderPage title="Campaigns"     description="Create and manage your marketing campaigns" />} />
        <Route path="analytics"     element={<PlaceholderPage title="Analytics"     description="Deep dive into your store performance" />} />
        <Route path="beta"          element={<PlaceholderPage title="Beta Features" description="Early access to new Revluma features" />} />
        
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
          <Route path="ai" element={<SettingsPlaceholder title="AI Settings" />} />
          <Route path="automation" element={<Automation />} />
          <Route path="customer-data" element={<SettingsPlaceholder title="Customer Data" />} />
          {/* analytics is already defined above, but settings/analytics is separate */}
          <Route path="analytics" element={<SettingsPlaceholder title="Analytics Settings" />} />
          
          {/* Communication */}
          <Route path="communication" element={<WatchdogChannelsPage />} />
          <Route path="email" element={<WatchdogChannelsPage title="Email Alert Routing" subtitle="Send real-time Watchdog incidents straight to your ops & founder inbox." focusChannel="email" />} />
          <Route path="sms" element={<SettingsPlaceholder title="SMS Settings" />} />
          <Route path="whatsapp" element={<WatchdogChannelsPage title="WhatsApp Watchdog Alerts" subtitle="Receive immediate WhatsApp alerts when checkout, theme publishes, or paid ads break." focusChannel="whatsapp" />} />
          
          {/* Developers */}
          <Route path="api-keys" element={<SettingsPlaceholder title="API Keys" />} />
          <Route path="webhooks" element={<WatchdogChannelsPage title="Slack & Signed Webhooks" subtitle="Deliver signed Watchdog webhook JSON & Slack incident blocks in real time." focusChannel="all" />} />
          <Route path="feature-flags" element={<SettingsPlaceholder title="Feature Flags" />} />
          
          {/* Security & System */}
          <Route path="security" element={<SettingsPlaceholder title="Security" />} />
          <Route path="privacy" element={<SettingsPlaceholder title="Privacy" />} />
          <Route path="compliance" element={<SettingsPlaceholder title="Compliance" />} />
          <Route path="domains" element={<SettingsPlaceholder title="Domains" />} />
          <Route path="backups" element={<SettingsPlaceholder title="Backups" />} />
          <Route path="audit-log" element={<SettingsPlaceholder title="Audit Log" />} />
          <Route path="data-export" element={<SettingsPlaceholder title="Data Export" />} />
          <Route path="danger-zone" element={<DangerZone />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export default DashboardRoutes;
