import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type TemplateTool = typeof import("@/components/map/template-tool");

/** Fresh module per test — loadPromise is module state. */
async function loadFresh(): Promise<TemplateTool> {
  vi.resetModules();
  return import("@/components/map/template-tool");
}

const script = () => document.head.querySelector<HTMLScriptElement>('script[src^="/template-overlay.js"]');
const scripts = () => document.head.querySelectorAll('script[src^="/template-overlay.js"]');
const themeStyle = () => document.head.querySelector<HTMLStyleElement>("style[data-openplace-template-theme]");

function fireLoad() {
  const el = script();
  if (!el?.onload) throw new Error("script not injected");
  el.onload(new Event("load"));
}

/** Give MutationObserver callbacks (microtasks) a chance to run. */
const microtasks = () => new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));

function panelFixture(html: string, className = "rtpl-panel") {
  const host = document.createElement("div");
  host.className = className;
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  delete (window as unknown as { __openplaceEmbeddedTemplates?: boolean }).__openplaceEmbeddedTemplates;
});

afterEach(() => {
  vi.useRealTimers();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("loadTemplateTool", () => {
  it("injects the overlay script once, flags embedded mode and memoises the promise", async () => {
    const tool = await loadFresh();
    const first = tool.loadTemplateTool();
    const second = tool.loadTemplateTool();
    expect(second).toBe(first);
    expect(scripts()).toHaveLength(1);
    // Version-pinned so a deploy invalidates cached copies (Batch 4, BUG-59).
    expect(script()!.getAttribute("src")).toBe("/template-overlay.js?v=test");
    expect((window as unknown as { __openplaceEmbeddedTemplates?: boolean }).__openplaceEmbeddedTemplates).toBe(true);
    expect(themeStyle()).toBeNull();
  });

  it("appends the design-token stylesheet after the script loads and resolves", async () => {
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await expect(promise).resolves.toBeUndefined();
    const style = themeStyle();
    expect(style).not.toBeNull();
    expect(style!.textContent).toContain(".rtpl-panel.rtpl-panel, .rtpl-editor.rtpl-editor {");
    expect(style!.textContent).toContain("background: hsl(var(--surface-raised)) !important;");
    expect(style!.textContent).toContain(".rtpl-fab.rtpl-fab {");
  });

  it("rejects on a load error and allows a retry that injects a new script", async () => {
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    script()!.onerror!(new Event("error"));
    await expect(promise).rejects.toThrow("template tool failed to load");
    const retry = tool.loadTemplateTool();
    expect(retry).not.toBe(promise);
    expect(scripts()).toHaveLength(2);
  });

});

describe("icon adoption (adoptIcons via loadTemplateTool)", () => {
  it("swaps the tool's glyphs for inline lucide SVGs inside existing hosts", async () => {
    const host = panelFixture(
      '<button id="del">🗑️ Delete</button>' +
        '<button id="pin">📍</button>' +
        '<span id="text">plain text</span>',
    );
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    const del = host.querySelector("#del")!;
    const span = del.querySelector("span[data-op-icon]");
    expect(span).not.toBeNull();
    expect(span!.querySelector("svg")).not.toBeNull();
    expect(span!.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(del.textContent).toBe(" Delete");
    expect(host.querySelector("#pin svg path")!.getAttribute("d")).toContain("M20 10c0 6-8 12-8 12");
    expect(host.querySelector("#text")!.innerHTML).toBe("plain text");
  });

  it("prefers the longest glyph so compound glyphs are not split", async () => {
    const host = panelFixture('<button id="out">🔍−</button><button id="in">🔍+</button>');
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    const out = host.querySelector("#out")!;
    expect(out.querySelectorAll("svg")).toHaveLength(1);
    expect(out.querySelectorAll("line")).toHaveLength(2);
    expect(out.textContent).toBe("");
    const zoomIn = host.querySelector("#in")!;
    expect(zoomIn.querySelectorAll("svg")).toHaveLength(1);
    expect(zoomIn.querySelectorAll("line")).toHaveLength(3);
  });

  it("replaces a lone '?' help button with the help icon and leaves other help text alone", async () => {
    const host = panelFixture('<button class="rtpl-help" id="lone">?</button><button class="rtpl-help" id="long">Need help?</button>');
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    expect(host.querySelector("#lone svg")).not.toBeNull();
    expect(host.querySelector("#lone")!.textContent).toBe("");
    expect(host.querySelector("#long")!.innerHTML).toBe("Need help?");
  });

  it("keeps page text as text: markup next to a glyph is never parsed (audit X-3)", async () => {
    const host = panelFixture("");
    const name = host.appendChild(document.createElement("span"));
    name.id = "name";
    const payload = '✓<img src=x onerror="window.__xss=1">"quoted" & <b>bold</b>';
    name.textContent = payload;
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    expect(host.querySelector("img, b")).toBeNull();
    expect(name.querySelectorAll("span[data-op-icon] svg")).toHaveLength(1);
    expect(name.textContent).toBe(payload.slice(1));
  });

  it("keeps page text as text in overlay content rendered later, e.g. a share-code preview (audit X-3)", async () => {
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    const dialog = panelFixture("", "rtpl-share-dialog");
    const title = dialog.appendChild(document.createElement("h3"));
    title.textContent = "⭐ <svg onload=alert(1)></svg> a✓b✕c";
    await microtasks();
    expect(dialog.querySelectorAll("svg[onload]")).toHaveLength(0);
    expect(dialog.querySelectorAll("span[data-op-icon] svg")).toHaveLength(3);
    expect(title.textContent).toBe(" <svg onload=alert(1)></svg> abc");
  });

  it("renders the coloured squares as tinted spans", async () => {
    const host = panelFixture('<span id="warn">🟨</span><span id="danger">🟥</span>');
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    expect(host.querySelector("#warn span[data-op-icon] > span")!.getAttribute("style")).toContain("hsl(var(--warning))");
    expect(host.querySelector("#danger span[data-op-icon] > span")!.getAttribute("style")).toContain("hsl(var(--danger))");
  });

  it("skips select/option/textarea/input contents and non-host elements", async () => {
    const host = panelFixture(
      '<select id="sel"><option>🗑 Trash</option></select>' +
        '<textarea id="ta">✏️ edit</textarea>' +
        '<input id="in" value="⭐">',
    );
    const outside = document.createElement("div");
    outside.id = "outside";
    outside.textContent = "🗑️ outside";
    document.body.appendChild(outside);
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    expect(host.querySelector("option")!.textContent).toBe("🗑 Trash");
    expect((host.querySelector("#ta") as HTMLTextAreaElement).value).toBe("✏️ edit");
    expect(host.querySelector("#ta")!.innerHTML).toBe("✏️ edit");
    expect((host.querySelector("#in") as HTMLInputElement).value).toBe("⭐");
    expect(document.getElementById("outside")!.innerHTML).toBe("🗑️ outside");
  });

  it("adopts icons in overlay roots inserted later and in text added to existing hosts", async () => {
    const host = panelFixture("<span>steady</span>");
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;

    const dialog = document.createElement("div");
    dialog.className = "rtpl-share-dialog";
    dialog.innerHTML = "<button>✅ Done</button>";
    document.body.appendChild(dialog);
    await microtasks();
    expect(dialog.querySelector("svg")).not.toBeNull();
    expect(dialog.querySelector("button")!.textContent).toBe(" Done");

    const late = document.createElement("button");
    late.textContent = "✕";
    host.appendChild(late);
    await microtasks();
    expect(late.querySelector("svg")).not.toBeNull();

    const wrapper = document.createElement("div");
    wrapper.innerHTML = '<div class="rtpl-toast">⚡ fast</div>';
    document.body.appendChild(wrapper);
    await microtasks();
    // .rtpl-toast is not an icon host — glyphs there stay as text.
    expect(wrapper.querySelector("svg")).toBeNull();
  });

  it("P-56: DOM churn inside the app root costs no host query; a host inside a new body child is still adopted", async () => {
    const appRoot = document.body.appendChild(document.createElement("div"));
    appRoot.id = "root";
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;

    const query = vi.spyOn(Element.prototype, "querySelectorAll");
    const matches = vi.spyOn(Element.prototype, "matches");
    for (let i = 0; i < 20; i++) {
      const row = appRoot.appendChild(document.createElement("div"));
      row.appendChild(document.createElement("span")).textContent = "🗑️ app text";
    }
    await microtasks();
    expect(query).not.toHaveBeenCalled();
    expect(matches).not.toHaveBeenCalled();
    // App text is never adopted (it is not an overlay host).
    expect(appRoot.querySelector("svg")).toBeNull();

    // A dialog wrapper that carries a host, appended to the body.
    const wrapper = document.createElement("div");
    wrapper.innerHTML = '<div class="rtpl-editor"><button>✏️ Edit</button></div>';
    document.body.appendChild(wrapper);
    await microtasks();
    expect(wrapper.querySelector("svg")).not.toBeNull();
    query.mockRestore();
    matches.mockRestore();
  });

  it("is idempotent: a second pass over adopted content changes nothing", async () => {
    const host = panelFixture("<button>🗑️</button>");
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    const once = host.innerHTML;
    host.appendChild(document.createTextNode(" tail"));
    await microtasks();
    expect(host.innerHTML).toBe(`${once} tail`);
  });

  it("stops adopting once stopIconAdoption() disconnected the watchers (Batch 4, F3-4)", async () => {
    const host = panelFixture("<button>🗑️</button>");
    const tool = await loadFresh();
    const promise = tool.loadTemplateTool();
    fireLoad();
    await promise;
    tool.stopIconAdoption();
    host.innerHTML = "<button>🗑️</button>";
    await microtasks();
    expect(host.querySelector("svg")).toBeNull();
    expect(host.textContent).toContain("🗑️");
  });
});

describe("toggleTemplatePanel / importTemplateCode", () => {
  it("dispatches the toggle event once the panel exists", async () => {
    panelFixture("");
    const tool = await loadFresh();
    const events: Event[] = [];
    window.addEventListener("openplace:templates-toggle", (e) => events.push(e));
    const promise = tool.toggleTemplatePanel();
    fireLoad();
    await promise;
    expect(events).toHaveLength(1);
  });

  it("polls every 100 ms for the panel before toggling", async () => {
    vi.useFakeTimers();
    const tool = await loadFresh();
    const events: Event[] = [];
    window.addEventListener("openplace:templates-toggle", (e) => events.push(e));
    const promise = tool.toggleTemplatePanel();
    fireLoad();
    await vi.advanceTimersByTimeAsync(250);
    expect(events).toHaveLength(0);
    panelFixture("");
    await vi.advanceTimersByTimeAsync(100);
    await promise;
    expect(events).toHaveLength(1);
  });

  it("gives up after 8 s and dispatches anyway", async () => {
    vi.useFakeTimers();
    const tool = await loadFresh();
    const events: Event[] = [];
    window.addEventListener("openplace:templates-toggle", (e) => events.push(e));
    const promise = tool.toggleTemplatePanel();
    fireLoad();
    await vi.advanceTimersByTimeAsync(7_900);
    expect(events).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    await promise;
    expect(events).toHaveLength(1);
  });

  it("rejects when the script fails to load", async () => {
    const tool = await loadFresh();
    const promise = tool.toggleTemplatePanel();
    script()!.onerror!(new Event("error"));
    await expect(promise).rejects.toThrow("template tool failed to load");
  });

  it("dispatches the import event carrying the share code", async () => {
    panelFixture("");
    const tool = await loadFresh();
    const details: unknown[] = [];
    window.addEventListener("openplace:template-import", (e) => details.push((e as CustomEvent).detail));
    const promise = tool.importTemplateCode("ABCDEFGHIJ");
    fireLoad();
    await promise;
    expect(details).toEqual([{ code: "ABCDEFGHIJ" }]);
  });
});
