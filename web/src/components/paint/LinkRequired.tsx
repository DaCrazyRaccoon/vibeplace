/**
 * Group F: an account that must link before it can paint sees this notice in
 * place of the paint toolbar, the way a signed-out visitor sees the sign-in
 * notice. The rule is in link-required.ts.
 */
import { Link } from "react-router";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { LINK_SECTION_PATH } from "./link-required";

export function LinkRequiredNotice({ className }: { className?: string }) {
  const t = useT();
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2 p-2", className)} role="status">
      <Link2 className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{t("linking.paint.notice")}</span>
      <Button asChild size="sm" className="touch-manipulation select-none max-sm:h-11">
        <Link to={LINK_SECTION_PATH}>{t("linking.paint.action")}</Link>
      </Button>
    </div>
  );
}
