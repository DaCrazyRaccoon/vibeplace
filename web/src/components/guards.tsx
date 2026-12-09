/**
 * Route guards: RequireAuth / RequireRole.
 * - Unauthenticated → redirect to /login (with return-to ?r=).
 * - Wrong role → deliberate 403 page explaining the required role,
 *   never an empty dashboard.
 */
import { useEffect, type ReactNode } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { ShieldAlert } from "lucide-react";
import { useAuthStore } from "@/stores/auth";
import { StatusScreen } from "@/components/StatusScreen";
import { LoadingState } from "@/components/ui/state";
import { Button } from "@/components/ui/button";
import { roleSatisfies } from "@/lib/roles";
import { useT } from "@/i18n";

function useRequireReady() {
  const status = useAuthStore((s) => s.status);
  const refresh = useAuthStore((s) => s.refresh);
  useEffect(() => {
    if (status === "idle") void refresh();
  }, [status, refresh]);
  return status;
}

/** Redirect to the sign-in page, returning here afterwards. */
function LoginRedirect() {
  const location = useLocation();
  const returnTo = encodeURIComponent(location.pathname + location.search);
  // <Navigate> renders nothing, so it carries no aria-label (audit F3-16).
  return <Navigate to={`/login?r=${returnTo}`} replace />;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useRequireReady();

  if (status === "idle" || status === "loading") return <LoadingState />;
  if (status === "unauthenticated") return <LoginRedirect />;
  return <>{children}</>;
}

export function RequireRole({
  role,
  children,
}: {
  role: "moderator" | "admin" | "owner";
  children: ReactNode;
}) {
  const status = useRequireReady();
  const user = useAuthStore((s) => s.user);

  if (status === "idle" || status === "loading") return <LoadingState />;
  if (status === "unauthenticated" || !user) return <LoginRedirect />;
  if (!roleSatisfies(user.role, role)) {
    return <ForbiddenPage requiredRole={role} />;
  }
  return <>{children}</>;
}

export function ForbiddenPage({ requiredRole }: { requiredRole: "moderator" | "admin" | "owner" }) {
  const t = useT();
  const user = useAuthStore((s) => s.user);
  return (
    <StatusScreen
      className="min-h-[60dvh] justify-center p-8"
      tone="danger"
      icon={<ShieldAlert className="size-7" aria-hidden />}
      title={t("guards.forbidden.title")}
      body={t("guards.forbidden.body", { role: requiredRole })}
      action={
        <>
          {user ? (
            <p className="text-sm text-text-muted">
              {t("guards.forbidden.yourRole", { name: user.name, role: user.role })}
            </p>
          ) : null}
          {/* A router link like every other page: no full reload (audit R-72). */}
          <Button asChild variant="outline">
            <Link to="/">{t("common.backToMap")}</Link>
          </Button>
        </>
      }
    />
  );
}
