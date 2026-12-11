/**
 * About / first-visit onboarding: explains the game on first
 * visit (localStorage flag), re-openable from the help button in the
 * bottom-right cluster.
 */
import { useEffect, useState } from "react";
import { Hand, Keyboard, LayoutTemplate, MousePointerClick, ScrollText, TrendingUp, ZoomIn } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { NATIVE_ZOOM } from "@/game/coords";
import { useMapUi } from "./map-ui-store";
import { useT } from "@/i18n";

const SEEN_KEY = "openplace:about:seen";

function Credit({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="underline decoration-1 underline-offset-2"
    >
      {children}
    </a>
  );
}

function Section({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-info-bg text-primary">
        {icon}
      </span>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-0.5 text-sm text-text-muted">{body}</p>
      </div>
    </div>
  );
}

/** Phones and tablets: touch wording instead of mouse and keyboard. */
function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true,
  );
  useEffect(() => {
    const mql = window.matchMedia?.("(pointer: coarse)");
    if (!mql) return;
    const onChange = () => setCoarse(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return coarse;
}

export function AboutDialog() {
  const t = useT();
  const touch = useCoarsePointer();
  const open = useMapUi((s) => s.aboutOpen);
  const setOpen = useMapUi((s) => s.setAboutOpen);

  // First-visit auto-open (localStorage flag).
  useEffect(() => {
    try {
      if (!window.localStorage.getItem(SEEN_KEY)) {
        const timer = window.setTimeout(() => setOpen(true), 800);
        return () => window.clearTimeout(timer);
      }
    } catch {
      /* storage unavailable */
    }
  }, [setOpen]);

  const close = (next: boolean) => {
    setOpen(next);
    if (!next) {
      try {
        window.localStorage.setItem(SEEN_KEY, "1");
      } catch {
        /* ignore */
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("about.title")}</DialogTitle>
          <DialogDescription>{t("about.tagline")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Section
            icon={<ZoomIn className="size-4" aria-hidden />}
            title={t("about.paint.title")}
            body={t(touch ? "about.paint.body.touch" : "about.paint.body", { zoom: NATIVE_ZOOM })}
          />
          <Section
            icon={touch ? <Hand className="size-4" aria-hidden /> : <Keyboard className="size-4" aria-hidden />}
            title={t(touch ? "about.keys.title.touch" : "about.keys.title")}
            body={t(touch ? "about.keys.body.touch" : "about.keys.body")}
          />
          <Section
            icon={<MousePointerClick className="size-4" aria-hidden />}
            title={t("about.inspect.title")}
            body={t(touch ? "about.inspect.body.touch" : "about.inspect.body")}
          />
          <Section
            icon={<TrendingUp className="size-4" aria-hidden />}
            title={t("about.progress.title")}
            body={t("about.progress.body")}
          />
          <Section
            icon={<LayoutTemplate className="size-4" aria-hidden />}
            title={t("about.templates.title")}
            body={t("about.templates.body")}
          />
          {/* Rules stay one tap away — new tab so the map isn't left. */}
          <div className="flex gap-3">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-info-bg text-primary">
              <ScrollText className="size-4" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold">{t("about.rules.title")}</h3>
              <p className="mt-0.5 text-sm text-text-muted">
                {t("about.rules.body")}{" "}
                <a
                  href="/login/rules"
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary underline-offset-2 hover:underline"
                >
                  {t("about.rules.link")}
                </a>
              </p>
            </div>
          </div>
        </div>
        {/* Credits & licenses — CC-BY / ODbL sources REQUIRE attribution
            (OpenStreetMap, GeoNames, Twemoji); the rest are credited as good
            practice for their OFL/ISC/BSD licenses. The on-map attribution
            watermark was removed by product choice, so this dialog (one tap
            from the map) carries the notices. */}
        <div className="space-y-1 border-t border-border pt-3 text-[11px] leading-relaxed text-text-muted">
          <h3 className="text-xs font-semibold text-text">{t("about.credits.title")}</h3>
          <p>
            Map data © <Credit href="https://openfreemap.org">OpenFreeMap</Credit> ©{" "}
            <Credit href="https://www.openmaptiles.org/">OpenMapTiles</Credit> ·{" "}
            © <Credit href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</Credit>{" "}
            (ODbL) · Places © <Credit href="https://www.geonames.org">GeoNames</Credit> (CC BY 4.0)
          </p>
          <p>Satellite imagery © Google</p>
          <p>
            Country flags: <Credit href="https://github.com/twitter/twemoji">Twemoji</Credit> © Twitter,
            Inc and other contributors (CC BY 4.0)
          </p>
          <p>
            Fonts: <Credit href="https://github.com/github/mona-sans">Mona Sans</Credit> © GitHub ·{" "}
            <Credit href="https://fonts.google.com/specimen/Pixelify+Sans">Pixelify Sans</Credit> © The
            Pixelify Sans Project Authors (<Credit href="https://openfontlicense.org">SIL OFL 1.1</Credit>)
          </p>
          <p>
            Icons: <Credit href="https://lucide.dev">Lucide</Credit> (ISC) · Map renderer:{" "}
            <Credit href="https://maplibre.org">MapLibre GL JS</Credit> (BSD-3-Clause) · Region borders:{" "}
            <Credit href="https://github.com/d3/d3-delaunay">d3-delaunay</Credit> (ISC)
          </p>
        </div>
        <DialogFooter>
          {/* Group B: the past events, in a new tab like the status page. */}
          <a
            href="/events"
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center justify-center text-sm text-text-muted underline-offset-2 hover:text-text hover:underline sm:min-h-9"
          >
            {t("events.title")}
          </a>
          {/* New tab, like the rules, so the map is not left. */}
          <a
            href="/status"
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center justify-center text-sm text-text-muted underline-offset-2 hover:text-text hover:underline sm:mr-auto sm:min-h-9"
          >
            {t("about.status")}
          </a>
          <Button onClick={() => close(false)}>{t("about.start")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
