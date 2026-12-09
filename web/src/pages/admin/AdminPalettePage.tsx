/**
 * `/admin/palette` (owner only): the colours of the game. The owner adds
 * custom colours and sets, for every colour, whether it is premium and what
 * it costs. Server contract: GET /palette, POST /owner/palette,
 * PATCH /owner/palette/:id (routes/palette.ts in the backend patch).
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { PaletteColorPatch, PaletteEntry } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/ui/state";
import { DEFAULT_COLOR_PRICE, MAX_COLOR_INDEX } from "@/game/palette";
import { refreshPalette } from "@/game/PaletteSync";
import { parseWholeNumber } from "@/lib/parse";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";

export const MAX_COLOR_PRICE = 1_000_000;
export const COLOR_NAME_MAX = 32;
const HEX = /^#[0-9A-F]{6}$/;

/** "1a2b3c" or "#1a2b3c" as "#1A2B3C"; anything else as typed (trimmed). */
export function normalizeHex(text: string): string {
  const trimmed = text.trim();
  const digits = trimmed.replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(digits) ? `#${digits.toUpperCase()}` : trimmed;
}

export interface ColorDraft {
  name: string;
  hex: string;
  paid: boolean;
  /** Droplets, as typed. */
  price: string;
  enabled: boolean;
}

export type ColorField = "name" | "hex" | "price";
export interface ColorProblem {
  field: ColorField;
  problem: TranslationKey;
}

type Checked = { ok: true; values: Required<PaletteColorPatch> } | ({ ok: false } & ColorProblem);

/** The typed values as the server takes them, or what is wrong with which field. */
export function checkColorDraft(draft: ColorDraft): Checked {
  const name = draft.name.trim();
  if (name.length < 1 || name.length > COLOR_NAME_MAX) return { ok: false, field: "name", problem: "admin.palette.badName" };
  const hex = normalizeHex(draft.hex);
  if (!HEX.test(hex)) return { ok: false, field: "hex", problem: "admin.palette.badHex" };
  const price = draft.paid ? parseWholeNumber(draft.price) : 0;
  if (draft.paid && (price === null || price < 1 || price > MAX_COLOR_PRICE)) {
    return { ok: false, field: "price", problem: "admin.palette.badPrice" };
  }
  return { ok: true, values: { name, hex, paid: draft.paid, price: price ?? 0, enabled: draft.enabled } };
}

const errorText = (error: unknown, fallback: string) =>
  error instanceof ApiError && typeof error.message === "string" && error.message && error.status !== 500 ? error.message : fallback;

/** The line under a field: its error, else its hint. Always one line high, so an error moves nothing. */
function FieldNote({ id, error, hint }: { id: string; error?: string; hint?: string }) {
  return (
    <p id={id} role={error ? "alert" : undefined} className={cn("min-h-4 text-xs", error ? "font-medium text-danger" : "text-text-muted")}>
      {error ?? hint}
    </p>
  );
}

