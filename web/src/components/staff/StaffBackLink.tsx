/** The back arrow of the moderation pages, and the tracker that feeds it (lib/staff-back.ts). */
import { useEffect } from "react";
import { Link, useLocation } from "react-router";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { useStaffBack } from "@/lib/staff-back";

export function StaffBackTracker() {
  const { pathname, search } = useLocation();
  const visit = useStaffBack((s) => s.visit);
  useEffect(() => visit(pathname, search), [visit, pathname, search]);
  return null;
}

/** `fallback`: where to go when the page was opened directly. */
export function StaffBackLink({ fallback = "/moderation" }: { fallback?: string }) {
  const t = useT();
  const { pathname } = useLocation();
  const origin = useStaffBack((s) => s.origins[pathname]);
  return (
    <Button asChild variant="ghost" size="icon" className="max-sm:size-11" aria-label={t("common.back")}>
      <Link to={origin ?? fallback}>
        <ArrowLeft className="size-4" aria-hidden />
      </Link>
    </Button>
  );
}
