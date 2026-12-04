/**
 * `/login/rules` — community ruleset, readable any time (linked from the
 * shell footer, the map's About dialog, and the registration agreement).
 * Server contract: GET /checkrobots → per-instance allow/deny flags
 * (+extraRules free text). The rule sentences match the original openplace
 * frontend word for word, including its visibility quirks: the political
 * rule only shows when ALLOWED, the VPN rule only when disallowed, and the
 * excessive-traffic rule always shows. Falls back to a friendly static
 * note when the fetch fails.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  AlertTriangle,
  Bot,
  Flag,
  Handshake,
  KeyRound,
  MessageSquareWarning,
  Paintbrush,
  ScrollText,
  ShieldAlert,
  Wifi,
} from "lucide-react";
import { api } from "@/api";
import type { CheckRobotsRules } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/state";
import { useT, type TranslationKey } from "@/i18n";

/** One rendered rule line: icon + the old frontend's exact sentence. */
interface RuleLine {
  icon: React.ReactNode;
  labelKey: TranslationKey;
}

function ruleLines(rules: CheckRobotsRules): RuleLine[] {
  const cls = "size-4 shrink-0 text-primary";
  const lines: RuleLine[] = [
    {
      icon: <KeyRound className={cls} aria-hidden />,
      labelKey: rules.isMultiAccountAllowed
        ? "auth.rules.multiAccount.allowed"
        : "auth.rules.multiAccount.denied",
    },
    {
      icon: <MessageSquareWarning className={cls} aria-hidden />,
      labelKey: rules.isOffensiveContentAllowed
        ? "auth.rules.offensiveContent.allowed"
        : "auth.rules.offensiveContent.denied",
    },
    {
      icon: <ShieldAlert className={cls} aria-hidden />,
      labelKey: rules.isExplicitContentAllowed
        ? "auth.rules.explicitContent.allowed"
        : "auth.rules.explicitContent.denied",
    },
    {
      icon: <Paintbrush className={cls} aria-hidden />,
      labelKey: rules.isGriefingAllowed ? "auth.rules.griefing.allowed" : "auth.rules.griefing.denied",
    },
    {
      icon: <Handshake className={cls} aria-hidden />,
      labelKey: rules.isKindGriefingAllowed
        ? "auth.rules.kindGriefing.allowed"
        : "auth.rules.kindGriefing.denied",
    },
  ];
  if (rules.isPoliticalGriefingAllowed) {
    lines.push({
      icon: <Flag className={cls} aria-hidden />,
      labelKey: "auth.rules.politicalGriefing.allowed",
    });
  }
  if (!rules.isVPNAllowed) {
    lines.push({ icon: <Wifi className={cls} aria-hidden />, labelKey: "auth.rules.vpn.denied" });
  }
  lines.push({
    icon: <Bot className={cls} aria-hidden />,
    labelKey: rules.isBottingAllowed ? "auth.rules.botting.allowed" : "auth.rules.botting.denied",
  });
  lines.push({
    icon: <AlertTriangle className={cls} aria-hidden />,
    labelKey: "auth.rules.traffic",
  });
  return lines;
}

export default function RulesPage() {
  const t = useT();
  const [rules, setRules] = useState<CheckRobotsRules | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    api
      .checkRobots()
      .then((r) => alive && setRules(r))
      .catch(() => alive && setFailed(true))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 self-start items-center justify-center rounded-lg bg-info-bg text-primary">
              <ScrollText className="size-5" aria-hidden />
            </div>
            <div>
              <CardTitle>{t("auth.rules.title")}</CardTitle>
              <CardDescription>{t("auth.rules.intro")}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {loading ? (
            <LoadingState />
          ) : failed || !rules ? (
            <p className="text-sm text-text-muted">{t("auth.rules.fallback")}</p>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {ruleLines(rules).map((line) => (
                <li key={line.labelKey} className="flex items-baseline gap-2.5 text-sm">
                  <span className="translate-y-0.5">{line.icon}</span>
                  <span className="flex-1">{t(line.labelKey)}</span>
                </li>
              ))}
            </ul>
          )}
          {rules?.extraRules ? (
            <div className="rounded-lg border border-border bg-surface-raised p-3">
              <h2 className="mb-1 text-sm font-semibold">{t("auth.rules.extra")}</h2>
              <p className="whitespace-pre-wrap text-sm text-text-muted">{rules.extraRules}</p>
            </div>
          ) : null}
          <Button asChild>
            <Link to="/">{t("auth.rules.continue")}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
