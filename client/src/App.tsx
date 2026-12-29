import { Switch, Route, Router, useLocation, Redirect } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { useEffect } from "react";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/lib/auth";
import { AppShell } from "@/components/app-shell";
import NotFound from "@/pages/not-found";
import TicketsPage from "@/pages/tickets";
import NewTicketPage from "@/pages/new-ticket";
import { TeamTasksPage, WorkflowsPage } from "@/components/workflows";
import TicketDetailPage from "@/pages/ticket-detail";
import AssetsPage from "@/pages/assets";
import { ApprovalInbox } from "@/components/procurement";
import {KnowledgePage} from "@/components/workspace-tools";
import DocumentsPage from "@/pages/documents";
import ReportsPage from "@/pages/reports";
import CouncilReportPage from "@/pages/council";
import ManagerPage from "@/pages/manager";
import ReviewPage from "@/pages/review";
import ApproversPage from "@/pages/approvers";
import HealthPage from "@/pages/health";
import OutagesPage from "@/pages/outages";
import SettingsPage from "@/pages/settings";
import { AccountPage, AgentsPage, CannedPage } from "@/pages/admin";
import { TemplatesPage } from "@/pages/templates";
import { TechServicesPage } from "@/pages/tech-services";
import { MyTicketsPage, MySignInPage, MyTicketPage } from "@/pages/my";
import { DiagnosticsPage, ApprovePage, LoginPage, PortalPage, StatusPage, ServiceStatusPage } from "@/pages/public";
import { AutomationPage } from "@/pages/automation";
import { BudgetsPage } from "@/pages/budgets";
import { VendorsPage } from "@/pages/vendors";
import { PublicSafetyPage } from "@/pages/public-safety";
import { ProjectsPage, ChangesPage, ProblemsPage, ContractsPage } from "@/pages/itsm";
import { WallboardPage, StatusBoardPage } from "@/pages/wallboard";
import MaintenancePage from "@/pages/maintenance";
import SystemsPage from "@/pages/systems";
import { AccessPage, AuditPage, MfaSetupScreen, RecurringPage } from "@/pages/operations";

function Guard({ area, children }: { area: string; children: JSX.Element }) {
  const { can } = useAuth();
  if (can(area)) return children;
  return (
    <div className="mx-auto max-w-md p-10 text-center" data-testid="no-access">
      <h1 className="text-lg font-semibold">No access</h1>
      <p className="mt-2 text-sm text-muted-foreground">Your role does not include this part of the help desk. Ask an admin if you need it.</p>
    </div>
  );
}
const G = (area: string, C: React.ComponentType) => () => (<Guard area={area}><C /></Guard>);
const GTickets = G("tickets", TicketsPage), GNew = G("tickets", NewTicketPage), GDetail = G("tickets", TicketDetailPage);

