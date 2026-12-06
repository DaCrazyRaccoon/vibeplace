/**
 * Embedded template-overlay tool (openplace-template-tool).
 *
 * The tool ships as a self-contained script in public/template-overlay.js:
 * a byte copy of the community userscript from the sibling repo, written by
 * scripts/sync-template-overlay.mjs and pinned by app/template-overlay.lock.json
 * (never edit the copy here). We load it lazily after the map settles so
 * players' saved template overlays appear without any interaction, expose a
 * toolbar launcher via a window event, and restyle its UI with the app's
 * design tokens so it matches the frontend in both themes.
 */

/** Design-token restyle. Injected AFTER the tool's own stylesheet; selectors
 *  double the root class (`.rtpl-panel.rtpl-panel`) so they tie or beat the
 *  tool's highest-specificity rules — including its `.rtpl-light` theme,
 *  which we neutralise entirely (the app's tokens already flip with
 *  data-theme, so the tool renders correctly in both app themes). Everything
 *  is !important because the walkthrough/changelog boxes use inline styles. */
const THEME_OVERRIDES = `
.rtpl-panel.rtpl-panel, .rtpl-editor.rtpl-editor {
  background: hsl(var(--surface-raised)) !important;
  color: hsl(var(--text)) !important;
  border: 1px solid hsl(var(--border)) !important;
  border-radius: var(--radius) !important;
  font-family: inherit !important;
  box-shadow: 0 8px 24px -8px hsl(var(--overlay) / 0.35), 0 2px 8px -2px hsl(var(--overlay) / 0.2) !important;
}
/* The app's font stack everywhere — no system-ui fallbacks poking through. */
.rtpl-panel.rtpl-panel *, .rtpl-editor.rtpl-editor *, .rtpl-toast.rtpl-toast *,
.rtpl-walk-root.rtpl-walk-root *, .rtpl-changelog-box.rtpl-changelog-box *,
.rtpl-share-dialog.rtpl-share-dialog *, .rtpl-account.rtpl-account * {
  font-family: var(--font-sans, inherit) !important;
}
.rtpl-walk-root.rtpl-walk-root, .rtpl-changelog-box.rtpl-changelog-box,
.rtpl-share-dialog.rtpl-share-dialog, .rtpl-toast.rtpl-toast {
  font-family: var(--font-sans, inherit) !important;
}
/* Icon spans injected by the app's glyph adoption pass. */
.rtpl-panel [data-op-icon] svg, .rtpl-editor [data-op-icon] svg { opacity: 0.9; }
.rtpl-panel.rtpl-panel .rtpl-head, .rtpl-editor.rtpl-editor .rtpl-ed-head {
  background: hsl(var(--surface-sunken)) !important;
  border-bottom: 1px solid hsl(var(--border)) !important;
  color: hsl(var(--text)) !important;
  border-radius: var(--radius) var(--radius) 0 0 !important;
}
/* Inner sections + template cards — the tool's own dark navy (#141b22 /
   #10161c) is what used to read as "ocean colour". */
.rtpl-panel.rtpl-panel .rtpl-tpl, .rtpl-panel.rtpl-panel .rtpl-dl,
.rtpl-panel.rtpl-panel .rtpl-settings {
  background: hsl(var(--surface)) !important;
  border: 1px solid hsl(var(--border)) !important;
}
.rtpl-panel.rtpl-panel .rtpl-card {
  background: hsl(var(--surface-sunken)) !important;
  border-color: hsl(var(--border)) !important;
  color: hsl(var(--text)) !important;
}
.rtpl-panel.rtpl-panel .rtpl-card.rtpl-sel {
  border-color: hsl(var(--primary)) !important;
  box-shadow: 0 0 0 1px hsl(var(--primary) / 0.35) inset !important;
}
/* Every control: buttons, selects, text/number inputs, share-code input. */
.rtpl-panel.rtpl-panel button, .rtpl-editor.rtpl-editor button,
.rtpl-panel.rtpl-panel select, .rtpl-editor.rtpl-editor select,
.rtpl-panel.rtpl-panel input, .rtpl-editor.rtpl-editor input,
.rtpl-panel.rtpl-panel .rtpl-tp-input, .rtpl-panel.rtpl-panel .rtpl-toggle,
.rtpl-panel.rtpl-panel .rtpl-cl-actions button {
  background: hsl(var(--surface-sunken)) !important;
  color: hsl(var(--text)) !important;
  border-color: hsl(var(--border)) !important;
  font-family: inherit !important;
}
.rtpl-panel.rtpl-panel button:hover, .rtpl-editor.rtpl-editor button:hover {
  background: hsl(var(--surface)) !important;
}
.rtpl-panel.rtpl-panel input:focus, .rtpl-editor.rtpl-editor input:focus,
.rtpl-panel.rtpl-panel .rtpl-tp-input:focus {
  border-color: hsl(var(--primary)) !important;
  outline: none !important;
}
.rtpl-panel.rtpl-panel input[type="range"], .rtpl-editor.rtpl-editor input[type="range"],
.rtpl-panel.rtpl-panel input[type="checkbox"], .rtpl-editor.rtpl-editor input[type="checkbox"] {
  background: transparent !important;
  border-color: transparent !important;
  accent-color: hsl(var(--primary)) !important;
}
/* Section collapse carets: the blanket button restyle boxes them in —
   round them like every other control. */
.rtpl-panel.rtpl-panel .rtpl-tpl-caret, .rtpl-panel.rtpl-panel .rtpl-dl-caret,
.rtpl-panel.rtpl-panel .rtpl-settings-caret, .rtpl-panel.rtpl-panel .rtpl-caret {
  border-radius: 8px !important;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
/* Toggled/primary states. */
.rtpl-panel.rtpl-panel .rtpl-toggle.rtpl-active,
.rtpl-panel.rtpl-panel .rtpl-head-actions .rtpl-active,
.rtpl-editor.rtpl-editor .rtpl-toggle.rtpl-active {
  background: hsl(var(--info-bg)) !important;
  border-color: hsl(var(--primary)) !important;
  color: hsl(var(--primary)) !important;
}
.rtpl-panel.rtpl-panel .rtpl-add, .rtpl-editor.rtpl-editor .rtpl-add,
.rtpl-panel.rtpl-panel .rtpl-actions-row .rtpl-add:first-child {
  background: hsl(var(--primary)) !important;
  color: hsl(var(--primary-foreground)) !important;
  border: 1px solid hsl(var(--primary)) !important;
}
.rtpl-panel.rtpl-panel .rtpl-actions-row .rtpl-add:not(:first-child),
.rtpl-editor.rtpl-editor .rtpl-ed-apply .rtpl-add:not(:first-child) {
  background: hsl(var(--surface-sunken)) !important;
  color: hsl(var(--text)) !important;
  border: 1px solid hsl(var(--border)) !important;
}
.rtpl-add:hover { filter: brightness(1.05); }
.rtpl-fab.rtpl-fab {
  background: hsl(var(--primary)) !important;
  color: hsl(var(--primary-foreground)) !important;
  border-color: hsl(var(--primary)) !important;
}
.rtpl-panel.rtpl-panel .rtpl-account {
  background: hsl(var(--surface-sunken)) !important;
  color: hsl(var(--text-muted)) !important;
  border-bottom: 1px solid hsl(var(--border)) !important;
}
/* Secondary text tones. */
.rtpl-panel.rtpl-panel .rtpl-settings-head, .rtpl-panel.rtpl-panel .rtpl-globaltoggles,
.rtpl-panel.rtpl-panel .rtpl-x, .rtpl-panel.rtpl-panel .rtpl-help,
.rtpl-panel.rtpl-panel .rtpl-changelog, .rtpl-panel.rtpl-panel .rtpl-op,
.rtpl-panel.rtpl-panel .rtpl-muted, .rtpl-panel.rtpl-panel .rtpl-hint,
.rtpl-panel.rtpl-panel .rtpl-dim, .rtpl-panel.rtpl-panel .rtpl-cc,
.rtpl-editor.rtpl-editor .rtpl-muted, .rtpl-editor.rtpl-editor .rtpl-hint {
  color: hsl(var(--text-muted)) !important;
}
.rtpl-panel.rtpl-panel .rtpl-info {
  border-color: hsl(var(--border)) !important;
  color: hsl(var(--text-muted)) !important;
}
.rtpl-toast.rtpl-toast {
  background: hsl(var(--surface-raised)) !important;
  color: hsl(var(--text)) !important;
  border: 1px solid hsl(var(--border)) !important;
  font-family: inherit !important;
}
/* Walkthrough / changelog / share dialogs (inline-styled boxes). */
.rtpl-walk-root.rtpl-walk-root > div, .rtpl-changelog-box.rtpl-changelog-box,
.rtpl-share-dialog.rtpl-share-dialog > div {
  background: hsl(var(--surface-raised)) !important;
  color: hsl(var(--text)) !important;
  border: 1px solid hsl(var(--border)) !important;
  font-family: inherit !important;
}
.rtpl-walk-root.rtpl-walk-root p, .rtpl-changelog-box.rtpl-changelog-box p,
.rtpl-share-dialog.rtpl-share-dialog p {
  color: hsl(var(--text-muted)) !important;
}
.rtpl-walk-root.rtpl-walk-root .rtpl-walk-next {
  background: hsl(var(--primary)) !important;
  color: hsl(var(--primary-foreground)) !important;
  border-color: hsl(var(--primary)) !important;
}
.rtpl-walk-root.rtpl-walk-root .rtpl-walk-back {
  background: transparent !important;
  color: hsl(var(--text-muted)) !important;
  border-color: hsl(var(--border)) !important;
}
/* Native dropdowns — match the app's inputs (rounded, bordered, themed). */
.rtpl-panel.rtpl-panel select, .rtpl-editor.rtpl-editor select {
  appearance: auto;
  border-radius: calc(var(--radius) - 2px) !important;
  border: 1px solid hsl(var(--border)) !important;
  background: hsl(var(--surface-sunken)) !important;
  color: hsl(var(--text)) !important;
  padding: 4px 8px !important;
  font: inherit !important;
}
.rtpl-panel.rtpl-panel select:focus-visible, .rtpl-editor.rtpl-editor select:focus-visible {
  outline: 2px solid hsl(var(--primary)) !important;
  outline-offset: 1px;
}
`;

