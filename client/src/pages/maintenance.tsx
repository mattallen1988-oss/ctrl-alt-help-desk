import { PageHeader } from "@/components/common";
import { MaintenancePanel } from "@/components/maintenance-panel";

export default function MaintenancePage() {
  return (
    <div className="flex flex-col">
      <PageHeader title="Maintenance" description="Planned downtime. A notice shows on the request portal and in the help desk while a window is coming up or running." />
      <div className="px-4 md:px-6"><MaintenancePanel /></div>
    </div>
  );
}
