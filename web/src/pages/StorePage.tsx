/**
 * `/store?tab=upgrades|colours|flags` — spend droplets. Server contract:
 * POST /purchase {product:{id, amount?, variant?}} with the catalog
 * 70 (+5 max charges, 500) / 80 (+30 charges, 500) / 100 (paid color, 2000,
 * variant 32..63) / 110 (flag, 20000, variant 1..251); POST /flag/equip/:id
 * (0 unequips). Real-money droplet packs are NOT offered — the backend has no
 * payment provider. All balances re-read from /me after each purchase.
 */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Droplets, ImagePlus, Paintbrush, Search, Zap } from "lucide-react";
import { api, ApiError } from "@/api";
import {
  PRODUCT_FLAG,
  PRODUCT_MAX_CHARGES,
  PRODUCT_PAID_COLOR,
  PRODUCT_PAINT_CHARGES,
  STORE_PRODUCTS,
} from "@/api/types";
import { useAuthStore } from "@/stores/auth";
import { PALETTE } from "@/game/palette";
import { COUNTRIES } from "@/game/countries";
import { decodeFlagsBitmap } from "@/game/flags";
import { Flag } from "@/components/map/Flag";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/ui/state";
import { useT } from "@/i18n";

const TABS = ["upgrades", "colours", "flags"] as const;
type StoreTab = (typeof TABS)[number];

function priceOf(productId: number): number {
  return STORE_PRODUCTS.find((p) => p.id === productId)?.price ?? 0;
}