/* ------------------------------------------------------------------ */
/* Native icon adoption                                               */
/* ------------------------------------------------------------------ */

/** Inline lucide icon (24×24 stroke outline) sized to the local font. */
function lucide(paths: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="width:1.05em;height:1.05em;display:inline-block;vertical-align:-0.15em">${paths}</svg>`;
}

/**
 * The tool's emoji/glyph vocabulary → the app's lucide icons. Longer keys
 * first so compound glyphs ("🔍−") win over their parts.
 */
const GLYPH_ICONS: Array<[string, string]> = [
  ["🔍−", lucide('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/>')],
  ["🔍+", lucide('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>')],
  ["🗑️", lucide('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>')],
  ["🗑", lucide('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>')],
  ["✏️", lucide('<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>')],
  ["📍", lucide('<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>')],
  ["🖼️", lucide('<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>')],
  ["💾", lucide('<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>')],
  ["💧", lucide('<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>')],
  ["⚡", lucide('<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>')],
  ["⏳", lucide('<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>')],
  ["⭐", lucide('<path d="M11.5 3.4a.53.53 0 0 1 1 0l2.2 4.4c.1.2.3.3.4.4l4.9.7c.4.1.6.6.3.9l-3.6 3.5c-.1.1-.2.3-.1.5l.8 4.9a.53.53 0 0 1-.8.5l-4.4-2.3a.44.44 0 0 0-.5 0l-4.4 2.3a.53.53 0 0 1-.8-.5l.8-4.9c0-.2 0-.4-.1-.5L3.6 9.8a.53.53 0 0 1 .3-.9l4.9-.7c.2 0 .3-.2.4-.4z"/>')],
  ["✅", lucide('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>')],
  ["🟨", `<span style="display:inline-block;width:0.8em;height:0.8em;border-radius:2px;background:hsl(var(--warning));vertical-align:-0.05em" aria-hidden="true"></span>`],
  ["🟥", `<span style="display:inline-block;width:0.8em;height:0.8em;border-radius:2px;background:hsl(var(--danger));vertical-align:-0.05em" aria-hidden="true"></span>`],
  ["⛶", lucide('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>')],
  ["↶", lucide('<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>')],
  ["↷", lucide('<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13"/>')],
  ["⇄", lucide('<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>')],
  ["⇅", lucide('<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>')],
  ["⇆", lucide('<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>')],
  ["⠿", lucide('<circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/>')],
  ["▸", lucide('<path d="m9 18 6-6-6-6"/>')],
  ["▾", lucide('<path d="m6 9 6 6 6-6"/>')],
  ["≡", lucide('<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>')],
  ["✕", lucide('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>')],
  ["✖", lucide('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>')],
  ["✓", lucide('<path d="M20 6 9 17l-5-5"/>')],
  ["☰", lucide('<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>')],
];

/** "?" only when it's a lone glyph button (the walkthrough trigger). */
const HELP_ICON = lucide('<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>');

const SKIP_TAGS = new Set(["SELECT", "OPTION", "TEXTAREA", "INPUT", "SCRIPT", "STYLE", "SVG"]);

/** Icon markup parsed once (trusted constants only), cloned for every use. */
const iconTemplates = new Map<string, Node>();

function iconNode(markup: string): Node {
  let node = iconTemplates.get(markup);
  if (!node) {
    const template = document.createElement("template");
    template.innerHTML = markup;
    node = template.content.firstChild!;
    iconTemplates.set(markup, node);
  }
  return node.cloneNode(true);
}

/**
 * Replaces one text node by a span of text and icon nodes (audit X-3). The
 * text stays text: template names, file names and share-code names reach
 * these nodes, so page text is never parsed as HTML. Glyphs are matched left
 * to right, the first GLYPH_ICONS entry winning at each position, which gives
 * the same result as the old split/join pass in list order.
 */
function adoptTextNode(node: Text): void {
  const text = node.nodeValue ?? "";
  const span = document.createElement("span");
  let plain = "";
  let changed = false;
  for (let i = 0; i < text.length; ) {
    const hit = GLYPH_ICONS.find(([glyph]) => text.startsWith(glyph, i));
    if (!hit) {
      plain += text[i];
      i++;
      continue;
    }
    if (plain) span.append(plain);
    plain = "";
    span.append(iconNode(hit[1]));
    i += hit[0].length;
    changed = true;
  }
  if (!changed) return;
  if (plain) span.append(plain);
  span.dataset.opIcon = "";
  node.replaceWith(span);
}

/** Swap glyph occurrences in text nodes under root for inline SVG icons. */
function adoptIcons(root: ParentNode): void {
  // Lone "?" help buttons first (text-node matching would be too greedy).
  for (const el of root.querySelectorAll(".rtpl-help")) {
    if (el.textContent?.trim() === "?") el.replaceChildren(iconNode(HELP_ICON));
  }
  const walker = document.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest("select, textarea")) return NodeFilter.FILTER_REJECT;
      return GLYPH_ICONS.some(([glyph]) => node.nodeValue?.includes(glyph))
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP;
    },
  });
  const targets: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) targets.push(n as Text);
  for (const node of targets) adoptTextNode(node);
}

const ICON_HOSTS =
  ".rtpl-panel, .rtpl-editor, .rtpl-fab, .rtpl-walk-root, .rtpl-changelog-box, .rtpl-share-dialog, .rtpl-account";

/** Keep icons adopted as the tool re-renders. Mutations are processed
 *  SYNCHRONOUSLY in the observer callback — it fires before the next paint,
 *  so re-rendered emoji are swapped without ever becoming visible (the old
 *  debounce timer let them flash for a frame or two on every re-render).
 *  Safe against loops: a pass over already-adopted content changes nothing,
 *  so the observer settles after one follow-up call. */
let rootObserver: MutationObserver | null = null;
const hostObservers = new Map<Element, MutationObserver>();

/** Watch one overlay host for re-renders (subtree + text), once. */
function watchHost(host: Element): void {
  if (hostObservers.has(host)) return;
  const observer = new MutationObserver(() => adoptIcons(host));
  observer.observe(host, { childList: true, subtree: true, characterData: true });
  hostObservers.set(host, observer);
  adoptIcons(host);
}

/**
 * Scoped watchers (audit F3-4/P23): the body observer only looks at
 * inserted and removed nodes (no characterData, no per-record climb), and
 * each overlay host gets its own subtree observer for its re-renders. The
 * old single document-wide subtree + characterData observer ran on every
 * DOM change of the app.
 *
 * The body observer watches the body's own children only (audit P-56): the
 * overlay appends every host (panel, editor, button, dialogs, walkthrough)
 * directly to document.body, and a subtree observer ran a host query for
 * every element the app inserted anywhere, for the whole session. A host
 * that arrives inside a new body child is still found (querySelectorAll on
 * the inserted element).
 */
export function startIconAdoption(): void {
  if (rootObserver) return;
  // A previous module instance (HMR, test re-imports) hands over its watchers.
  previousAdoption()?.stop();
  (globalThis as Record<string, unknown>)[ADOPTION_REGISTRY_KEY] = { stop: stopIconAdoption };
  rootObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const added of record.addedNodes) {
        if (!(added instanceof Element)) continue;
        if (added.matches(ICON_HOSTS)) watchHost(added);
        for (const el of added.querySelectorAll(ICON_HOSTS)) watchHost(el);
      }
      for (const removed of record.removedNodes) {
        if (!(removed instanceof Element)) continue;
        for (const [host, observer] of hostObservers) {
          if (removed === host || removed.contains(host)) {
            observer.disconnect();
            hostObservers.delete(host);
          }
        }
      }
    }
  });
  rootObserver.observe(document.body, { childList: true });
  for (const el of document.querySelectorAll(ICON_HOSTS)) watchHost(el);
}

/** Disconnect every icon watcher (tests, teardown). */
export function stopIconAdoption(): void {
  rootObserver?.disconnect();
  rootObserver = null;
  for (const observer of hostObservers.values()) observer.disconnect();
  hostObservers.clear();
  if (previousAdoption()?.stop === stopIconAdoption) {
    delete (globalThis as Record<string, unknown>)[ADOPTION_REGISTRY_KEY];
  }
}

const ADOPTION_REGISTRY_KEY = "__openplaceIconAdoption";
function previousAdoption(): { stop(): void } | undefined {
  return (globalThis as Record<string, unknown>)[ADOPTION_REGISTRY_KEY] as { stop(): void } | undefined;
}

/** Set by the build (vite define); "dev" outside a build. */
export const TEMPLATE_TOOL_BUILD: string = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";

let loadPromise: Promise<void> | null = null;

export function loadTemplateTool(): Promise<void> {
  if (loadPromise) return loadPromise;
  (window as unknown as { __openplaceEmbeddedTemplates?: boolean }).__openplaceEmbeddedTemplates = true;
  loadPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    // The build id pins the copy: a deploy changes the URL, so a cached
    // stale overlay cannot persist (audit BUG-59).
    script.src = `/template-overlay.js?v=${TEMPLATE_TOOL_BUILD}`;
    script.onload = () => {
      const style = document.createElement("style");
      style.dataset.openplaceTemplateTheme = "";
      style.textContent = THEME_OVERRIDES;
      document.head.appendChild(style);
      // Swap the tool's emoji/glyphs for the app's icon set, now and on
      // every re-render — the overlay should read as first-party UI.
      startIconAdoption();
      resolve();
    };
    script.onerror = () => {
      loadPromise = null;
      reject(new Error("template tool failed to load"));
    };
    document.head.appendChild(script);
  });
  return loadPromise;
}

/** The tool builds its UI once the map is ready — poll briefly for the panel. */
export async function ensureTemplatePanel(): Promise<void> {
  await loadTemplateTool();
  if (!document.querySelector(".rtpl-panel")) {
    const start = Date.now();
    await new Promise<void>((resolve) => {
      const poll = window.setInterval(() => {
        if (document.querySelector(".rtpl-panel") || Date.now() - start > 8000) {
          window.clearInterval(poll);
          resolve();
        }
      }, 100);
    });
  }
}

/** Toolbar launcher: load on demand, then toggle the tool's panel. */
export async function toggleTemplatePanel(): Promise<void> {
  await ensureTemplatePanel();
  window.dispatchEvent(new CustomEvent("openplace:templates-toggle"));
}

/** Open the tool's import dialog prefilled with a 10-character share code
 *  (used by event notifications that carry a template). */
export async function importTemplateCode(code: string): Promise<void> {
  await ensureTemplatePanel();
  window.dispatchEvent(new CustomEvent("openplace:template-import", { detail: { code } }));
}
