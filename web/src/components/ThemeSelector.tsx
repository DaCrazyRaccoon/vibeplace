/**
 * Light / Dark / System selector. Used in the Layout top bar and in the map
 * account menu.
 */
import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme, type ThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

const MODES: Array<{ mode: ThemeMode; labelKey: "theme.light" | "theme.dark" | "theme.system"; icon: typeof Sun }> = [
  { mode: "light", labelKey: "theme.light", icon: Sun },
  { mode: "dark", labelKey: "theme.dark", icon: Moon },
  { mode: "system", labelKey: "theme.system", icon: Monitor },
];

export function ThemeSelector({ className }: { className?: string }) {
  const { mode, setThemeMode } = useTheme();
  const t = useT();
  return (
    <div
      role="radiogroup"
      aria-label={t("theme.label")}
      className={cn("flex items-center rounded-lg border border-border bg-surface-raised p-0.5", className)}
    >
      {MODES.map(({ mode: m, labelKey, icon: Icon }) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          title={t(labelKey)}
          onClick={() => setThemeMode(m)}
          className={cn(
            "flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md px-2 text-sm transition-colors",
            mode === m
              ? "bg-primary text-primary-foreground"
              : "text-text-muted hover:bg-surface-sunken hover:text-text",
          )}
        >
          <Icon className="size-4" aria-hidden />
          <span className="sr-only">{t(labelKey)}</span>
        </button>
      ))}
    </div>
  );
}
