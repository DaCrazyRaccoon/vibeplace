/**
 * Generic stub page for routes that have no real page yet (the legal pages,
 * payment return, Twitch migration, and the audit-log and ban-wave tools in
 * real mode; audit L-25).
 */
import type { ReactNode } from "react";
import { Construction } from "lucide-react";
import { API_MODE } from "@/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useT, type TranslationKey } from "@/i18n";

export function StubPage({
  titleKey,
  children,
}: {
  titleKey: TranslationKey;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-lg bg-info-bg text-primary">
              <Construction className="size-5" aria-hidden />
            </div>
            <div>
              <CardTitle>{t(titleKey)}</CardTitle>
              <CardDescription>{t("stub.body")}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {children}
          <p className="text-xs text-text-muted">{t("stub.apiHint", { mode: API_MODE })}</p>
        </CardContent>
      </Card>
    </div>
  );
}
