import { ModsSubTabs } from "./AdminLayout";
import { ModsStatsPanel } from "./mods-stats";

export default function AdminModsLeaderboardPage() {
  return (
    <div className="flex flex-col gap-4">
      <ModsSubTabs />
      <ModsStatsPanel mode="tickets" />
    </div>
  );
}