export default function StorePage() {
  const t = useT();
  const [searchParams, setSearchParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [flagFilter, setFlagFilter] = useState<"all" | "owned" | "unowned">("all");

  const tabParam = searchParams.get("tab");
  const tab: StoreTab = (TABS as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as StoreTab)
    : "upgrades";

  const ownedFlags = useMemo(
    () => new Set(decodeFlagsBitmap(user?.flagsBitmap ?? "")),
    [user?.flagsBitmap],
  );

  const paidColors = useMemo(() => PALETTE.filter((c) => c.access === "paid"), []);

  const filteredCountries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COUNTRIES.filter((c) => {
      if (q && !(c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q)) return false;
      if (flagFilter === "owned") return ownedFlags.has(c.id);
      if (flagFilter === "unowned") return !ownedFlags.has(c.id);
      return true;
    });
  }, [query, flagFilter, ownedFlags]);

  if (!user) {
    return <EmptyState title={t("store.signedOut")} />;
  }

  const droplets = user.droplets;

  const purchase = (productId: number, variant?: number) => {
    if (droplets < priceOf(productId)) {
      toast.error(t("store.notEnough"));
      return;
    }
    setBusy(true);
    api
      .purchase({ product: variant === undefined ? { id: productId } : { id: productId, variant } })
      .then(async () => {
        toast.success(t("store.purchase.success"));
        await refresh();
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.isForbidden) toast.error(t("store.notEnough"));
        else toast.error(e instanceof ApiError ? e.message : t("store.purchase.error"));
      })
      .finally(() => setBusy(false));
  };

  const setFlag = (flagId: number) => {
    setBusy(true);
    api
      .equipFlag(flagId)
      .then(async () => {
        toast.success(flagId === 0 ? t("store.unequip.success") : t("store.equip.success"));
        await refresh();
      })
      .catch((e: unknown) => {
        toast.error(e instanceof ApiError ? e.message : t("common.error.title"));
      })
      .finally(() => setBusy(false));
  };

  const upgradeCards = [
    {
      id: PRODUCT_MAX_CHARGES,
      icon: <Zap className="size-5" aria-hidden />,
      name: t("store.upgrades.maxCharges.name"),
      body: t("store.upgrades.maxCharges.body"),
    },
    {
      id: PRODUCT_PAINT_CHARGES,
      icon: <Paintbrush className="size-5" aria-hidden />,
      name: t("store.upgrades.paintCharges.name"),
      body: t("store.upgrades.paintCharges.body"),
    },
  ];

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t("store.title")}</h1>
        <span className="flex items-center gap-1.5 rounded-full border border-border bg-surface-raised px-3 py-1.5 text-sm font-medium">
          <Droplets className="size-4 text-primary" aria-hidden />
          {droplets === 1 ? t("store.balance.one") : t("store.balance", { droplets: droplets.toLocaleString() })}
        </span>
      </div>

      <Tabs value={tab} onValueChange={(value) => setSearchParams({ tab: value }, { replace: true })}>
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="upgrades">{t("store.tabs.upgrades")}</TabsTrigger>
          <TabsTrigger value="colours">{t("store.tabs.colours")}</TabsTrigger>
          <TabsTrigger value="flags">{t("store.tabs.flags")}</TabsTrigger>
        </TabsList>

        <TabsContent value="upgrades" className="mt-4 flex flex-col gap-4">
          {upgradeCards.map((item) => (
            <Card key={item.id}>
              <CardHeader>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-info-bg text-primary">
                      {item.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <CardTitle className="text-base">{item.name}</CardTitle>
                      <CardDescription>{item.body}</CardDescription>
                    </div>
                  </div>
                  <Button
                    className="w-full sm:w-auto"
                    disabled={busy || droplets < priceOf(item.id)}
                    onClick={() => purchase(item.id)}
                  >
                    {t("store.buyFor", { price: priceOf(item.id).toLocaleString() })}
                  </Button>
                </div>
              </CardHeader>
            </Card>
          ))}

          {/* Custom profile picture — bought via the editor flow. */}
          <Card>
            <CardHeader>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-info-bg text-primary">
                    <ImagePlus className="size-5" aria-hidden />
                  </div>
                  <div className="min-w-0 flex-1">
                    <CardTitle className="text-base">{t("store.pfp.title")}</CardTitle>
                    <CardDescription>
                      {t("store.pfp.body")} {t("store.pfp.price", { price: (20_000).toLocaleString() })}
                    </CardDescription>
                  </div>
                </div>
                <Button asChild variant="outline" className="w-full sm:w-auto">
                  <Link to="/profile-picture">{t("store.pfp.open")}</Link>
                </Button>
              </div>
            </CardHeader>
          </Card>
        </TabsContent>

        <TabsContent value="colours" className="mt-4">
          <Card>
            <CardHeader>
              <CardDescription>
                {t("store.colours.body", { price: priceOf(PRODUCT_PAID_COLOR).toLocaleString() })}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 sm:grid-cols-3">
                {paidColors.map((color) => {
                  const owned = (user.extraColorsBitmap & (1 << (color.index - 32))) !== 0;
                  return (
                    <li
                      key={color.index}
                      className="flex items-center gap-2 rounded-lg border border-border p-2"
                    >
                      <span
                        aria-hidden
                        className="size-6 shrink-0 rounded-md border border-border"
                        style={{ backgroundColor: color.hex }}
                      />
                      <span className="flex-1 truncate text-xs font-medium">{color.name}</span>
                      {owned ? (
                        <span className="text-xs text-text-muted">{t("store.owned")}</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || droplets < priceOf(PRODUCT_PAID_COLOR)}
                          onClick={() => purchase(PRODUCT_PAID_COLOR, color.index)}
                        >
                          {t("store.buy")}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="flags" className="mt-4">
          <Card>
            <CardHeader>
              <CardDescription>
                {t("store.flags.body", { price: priceOf(PRODUCT_FLAG).toLocaleString() })}
              </CardDescription>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <div className="relative min-w-48 flex-1">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-muted"
                    aria-hidden
                  />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("store.flags.search")}
                    aria-label={t("store.flags.search")}
                    className="pl-8"
                  />
                </div>
                {/* Owned/unowned filter — flag BONUS applies to every OWNED
                    flag (equipping is cosmetic only). */}
                <div className="flex gap-1" role="group" aria-label={t("store.flags.filter")}>
                  {(["all", "owned", "unowned"] as const).map((value) => (
                    <Button
                      key={value}
                      size="sm"
                      variant={flagFilter === value ? "default" : "outline"}
                      aria-pressed={flagFilter === value}
                      onClick={() => setFlagFilter(value)}
                    >
                      {value === "all"
                        ? t("store.flags.filter.all")
                        : value === "owned"
                          ? t("store.flags.filter.owned")
                          : t("store.flags.filter.unowned")}
                    </Button>
                  ))}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {filteredCountries.length === 0 ? (
                <EmptyState title={t("store.flags.empty")} />
              ) : (
                <ul className="flex max-h-[26rem] flex-col gap-1 overflow-y-auto pr-1">
                  {filteredCountries.map((country) => {
                    const owned = ownedFlags.has(country.id);
                    const equipped = user.equippedFlag === country.id;
                    return (
                      <li
                        key={country.id}
                        className="flex items-center gap-2 rounded-lg border border-border p-2"
                      >
                        {/* The name follows as text: an empty alt, not the name twice (audit B-73). */}
                        <Flag id={country.id} label="" className="h-4 w-6" />
                        <span className="flex-1 truncate text-sm">{country.name}</span>
                        {equipped ? (
                          <>
                            <span className="text-xs text-text-muted">{t("store.equipped")}</span>
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => setFlag(0)}>
                              {t("store.unequip")}
                            </Button>
                          </>
                        ) : owned ? (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => setFlag(country.id)}>
                            {t("store.equip")}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || droplets < priceOf(PRODUCT_FLAG)}
                            onClick={() => purchase(PRODUCT_FLAG, country.id)}
                          >
                            {t("store.buyFor", { price: priceOf(PRODUCT_FLAG).toLocaleString() })}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
