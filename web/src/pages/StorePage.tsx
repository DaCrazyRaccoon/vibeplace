/**
 * `/store?tab=upgrades|colours|flags|tools` — spend droplets; the tools tab
 * lists what a level unlocks (nothing to buy there). Server contract:
 * POST /purchase {product:{id, amount?, variant?}} with the catalog
 * 70 (+5 max charges, 500) / 80 (+30 charges, 500) / 100 (paid color, 2000,
 * variant 32..63) / 110 (flag, 20000, variant 1..251); POST /flag/equip/:id
 * (0 unequips). An upgrade takes a quantity (`amount`); a colour or a flag is
 * always one. Real-money droplet packs are NOT offered — the backend has no
 * payment provider. All balances re-read from /me after each purchase.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Check, Droplets, Grid2x2, Grid3x3, ImagePlus, Lock, PaintBucket, Paintbrush, Search, Shapes, Slash, Zap } from "lucide-react";
import { api, ApiError } from "@/api";
import {
  PRODUCT_FLAG,
  PRODUCT_MAX_CHARGES,
  PRODUCT_PAID_COLOR,
  PRODUCT_PAINT_CHARGES,
  STORE_PRODUCTS,
} from "@/api/types";
import { useAuthStore } from "@/stores/auth";
import { PAID_INDICES, PALETTE, colorPrice, isColorUnlocked } from "@/game/palette";
import { usePaletteVersion } from "@/game/use-palette";
import { levelProgress, pixelsForLevel } from "@/game/levels";
import { BUCKET_TOOL_LEVEL, LINE_TOOL_LEVEL, SHAPE_TOOL_LEVEL } from "@/game/tool-unlocks";
import { BRUSH_SIZES } from "@/map/brush";
import { COUNTRIES } from "@/game/countries";
import { decodeFlagsBitmap } from "@/game/flags";
import { Flag } from "@/components/map/Flag";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/ui/state";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropletCost } from "@/components/ui/droplet-cost";
import { useAutoBuy } from "@/lib/auto-buy";
import { MAX_QUANTITY, parseQuantity } from "@/lib/store-quantity";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

const TABS = ["upgrades", "colours", "flags", "tools"] as const;
type StoreTab = (typeof TABS)[number];

/** How long the row a palette swatch linked to stays ringed. */
const HIGHLIGHT_MS = 2500;

function priceOf(productId: number): number {
  return STORE_PRODUCTS.find((p) => p.id === productId)?.price ?? 0;
}

