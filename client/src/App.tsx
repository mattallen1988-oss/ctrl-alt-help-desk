import { Switch, Route, Router, useLocation, Redirect } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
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
import ReportsPage from "@/pages/reports";
import SettingsPage from "@/pages/settings";
import { AccountPage, AgentsPage, CannedPage } from "@/pages/admin";
import { TemplatesPage } from "@/pages/templates";
import { MyTicketsPage, MySignInPage, MyTicketPage } from "@/pages/my";
import { ApprovePage, LoginPage, PortalPage, StatusPage } from "@/pages/public";
import { AutomationPage } from "@/pages/automation";
import { BudgetsPage } from "@/pages/budgets";
import { VendorsPage } from "@/pages/vendors";
import { PublicSafetyPage } from "@/pages/public-safety";
import { ProjectsPage, ChangesPage, ProblemsPage, ContractsPage } from "@/pages/itsm";
import { WallboardPage } from "@/pages/wallboard";
import { AccessPage, AuditPage, MfaSetupScreen, RecurringPage } from "@/pages/operations";

function AgentRoutes() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  return (
    <AppShell>
      <Switch>
        <Route path="/" component={TicketsPage} />
        <Route path="/login">
          <Redirect to="/" />
        </Route>
        <Route path="/queue/:view" component={TicketsPage} />
        <Route path="/new" component={NewTicketPage} />
        <Route path="/tickets/:id" component={TicketDetailPage} />
        <Route path="/assets" component={AssetsPage} />
        <Route path="/approvals" component={ApprovalInbox} />
        <Route path="/access" component={AccessPage} />
        <Route path="/knowledge" component={KnowledgePage}/>
        <Route path="/tasks" component={TeamTasksPage} />
        <Route path="/workflows" component={WorkflowsPage} />
        <Route path="/projects" component={ProjectsPage} />
        <Route path="/changes" component={ChangesPage} />
        <Route path="/problems" component={ProblemsPage} />
        <Route path="/contracts" component={ContractsPage} />
        <Route path="/automation" component={AutomationPage} />
        <Route path="/budgets" component={BudgetsPage} />
        <Route path="/vendors" component={VendorsPage} />
        <Route path="/public-safety" component={PublicSafetyPage} />
        <Route path="/reports" component={ReportsPage} />
        <Route path="/canned" component={CannedPage} />
        <Route path="/account" component={AccountPage} />
        {isAdmin ? <Route path="/settings" component={SettingsPage} /> : null}
        {isAdmin ? <Route path="/agents" component={AgentsPage} /> : null}
        {isAdmin ? <Route path="/recurring" component={RecurringPage} /> : null}
        {isAdmin ? <Route path="/templates" component={TemplatesPage} /> : null}
        {isAdmin ? <Route path="/audit" component={AuditPage} /> : null}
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
  if (location === "/wallboard" || location.startsWith("/wallboard?")) return <WallboardPage />;
  return <AgentRoutes />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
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
