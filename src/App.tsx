import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthProvider } from './lib/AuthContext';
import { ToastProvider } from './lib/ToastContext';
import ProtectedRoute from './components/ProtectedRoute';
import PublicGate from './components/PublicGate';
import ScrollToTop from './components/ScrollToTop';
import Layout from './components/Layout';
import MakerOnly from './components/MakerOnly';
import OfflineSender from './components/OfflineSender';
import BootHold, { BootStart } from './components/BootHold';
import { PageSkeleton } from './components/Skeleton';
import './styles/global.scss';

// Login is the first thing every visitor sees, so it stays in the main bundle.
// Everything behind auth is split per route: a cashier who only opens the POS
// shouldn't have to download Recharts, the CSV importer and the OCR engine
// before the till will open.
import Login from './pages/Login';
import CheckEmail from './pages/CheckEmail';

// The public marketing site. Each page is its own lazy chunk, same as every
// authenticated route below — a logged-out visitor's first paint shouldn't
// pull in the app bundle, and a logged-in dashboard load shouldn't pull in
// marketing copy either.
const Home = lazy(() => import('./marketing/pages/Home'));
const Product = lazy(() => import('./marketing/pages/Product'));
const Pricing = lazy(() => import('./marketing/pages/Pricing'));
const Faq = lazy(() => import('./marketing/pages/Faq'));
const Terms = lazy(() => import('./marketing/pages/Terms'));
const Privacy = lazy(() => import('./marketing/pages/Privacy'));