function ColorFields({
  idPrefix,
  draft,
  set,
  problem,
  fixedHex,
  canRetire,
  keepHint,
  hints,
}: {
  idPrefix: string;
  draft: ColorDraft;
  set: (patch: Partial<ColorDraft>) => void;
  problem: ColorProblem | null;
  /** A built-in colour keeps its colour value. */
  fixedHex: boolean;
  canRetire: boolean;
  /** The colour is premium now: say what happens to the players who own it. */
  keepHint?: boolean;
  /** Edit form: what a new value or a retirement does. */
  hints?: boolean;
}) {
  const t = useT();
  const validHex = HEX.test(normalizeHex(draft.hex));
  const errorOf = (field: ColorField) => (problem?.field === field ? t(problem.problem) : undefined);
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-name`}>{t("admin.palette.field.name")}</Label>
        <Input
          id={`${idPrefix}-name`}
          value={draft.name}
          maxLength={COLOR_NAME_MAX}
          aria-invalid={problem?.field === "name"}
          aria-describedby={`${idPrefix}-name-note`}
          onChange={(e) => set({ name: e.target.value })}
        />
        <FieldNote id={`${idPrefix}-name-note`} error={errorOf("name")} />
      </div>
      {fixedHex ? null : (
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-hex`}>{t("admin.palette.field.hex")}</Label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={t("admin.palette.field.picker")}
              value={validHex ? normalizeHex(draft.hex).toLowerCase() : EMPTY_HEX.toLowerCase()}
              onChange={(e) => set({ hex: e.target.value.toUpperCase() })}
              className="size-9 shrink-0 cursor-pointer rounded-md border border-border bg-transparent p-0.5"
            />
            <Input
              id={`${idPrefix}-hex`}
              value={draft.hex}
              maxLength={7}
              // The same colour as the empty swatch beside it.
              placeholder={EMPTY_HEX}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={problem?.field === "hex"}
              aria-describedby={`${idPrefix}-hex-note`}
              // A complete value takes its final form at once ("1a2b3c" is "#1A2B3C").
              onChange={(e) => set({ hex: normalizeHex(e.target.value) === e.target.value.trim() ? e.target.value : normalizeHex(e.target.value) })}
              onBlur={() => set({ hex: normalizeHex(draft.hex) })}
              className="font-mono"
            />
          </div>
          <FieldNote id={`${idPrefix}-hex-note`} error={errorOf("hex")} hint={hints ? t("admin.palette.edit.hintHex") : undefined} />
        </div>
      )}
      <div className="grid gap-1.5">
        <div className="flex w-fit items-center gap-2">
          <Checkbox id={`${idPrefix}-paid`} checked={draft.paid} onCheckedChange={(checked) => set({ paid: checked === true })} />
          <Label htmlFor={`${idPrefix}-paid`} className="cursor-pointer font-normal">
            {t("admin.palette.field.paid")}
          </Label>
        </div>
        {keepHint ? <p className="text-xs text-text-muted">{t("admin.palette.edit.hintDefault")}</p> : null}
      </div>
      {/* Always there, switched off while the colour is free: ticking Premium moves nothing. */}
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-price`} className={cn(!draft.paid && "text-text-muted")}>
          {t("admin.palette.field.price")}
        </Label>
        <Input
          id={`${idPrefix}-price`}
          inputMode="numeric"
          value={draft.price}
          disabled={!draft.paid}
          aria-invalid={problem?.field === "price"}
          aria-describedby={`${idPrefix}-price-note`}
          onChange={(e) => set({ price: e.target.value })}
          className="max-w-40"
        />
        <FieldNote id={`${idPrefix}-price-note`} error={errorOf("price")} />
      </div>
      {canRetire ? (
        <div className="grid gap-1.5">
          <div className="flex w-fit items-center gap-2">
            <Checkbox id={`${idPrefix}-enabled`} checked={draft.enabled} onCheckedChange={(checked) => set({ enabled: checked === true })} />
            <Label htmlFor={`${idPrefix}-enabled`} className="cursor-pointer font-normal">
              {t("admin.palette.field.enabled")}
            </Label>
          </div>
          {hints ? <p className="text-xs text-text-muted">{t("admin.palette.edit.hintRetired")}</p> : null}
        </div>
      ) : null}
    </>
  );
}

/** What the colour picker shows before a value is typed. */
const EMPTY_HEX = "#000000";
const EMPTY: ColorDraft = { name: "", hex: "", paid: false, price: String(DEFAULT_COLOR_PRICE), enabled: true };

function AddColor({ full, onAdded }: { full: boolean; onAdded: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState<ColorDraft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ColorProblem | null>(null);
  const set = (patch: Partial<ColorDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setProblem(null);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const checked = checkColorDraft(draft);
    if (!checked.ok) {
      setProblem({ field: checked.field, problem: checked.problem });
      return;
    }
    const { name, hex, paid, price } = checked.values;
    setBusy(true);
    api
      .addPaletteColor({ name, hex, paid, price })
      .then(({ color }) => {
        toast.success(t("admin.palette.added", { name: color.name }));
        setDraft(EMPTY);
        onAdded();
      })
      .catch((error: unknown) => toast.error(errorText(error, t("admin.palette.saveError"))))
      .finally(() => setBusy(false));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin.palette.add.title")}</CardTitle>
        <CardDescription>{t("admin.palette.add.body")}</CardDescription>
      </CardHeader>
      <CardContent>
        {full ? (
          <p className="text-sm text-text-muted">{t("admin.palette.full", { max: MAX_COLOR_INDEX })}</p>
        ) : (
          <form onSubmit={submit} noValidate className="grid max-w-md gap-3">
            <ColorFields idPrefix="add-color" draft={draft} set={set} problem={problem} fixedHex={false} canRetire={false} />
            <Button type="submit" disabled={busy} className="w-fit">
              <Plus className="size-4" aria-hidden />
              {t("admin.palette.add.submit")}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function EditColor({ color, onClose, onSaved }: { color: PaletteEntry; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState<ColorDraft>({
    name: color.name,
    hex: color.hex,
    paid: color.paid,
    price: String(color.price > 0 ? color.price : DEFAULT_COLOR_PRICE),
    enabled: color.enabled,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ColorProblem | null>(null);
  const set = (patch: Partial<ColorDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setProblem(null);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const checked = checkColorDraft(draft);
    if (!checked.ok) {
      setProblem({ field: checked.field, problem: checked.problem });
      return;
    }
    const { values } = checked;
    const patch: PaletteColorPatch = {};
    if (values.name !== color.name) patch.name = values.name;
    if (color.custom && values.hex !== color.hex.toUpperCase()) patch.hex = values.hex;
    if (values.paid !== color.paid) patch.paid = values.paid;
    if (values.paid && values.price !== color.price) patch.price = values.price;
    if (color.custom && values.enabled !== color.enabled) patch.enabled = values.enabled;
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    api
      .updatePaletteColor(color.id, patch)
      .then(() => {
        toast.success(t("admin.palette.saved", { name: values.name }));
        onSaved();
      })
      .catch((error: unknown) => toast.error(errorText(error, t("admin.palette.saveError"))))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        // A phone would raise its keyboard over the form: there the dialog itself takes the focus.
        onOpenAutoFocus={(event) => {
          if (typeof window.matchMedia !== "function" || !window.matchMedia("(pointer: coarse)").matches) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span aria-hidden className="size-5 shrink-0 rounded-md border border-text/40" style={{ backgroundColor: color.hex }} />
            {t("admin.palette.edit.title", { name: color.name })}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="grid gap-3">
          <ColorFields
            idPrefix="edit-color"
            draft={draft}
            set={set}
            problem={problem}
            fixedHex={!color.custom}
            canRetire={color.custom}
            keepHint={color.paid}
            hints
          />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {t("admin.palette.edit.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ColorList({ colors, onEdit }: { colors: PaletteEntry[]; onEdit: (color: PaletteEntry) => void }) {
  const t = useT();
  return (
    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {colors.map((color) => (
        <li key={color.id} className="flex items-center gap-3 rounded-lg border border-border p-2">
          <span aria-hidden className="size-8 shrink-0 rounded-md border border-border" style={{ backgroundColor: color.hex }} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{color.name}</p>
            <p className="truncate text-xs text-text-muted">
              <span className="font-mono">{color.hex}</span>
              {" · "}
              {!color.enabled
                ? t("admin.palette.state.retired")
                : color.paid
                  ? t("admin.palette.state.paid", { price: color.price.toLocaleString() })
                  : t("admin.palette.state.free")}
            </p>
          </div>
          <Button size="sm" variant="outline" aria-label={t("admin.palette.edit.label", { name: color.name })} onClick={() => onEdit(color)}>
            <Pencil className="size-3.5" aria-hidden />
            {t("admin.palette.edit")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

export default function AdminPalettePage() {
  const t = useT();
  const [colors, setColors] = useState<PaletteEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<PaletteEntry | null>(null);

  const load = useCallback(() => {
    api
      .getPalette()
      .then((palette) => {
        setFailed(false);
        setColors(palette.colors);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(load, [load]);

  /** After a change: this list, then the palette the whole app paints with. */
  const changed = () => {
    setEditing(null);
    load();
    void refreshPalette();
  };

  if (failed) return <ErrorState title={t("admin.palette.loadError")} onRetry={load} />;
  if (!colors) {
    return (
      <div className="grid gap-4" aria-busy>
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const custom = colors.filter((color) => color.custom);
  const builtIn = colors.filter((color) => !color.custom);

  return (
    <div className="flex flex-col gap-4">
      <AddColor full={colors.length >= MAX_COLOR_INDEX} onAdded={changed} />
      <Card>
        <CardHeader>
          <CardTitle>{t("admin.palette.custom.title", { count: custom.length })}</CardTitle>
        </CardHeader>
        <CardContent>
          {custom.length === 0 ? (
            <p className="text-sm text-text-muted">{t("admin.palette.custom.empty")}</p>
          ) : (
            <ColorList colors={custom} onEdit={setEditing} />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("admin.palette.default.title", { count: builtIn.length })}</CardTitle>
          <CardDescription>{t("admin.palette.default.body")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ColorList colors={builtIn} onEdit={setEditing} />
        </CardContent>
      </Card>
      {editing ? <EditColor key={editing.id} color={editing} onClose={() => setEditing(null)} onSaved={changed} /> : null}
    </div>
  );
}