function AgentRoutes() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  return (
    <AppShell>
      <Switch>
        <Route path="/" component={GTickets} />
        <Route path="/login">
          <Redirect to="/" />
        </Route>
        <Route path="/queue/:view" component={GTickets} />
        <Route path="/views/:id" component={GTickets} />
        <Route path="/new" component={GNew} />
        <Route path="/tickets/:id" component={GDetail} />
        <Route path="/assets" component={G("assets", AssetsPage)} />
        <Route path="/approvals" component={G("finance", ApprovalInbox)} />
        <Route path="/access" component={G("access", AccessPage)} />
        <Route path="/knowledge" component={G("knowledge", KnowledgePage)}/>
        <Route path="/documents" component={G("knowledge", DocumentsPage)} />
        <Route path="/documents/:id" component={G("knowledge", DocumentsPage)} />
        <Route path="/tasks" component={G("workflows", TeamTasksPage)} />
        <Route path="/workflows" component={G("workflows", WorkflowsPage)} />
        <Route path="/projects" component={G("projects", ProjectsPage)} />
        <Route path="/changes" component={G("projects", ChangesPage)} />
        <Route path="/problems" component={G("projects", ProblemsPage)} />
        <Route path="/contracts" component={G("finance", ContractsPage)} />
        <Route path="/automation" component={G("automation", AutomationPage)} />
        <Route path="/budgets" component={G("finance", BudgetsPage)} />
        <Route path="/vendors" component={G("finance", VendorsPage)} />
        <Route path="/public-safety" component={G("publicsafety", PublicSafetyPage)} />
        <Route path="/tech-services" component={G("assets", TechServicesPage)} />
        <Route path="/outages" component={G("tickets", OutagesPage)} />
        <Route path="/maintenance" component={G("tickets", MaintenancePage)} />
        <Route path="/systems" component={G("tickets", SystemsPage)} />
        <Route path="/review" component={G("tickets", ReviewPage)} />
        <Route path="/manager" component={G("reports", ManagerPage)} />
        <Route path="/reports/council" component={G("reports", CouncilReportPage)} />
        <Route path="/reports" component={G("reports", ReportsPage)} />
        <Route path="/canned" component={G("canned", CannedPage)} />
        <Route path="/account" component={AccountPage} />
        {isAdmin ? <Route path="/settings" component={SettingsPage} /> : null}
        {isAdmin ? <Route path="/approvers" component={ApproversPage} /> : null}
        {isAdmin ? <Route path="/agents" component={AgentsPage} /> : null}
        {isAdmin ? <Route path="/recurring" component={RecurringPage} /> : null}
        {isAdmin ? <Route path="/templates" component={TemplatesPage} /> : null}
        {isAdmin ? <Route path="/audit" component={AuditPage} /> : null}
        {isAdmin ? <Route path="/health" component={HealthPage} /> : null}
        <Route component={NotFound} />
      </Switch>
    </AppShell>
  );
}

import { MaintenanceBanner } from "@/components/maintenance-banner";
function Gate() {
  const [location] = useLocation();
  const { user, loading, mfaSetupRequired } = useAuth();
  // Public pages work without an account
  if (location === "/submit") return <PortalPage />;
  if (location === "/service-status") return <ServiceStatusPage />;
  if (location.startsWith("/approve/"))
    return (
      <Switch>
        <Route path="/approve/:id/:token" component={ApprovePage} />
      </Switch>
    );
  if (location === "/my" || location.startsWith("/my/"))
    return (
      <Switch>
        <Route path="/my" component={MyTicketsPage} />
        <Route path="/my/signin/:token" component={MySignInPage} />
        <Route path="/my/:id" component={MyTicketPage} />
      </Switch>
    );
  if (location.startsWith("/diag/"))
    return (
      <Switch>
        <Route path="/diag/:id/:token" component={DiagnosticsPage} />
      </Switch>
    );
  if (location.startsWith("/status/"))
    return (
      <Switch>
        <Route path="/status/:id/:key" component={StatusPage} />
        <Route path="/status/:id/:key/:act" component={StatusPage} />
      </Switch>
    );
  if (loading) return <div className="flex h-screen items-center justify-center text-sm text-muted-foreground">Loading...</div>;
  if (!user) return <LoginPage />;
  if (mfaSetupRequired) return <MfaSetupScreen />;
  if (location === "/wallboard/status" || location.startsWith("/wallboard/status?")) return <StatusBoardPage />;
  if (location === "/wallboard" || location.startsWith("/wallboard?")) return <WallboardPage />;
  return <AgentRoutes />;
}

/** Keeps the browser tab in step when an admin changes the name or logo. The server already sets both on page load. */
function TabBranding() {
  const { data: cfg } = useQuery<{ appName: string; iconUrl?: string | null }>({ queryKey: ["/api/public/config"] });
  useEffect(() => {
    if (!cfg) return;
    document.title = cfg.appName;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const icon = cfg.iconUrl || "/icon-192.png";
    if (link && link.getAttribute("href") !== icon && (cfg.iconUrl || link.getAttribute("href")?.startsWith("/icon-"))) link.setAttribute("href", icon);
  }, [cfg]);
  return null;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <TabBranding />
        <AuthProvider>
          <Router hook={useHashLocation}>
            <Gate />
          <MaintenanceBanner />
          </Router>
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