const AcceptInvite = lazy(() => import('./pages/AcceptInvite'));
const JoinTeam = lazy(() => import('./pages/JoinTeam'));
const PaymentDone = lazy(() => import('./pages/PaymentDone'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Sales = lazy(() => import('./pages/Sales'));
const Quotes = lazy(() => import('./pages/Quotes'));
const Deliveries = lazy(() => import('./pages/Deliveries'));
const Purchases = lazy(() => import('./pages/Purchases'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Production = lazy(() => import('./pages/Production'));
const FinishedGoods = lazy(() => import('./pages/FinishedGoods'));
const Expenses = lazy(() => import('./pages/Expenses'));
const Customers = lazy(() => import('./pages/Customers'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const StockMovement = lazy(() => import('./pages/StockMovement'));
const Reports = lazy(() => import('./pages/Reports'));
const StockAlerts = lazy(() => import('./pages/StockAlerts'));
const Insights = lazy(() => import('./pages/Insights'));
const Settings = lazy(() => import('./pages/Settings'));
const POS = lazy(() => import('./pages/POS'));
const ImportData = lazy(() => import('./pages/ImportData'));
const PlatformOverview = lazy(() => import('./pages/admin/PlatformOverview'));
const PlatformTenants = lazy(() => import('./pages/admin/PlatformTenants'));
const PlatformTenantDetail = lazy(() => import('./pages/admin/PlatformTenantDetail'));
const PlatformPayments = lazy(() => import('./pages/admin/PlatformPayments'));
const PlatformSupport = lazy(() => import('./pages/admin/PlatformSupport'));
const PlatformTicketThread = lazy(() => import('./pages/admin/PlatformTicketThread'));
const PlatformErrors = lazy(() => import('./pages/admin/PlatformErrors'));
const Support = lazy(() => import('./pages/Support'));
const SupportThread = lazy(() => import('./pages/SupportThread'));
const MatchPayment = lazy(() => import('./pages/MatchPayment'));
const MoneyReceived = lazy(() => import('./pages/MoneyReceived'));
const OfflineSales = lazy(() => import('./pages/OfflineSales'));
const StockCount = lazy(() => import('./pages/StockCount'));
const Deposits = lazy(() => import('./pages/Deposits'));
const DailyReport = lazy(() => import('./pages/DailyReport'));
const Staff = lazy(() => import('./pages/Staff'));
const Money = lazy(() => import('./pages/Money'));
const Reconcile = lazy(() => import('./pages/Reconcile'));
const Profile = lazy(() => import('./pages/Profile'));
const Transfers = lazy(() => import('./pages/Transfers'));
const Batches = lazy(() => import('./pages/Batches'));
const Audit = lazy(() => import('./pages/Audit'));
const Assistant = lazy(() => import('./pages/Assistant'));
const CashAhead = lazy(() => import('./pages/CashAhead'));
const Passport = lazy(() => import('./pages/Passport'));
const PassportVerify = lazy(() => import('./pages/PassportVerify'));
// Development-only design preview of the three role dashboards (sample
// data, no sign-in). The constant condition is resolved at build time, so
// the route and its chunk are dropped from production builds.
const DashboardPreview = process.env.NODE_ENV === 'development'
  ? lazy(() => import('./dev/DashboardPreview'))
  : null;
// Same idea for the signed-in frame (top bar, sidebar, cashier till bar):
//   /__dev/shell?role=admin|sales|inventory|accounts|cashier&type=retail|manufacturing
const ShellPreview = process.env.NODE_ENV === 'development'
  ? lazy(() => import('./dev/ShellPreview'))
  : null;

// Inner boundary so the sidebar and topbar stay on screen while the next
// page's code downloads. A new one per section, so a tap on the menu answers
// at once with the outline of that page instead of appearing to do nothing.
function PageLoad({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const [, first, second] = pathname.split('/');
  return (
    <Suspense key={first === 'platform' ? `platform/${second ?? ''}` : first} fallback={<PageSkeleton path={pathname} />}>
      {children}
    </Suspense>
  );
}

export default function App() {
  return (
    <ToastProvider>
    <AuthProvider>
      <BootStart />
      <OfflineSender />
      <BrowserRouter>
        <ScrollToTop />
        <Suspense fallback={<BootHold />}>
          <Routes>
            <Route element={<PublicGate />}>
              <Route path="/" element={<Home />} />
              <Route path="/product" element={<Product />} />
              <Route path="/pricing" element={<Pricing />} />
              <Route path="/faq" element={<Faq />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/privacy" element={<Privacy />} />
            </Route>
            <Route path="/login" element={<Login />} />
            <Route path="/check-email" element={<CheckEmail />} />
            <Route path="/accept-invite" element={<AcceptInvite />} />
            <Route path="/passport/:token" element={<PassportVerify />} />
            <Route path="/join/:inviteId" element={<JoinTeam />} />
            <Route path="/paid" element={<PaymentDone />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            {DashboardPreview && <Route path="/__dev/dashboards" element={<DashboardPreview />} />}
            {ShellPreview && <Route path="/__dev/shell" element={<ShellPreview />} />}
            <Route
              path="/*"
              element={
                <ProtectedRoute>
                  <Layout>
                    <PageLoad>
                      <Routes>
                        <Route path="/dashboard" element={<Dashboard />} />
                        <Route path="/sales" element={<Sales />} />
                        <Route path="/quotes" element={<Quotes />} />
                        <Route path="/deliveries" element={<Deliveries />} />
                        <Route path="/purchases" element={<Purchases />} />
                        <Route path="/inventory" element={<MakerOnly><Inventory /></MakerOnly>} />
                        <Route path="/production" element={<MakerOnly><Production /></MakerOnly>} />
                        <Route path="/finished-goods" element={<FinishedGoods />} />
                        <Route path="/expenses" element={<Expenses />} />
                        <Route path="/customers" element={<Customers />} />
                        <Route path="/suppliers" element={<Suppliers />} />
                        <Route path="/stock-movement" element={<StockMovement />} />
                        <Route path="/reports" element={<Reports />} />
                        <Route path="/reports/cash-ahead" element={<CashAhead />} />
                        <Route path="/reports/daily" element={<DailyReport />} />
                        <Route path="/reports/:kind" element={<Reports />} />
                        <Route path="/stock-alerts" element={<StockAlerts />} />
                        <Route path="/insights" element={<Insights />} />
                        <Route path="/passport" element={<Passport />} />
                        <Route path="/pos" element={<POS />} />
                        <Route path="/import" element={<ImportData />} />
                        <Route path="/platform" element={<PlatformOverview />} />
                        <Route path="/platform/tenants" element={<PlatformTenants />} />
                        <Route path="/platform/tenants/:id" element={<PlatformTenantDetail />} />
                        <Route path="/platform/payments" element={<PlatformPayments />} />
                        <Route path="/platform/support" element={<PlatformSupport />} />
                        <Route path="/platform/support/:id" element={<PlatformTicketThread />} />
                        <Route path="/platform/errors" element={<PlatformErrors />} />
                        <Route path="/support" element={<Support />} />
                        <Route path="/support/:id" element={<SupportThread />} />
                        <Route path="/match-payment" element={<MatchPayment />} />
                        <Route path="/money-received" element={<MoneyReceived />} />
                        <Route path="/offline-sales" element={<OfflineSales />} />
                        <Route path="/money" element={<Money />} />
                        <Route path="/money/statements/:id" element={<Reconcile />} />
                        <Route path="/stock-count" element={<StockCount />} />
                        <Route path="/stock-count/:id" element={<StockCount />} />
                        <Route path="/deposits" element={<Deposits />} />
                        <Route path="/staff" element={<Staff />} />
                        <Route path="/transfers" element={<Transfers />} />
                        <Route path="/batches" element={<Batches />} />
                        <Route path="/profile" element={<Profile />} />
                        <Route path="/settings" element={<Settings />} />
                        <Route path="/audit" element={<Audit />} />
                        <Route path="/assistant" element={<Assistant />} />
                      </Routes>
                    </PageLoad>
                  </Layout>
                </ProtectedRoute>
              }
            />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </AuthProvider>
    </ToastProvider>
  );
}
