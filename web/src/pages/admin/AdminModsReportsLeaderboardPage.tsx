import { ModsSubTabs } from "./AdminLayout";
import { ModsStatsPanel } from "./mods-stats";

export default function AdminModsReportsLeaderboardPage() {
  return (
    <div className="flex flex-col gap-4">
      <ModsSubTabs />
      <ModsStatsPanel mode="reports" />
    </div>
  );
}