export default function StorePage() {
  const t = useT();
  const [searchParams, setSearchParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  const autoBuy = useAutoBuy((s) => s.enabled);
  const setAutoBuy = useAutoBuy((s) => s.setEnabled);
  /** The upgrade whose auto buy waits for a yes: it would spend droplets at once. */
  const [autoBuyAsk, setAutoBuyAsk] = useState<number | null>(null);
  // The upgrade of the last question: the dialog keeps its text while it closes.
  const [autoBuyAsked, setAutoBuyAsked] = useState<number>(PRODUCT_MAX_CHARGES);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  /** The quantity fields of the upgrades, as typed (product id to text). */
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [flagFilter, setFlagFilter] = useState<"all" | "owned" | "unowned">("all");

  const tabParam = searchParams.get("tab");
  const tab: StoreTab = (TABS as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as StoreTab)
    : "upgrades";

  const ownedFlags = useMemo(
    () => new Set(decodeFlagsBitmap(user?.flagsBitmap ?? "")),
    [user?.flagsBitmap],
  );

  const paletteVersion = usePaletteVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the palette list changes in place; its version keys the memo
  const paidColors = useMemo(() => PAID_INDICES.map((index) => PALETTE[index]!), [paletteVersion]);

  const filteredCountries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COUNTRIES.filter((c) => {
      if (q && !(c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q)) return false;
      if (flagFilter === "owned") return ownedFlags.has(c.id);
      if (flagFilter === "unowned") return !ownedFlags.has(c.id);
      return true;
    });
  }, [query, flagFilter, ownedFlags]);

  // ?colour=<id> (a locked swatch of the palette): that row scrolls into view
  // and is ringed for a moment. A ring takes no room: nothing shifts.
  const colourParam = tab === "colours" ? searchParams.get("colour") : null;
  const [highlightDone, setHighlightDone] = useState<string | null>(null);
  const signedIn = user != null;
  useEffect(() => {
    if (!signedIn || colourParam == null) return;
    const row = document.querySelector<HTMLElement>(`[data-colour-id="${CSS.escape(colourParam)}"]`);
    if (!row) return;
    const calm = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView?.({ block: "center", behavior: calm ? "auto" : "smooth" });
    const timer = window.setTimeout(() => setHighlightDone(colourParam), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [colourParam, signedIn, paletteVersion]);
  const highlighted = colourParam != null && highlightDone !== colourParam ? colourParam : null;

  if (!user) {
    return <EmptyState title={t("store.signedOut")} />;
  }

  const droplets = user.droplets;

  const purchase = (productId: number, variant?: number, amount = 1) => {
    const cost = productId === PRODUCT_PAID_COLOR && variant !== undefined ? colorPrice(variant) : priceOf(productId) * amount;
    if (droplets < cost) {
      toast.error(t("store.notEnough"));
      return;
    }
    setBusy(true);
    api
      .purchase({
        product:
          variant !== undefined ? { id: productId, variant } : amount > 1 ? { id: productId, amount } : { id: productId },
      })
      .then(async () => {
        // A colour is named: a list of 200 rows gives no other sign of which one it was.
        const colour = productId === PRODUCT_PAID_COLOR && variant !== undefined ? PALETTE[variant] : undefined;
        toast.success(colour ? t("store.colours.bought", { name: colour.name }) : t("store.purchase.success"));
        // The typed quantity was for this purchase.
        setQuantities((all) => ({ ...all, [productId]: "1" }));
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

  const pixelsPainted = user?.pixelsPainted ?? 0;
  const level = levelProgress(pixelsPainted).currentLevel;
  const brushLevel = (size: number) => BRUSH_SIZES.find((brush) => brush.size === size)?.level ?? 1;
  const toolCards = [
    { key: "line", level: LINE_TOOL_LEVEL, icon: <Slash className="size-5" aria-hidden />, name: t("store.tools.line.name"), body: t("store.tools.line.body") },
    { key: "shapes", level: SHAPE_TOOL_LEVEL, icon: <Shapes className="size-5" aria-hidden />, name: t("store.tools.shapes.name"), body: t("store.tools.shapes.body") },
    { key: "brush3", level: brushLevel(3), icon: <Grid2x2 className="size-5" aria-hidden />, name: t("store.tools.brush3.name"), body: t("store.tools.brush3.body") },
    { key: "brush5", level: brushLevel(5), icon: <Grid3x3 className="size-5" aria-hidden />, name: t("store.tools.brush5.name"), body: t("store.tools.brush5.body") },
    { key: "bucket", level: BUCKET_TOOL_LEVEL, icon: <PaintBucket className="size-5" aria-hidden />, name: t("store.tools.bucket.name"), body: t("store.tools.bucket.body") },
  ].sort((a, b) => a.level - b.level);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t("store.title")}</h1>
        <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface-raised px-3 py-1.5 text-sm font-medium tabular-nums">
          <Droplets className="size-4 text-primary" aria-hidden />
          {droplets === 1 ? t("store.balance.one") : t("store.balance", { droplets: droplets.toLocaleString() })}
        </span>
      </div>

      <Tabs value={tab} onValueChange={(value) => setSearchParams({ tab: value }, { replace: true })}>
        {/* On a phone each tab is 44 px high: a finger hits it. */}
        <TabsList className="grid w-full grid-cols-4 max-sm:h-auto">
          {TABS.map((value) => (
            <TabsTrigger key={value} value={value} className="max-sm:h-11 max-sm:px-1">
              {t(`store.tabs.${value}`)}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="upgrades" className="mt-4 flex flex-col gap-4">
          {upgradeCards.map((item) => {
            const price = priceOf(item.id);
            const quantity = parseQuantity(quantities[item.id] ?? "1");
            const affordable = Math.min(MAX_QUANTITY, Math.floor(droplets / price));
            const setQuantity = (text: string) => setQuantities((all) => ({ ...all, [item.id]: text }));
            return (
              <Card key={item.id} className={cn(autoBuy.includes(item.id) && "border-primary")}>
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
                    <div className="flex items-center gap-2">
                      <Input
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={4}
                        value={quantities[item.id] ?? "1"}
                        onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ""))}
                        onBlur={() => setQuantity(String(quantity))}
                        aria-label={t("store.quantity", { name: item.name })}
                        className="w-16 shrink-0 text-center tabular-nums"
                      />
                      <Button
                        variant="outline"
                        className="shrink-0"
                        disabled={busy || affordable < 1}
                        onClick={() => setQuantity(String(affordable))}
                      >
                        {t("store.max")}
                      </Button>
                      <Button
                        className="min-w-32 flex-1 sm:flex-none"
                        disabled={busy || droplets < price * quantity}
                        aria-label={t("store.buyFor", { price: (price * quantity).toLocaleString() })}
                        onClick={() => purchase(item.id, undefined, quantity)}
                      >
                        {t("store.buy")}
                        <DropletCost amount={price * quantity} />
                      </Button>
                    </div>
                  </div>
                  {/* The whole line is the target; 40 px high for a finger. */}
                  <label className="-mb-2 flex min-h-10 cursor-pointer select-none items-center gap-2.5 text-sm active:opacity-80 sm:pl-[3.25rem]">
                    <Checkbox
                      checked={autoBuy.includes(item.id)}
                      onCheckedChange={(checked) => {
                        // It spends droplets without a click: the player says yes to that first.
                        if (checked === true) {
                          setAutoBuyAsked(item.id);
                          setAutoBuyAsk(item.id);
                        }
                        else setAutoBuy(item.id, false);
                      }}
                      className="border-text-muted"
                    />
                    {t("store.auto", { price: price.toLocaleString() })}
                  </label>
                </CardHeader>
              </Card>
            );
          })}
          <p className="text-xs text-text-muted">{t("store.auto.device")}</p>
          <ConfirmDialog
            open={autoBuyAsk !== null}
            onOpenChange={(open) => !open && setAutoBuyAsk(null)}
            title={t("store.auto.ask.title", { name: upgradeCards.find((card) => card.id === autoBuyAsked)?.name ?? "" })}
            description={[
              t("store.auto.ask.body", { price: priceOf(autoBuyAsked).toLocaleString() }),
              droplets >= priceOf(autoBuyAsked) ? t("store.auto.ask.now", { droplets: droplets.toLocaleString() }) : "",
              ...autoBuy
                .filter((id) => id !== autoBuyAsked)
                .map((id) => t("store.auto.ask.replaces", { name: upgradeCards.find((card) => card.id === id)?.name ?? "" })),
            ]
              .filter(Boolean)
              .join(" ")}
            confirmLabel={t("store.auto.ask.confirm")}
            onConfirm={() => {
              if (autoBuyAsk !== null) setAutoBuy(autoBuyAsk, true);
              setAutoBuyAsk(null);
            }}
          />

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
                {t(paidColors.length > 0 ? "store.colours.body" : "store.colours.empty")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {paidColors.map((color) => {
                  const owned = isColorUnlocked(color.index, user.extraColorsBitmap);
                  const price = colorPrice(color.index);
                  return (
                    <li
                      key={color.index}
                      data-colour-id={color.index}
                      data-highlighted={highlighted === String(color.index) || undefined}
                      // The ring comes at once and leaves slowly: it answers the click
                      // on the palette, then gets out of the way.
                      className={cn(
                        "flex items-center gap-2 rounded-lg border border-border p-2 ring-2 ring-transparent transition-shadow ease-out motion-reduce:transition-none",
                        highlighted === String(color.index) ? "ring-focus duration-150" : "duration-700",
                      )}
                    >
                      <span
                        aria-hidden
                        className="size-6 shrink-0 rounded-md border border-border"
                        style={{ backgroundColor: color.hex }}
                      />
                      {/* The whole name, on as many lines as it needs: two long names often differ only at the end. */}
                      <span dir="auto" className="min-w-0 flex-1 text-left text-xs font-medium [overflow-wrap:anywhere]">{color.name}</span>
                      {owned ? (
                        // As tall as the button it replaces: buying a colour does not resize its row.
                        <span className="flex h-8 min-w-28 shrink-0 items-center justify-center text-xs text-text-muted max-sm:h-11">{t("store.owned")}</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="min-w-28 shrink-0 max-sm:h-11 max-sm:px-2"
                          aria-label={t(price === 1 ? "store.colours.buy.label.one" : "store.colours.buy.label", { name: color.name, price: price.toLocaleString() })}
                          disabled={busy || droplets < price}
                          onClick={() => purchase(PRODUCT_PAID_COLOR, color.index)}
                        >
                          {t("store.buy")}
                          <DropletCost amount={price} />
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
                            aria-label={t("store.buyFor", { price: priceOf(PRODUCT_FLAG).toLocaleString() })}
                            onClick={() => purchase(PRODUCT_FLAG, country.id)}
                          >
                            {t("store.buy")}
                            <DropletCost amount={priceOf(PRODUCT_FLAG)} />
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
        <TabsContent value="tools" className="mt-4 flex flex-col gap-4">
          <p className="text-sm text-text-muted">{t("store.tools.body", { level: level.toLocaleString() })}</p>
          {toolCards.map((tool) => {
            const unlocked = level >= tool.level;
            const pixelsLeft = Math.max(1, Math.ceil(pixelsForLevel(tool.level) - pixelsPainted));
            return (
              <Card key={tool.key}>
                <CardHeader>
                  <div className="flex items-center gap-3">
                    <div
                      className={cn(
                        "flex size-10 shrink-0 items-center justify-center rounded-lg",
                        unlocked ? "bg-info-bg text-primary" : "bg-surface-sunken text-text-muted",
                      )}
                    >
                      {tool.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <CardTitle className="text-base">{tool.name}</CardTitle>
                      <CardDescription>{tool.body}</CardDescription>
                    </div>
                    <div className="shrink-0 text-right text-sm">
                      {unlocked ? (
                        <span className="flex items-center gap-1 font-medium text-success">
                          <Check className="size-4" aria-hidden />
                          {t("store.tools.unlocked")}
                        </span>
                      ) : (
                        <>
                          <span className="flex items-center justify-end gap-1 font-medium">
                            <Lock className="size-3.5 text-text-muted" aria-hidden />
                            {t("paint.brush.level", { level: tool.level })}
                          </span>
                          <span className="block text-xs tabular-nums text-text-muted">
                            {t("store.tools.left", { count: pixelsLeft.toLocaleString() })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </CardHeader>
              </Card>
            );
          })}
        </TabsContent>
      </Tabs>
    </div>
  );
}
