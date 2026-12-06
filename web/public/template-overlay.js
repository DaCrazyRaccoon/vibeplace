// ==UserScript==
// @name         openplace Template Overlay
// @namespace    https://github.com/DaCrazyRaccoon/
// @description  Drag-and-drop image template overlays for openplace, with responsive large-image editing, palette dithering, and grid-aligned resizing.
// @license      MPL-2.0
// @version      1.15.0
// @updateURL    https://raw.githubusercontent.com/DaCrazyRaccoon/openplace-template-overlay/main/openplace-Template-Overlay.user.js
// @downloadURL  https://raw.githubusercontent.com/DaCrazyRaccoon/openplace-template-overlay/main/openplace-Template-Overlay.user.js
// @homepageURL  https://github.com/DaCrazyRaccoon/openplace-template-overlay
// @supportURL   https://github.com/DaCrazyRaccoon/openplace-template-overlay/issues
// @match        https://openplace.live/beta*
// @run-at       document-start
// @grant        GM.setValue
// @grant        GM.getValue
// @grant        GM.deleteValue
// @grant        unsafeWindow
// ==/UserScript==


(() => {
    "use strict";

    // 2^11 tiles per axis (tile zoom 11) of 1000 × 1000 pixels.
    const TILE_COUNT = 2048;
    const TILE_SIZE = 1000;
    const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;

    const MAX_DL_DIM = 4000;
    const MAX_DL_PIXELS = 16_000_000;

    const MAX_WORK_PIXELS = 16_000_000, MAX_WORK_DIM = 8192;
    const SCALE_ALGORITHMS = [["nearest","Nearest-neighbor (crisp)"],["low","Smooth — low quality"],["medium","Smooth — medium quality"],["high","Smooth — high quality"]];

    const SCRIPT_VERSION = "1.15.0";
    const CHANGELOG = [
        { version: "1.15.0", changes: [["Changed", "Built into vibeplace.art: Easy paint has its own button next to the paint tools. While it is on, a stroke selects only the template pixels of your selected colour."]] },
        { version: "1.14.2", changes: [["Fixed", "Unchecking a color keeps its left to place count."]] },
        { version: "1.14.1", changes: [["Changed", "The import dialog also takes a pasted template link, not only the 10-character code."]] },
        { version: "1.14.0", changes: [["Added", "In the openplace app, sharing a template copies a link: it opens the map at the template and shows the import preview. Click the code to copy the code alone."]] },
        { version: "1.13.0", changes: [["Changed", "In the openplace app, pixel coordinates are 0-based like the app's own pixel panel (the userscript keeps 1-based numbers)."], ["Changed", "The +, - and 1–9 template hotkeys only work while the Templates panel is open or the pointer is on it; otherwise the keys zoom the map."], ["Changed", "In the app (and without userscript storage), template images are saved in the browser's database instead of the small page storage, so large templates survive a reload. Existing saves move over automatically."], ["Fixed", "Much less memory: hidden, archived and long off-screen templates free their buffers, the tile cache is bounded, and the Difference-only image is only built while that mode is on."], ["Fixed", "Faster colour checks, colour counts and zoom; the editor reuses its preview for Download and Apply; a shared template renders once on import."], ["Fixed", "Templates sit below the app's pixel selection; the editor's \"Add as new template\" uses the selected pixel; the eyedropper ignores templates that are not drawn; overlapping renders can no longer fail."], ["Fixed", "Leaving the map hides the panel until you come back (and no longer throws errors from the old map); logging out clears your unlocked colours."]] },
        { version: "1.12.1", changes: [["Changed", "Aseprite sprites larger than 8192 px per side or 16 M pixels are refused with the usual \"too large\" message: that is the limit every other import uses. Export such sprites as a PNG."], ["Changed", "An Aseprite file with more than 32 visible layers is imported as one flattened template."], ["Fixed", "Damaged or hostile Aseprite files can no longer freeze or crash the tab (palette, compressed data, cel, tileset and layer sizes are checked)."], ["Fixed", "A multi-layer Aseprite import that stops part-way says how many layers were added; the flattened image is only prepared when you choose it."], ["Fixed", "Backups, saved templates and share codes are checked field by field: bad sizes, positions, opacity or names are repaired or refused."], ["Fixed", "The userscript no longer starts on top of the new openplace frontend when that frontend is served at /beta."], ["Changed", "Update links point to the renamed repository (openplace-template-overlay)."]] },
        { version: "1.12.0", changes: [["Added", "Aseprite files (.ase / .aseprite) import like any image: Add image, drag and drop, and the editor. The first frame is used, composited like Aseprite (visible layers, opacity, blend modes, tilemaps)."], ["Added", "A multi-layer Aseprite file asks whether to add each layer as its own aligned template or one flattened template."], ["Fixed", "A theme or satellite switch on the page no longer sends the map into an endless style rebuild (page frozen, \"getStyle() is undefined\" and \"Style is not done loading\" errors) while templates are on the map: the overlay lifts its layers off the map for the page's style swap and puts them back afterwards."]] },
        { version: "1.11.3", changes: [["Added", "Settings: the missing-pixel limit for the color list's 📍 button is adjustable (1–1000, default 100)."], ["Changed", "📍 cycles through the color's missing pixels from the top-left in reading order; Shift+click steps back, Ctrl+click (or Alt/Cmd+click on macOS) restarts at the first."]] },
        { version: "1.11.2", changes: [["Fixed", "Clicking a favourite pin selects its pixel for the overlay too: Copy coordinates, Use selected pixel and image drops use the pin instead of the previous map click (or none)."]] },
        { version: "1.11.1", changes: [["Changed", "Internal clean-up only: the template signature is computed in one place."]] },
        { version: "1.11.0", changes: [["Changed", "Tile checks reuse the browser cache (304s), run in parallel and are shared between templates; in the app the overlay no longer polls the account every 10 s."], ["Changed", "Template colour matching is computed once per template instead of on every check; dot layers only render on-screen tiles; zoom no longer rebuilds the layers."], ["Fixed", "Templates render below the paint preview and the pixel selection in the app; the colour list follows the app's palette; the overlay survives navigating away from the map and back."], ["Fixed", "A full browser storage now shows a warning instead of silently losing templates; a failed backup import says so."], ["Fixed", "+, - and digit hotkeys reach the map when no template is selected; resize keeps the template inside the world; new templates get the right number; reordering over the archive no longer throws."]] },
        { version: "1.10.1", changes: [["Fixed", "Clicking a color row no longer resets the color list's scroll position (and the click reliably toggles the color)."], ["Fixed", "Image drops survive encode failures (retry at half size instead of re-decoding at full size)."], ["Added", "Dropping an http(s) image link imports it; local-file links get a clear message instead of a browser security error."]] },
        { version: "1.10.0", changes: [["Added", "Color list: 📍 jumps to the nearest missing pixel of that color (available under 100 left)."]] },
        { version: "1.9.1", changes: [["Added", "Embedded mode: the new frontend bundles the tool with its own launcher and theme."]] },
        { version: "1.9.0", changes: [["Added", "Support for the new openplace frontend (root URL + data-attribute hooks)."]] },
        { version: "1.8.8", changes: [["Fixed", "Live charge maximum parsing."]] },
        { version: "1.8.7", changes: [["Fixed", "Live charge status synchronization."]] },
        { version: "1.8.6", changes: [["Fixed", "Overlay handle artifact."], ["Fixed", "Charge status accuracy."]] },
        { version: "1.8.5", changes: [["Reworked", "Walkthrough keyboard guidance."]] },
        { version: "1.8.4", changes: [["Removed", "Edit mode setting."], ["Reworked", "Unlocked templates are always editable."], ["Reworked", "Archived template actions."]] },
        { version: "1.8.3", changes: [["Fixed", "Ruler import error."]] },
        { version: "1.8.2", changes: [["Added", "Versioned changelog panel."], ["Reworked", "Release notes use four simple categories."]] },
        { version: "1.8.1", changes: [["Added", "Difference-only view."], ["Added", "Opacity and template hotkeys."], ["Added", "Map ruler and template archive."]] },
        { version: "1.7.14", changes: [["Fixed", "Smoother map movement work."]] },
        { version: "1.7.13", changes: [["Fixed", "Deleted templates lingering on the map."]] },
        { version: "1.7.12", changes: [["Reworked", "Light-mode control styling."]] },
        { version: "1.7.7", changes: [["Fixed", "Light-mode section styling."]] },
        { version: "1.7.4", changes: [["Reworked", "Viewport-based template processing."]] },
        { version: "1.6.3", changes: [["Fixed", "Static share-preview loading feedback."]] },
        { version: "1.6.0", changes: [["Fixed", "Large-template small-pixel rendering."]] },
        { version: "1.5.4", changes: [["Reworked", "Lock and share controls."]] },
        { version: "1.5.0", changes: [["Added", "Editor transforms, backups, walkthrough, and update notices."]] },
        { version: "1.4.5", changes: [["Added", "Baseline public release."]] }
    ];

    const pageWin = (typeof unsafeWindow !== "undefined" && unsafeWindow) || window;

    // Console output (audit L-47): failures always; progress notes only when
    // localStorage.rtplDebug is "1".
    let DEBUG = false;
    try { DEBUG = pageWin.localStorage?.getItem("rtplDebug") === "1"; } catch (_) { /* storage blocked */ }
    const LOG = (...a) => { if (DEBUG) console.log("%c[Template]", "color:#3a86ff", ...a); };
    const WARN = (...a) => console.warn("[Template]", ...a);

    // Embedded mode: the new openplace frontend bundles this tool and provides
    // its own launcher button and theme. The host page sets this flag BEFORE
    // loading the script; standalone (userscript) behavior is unchanged.
    const EMBEDDED = pageWin.__openplaceEmbeddedTemplates === true;
    // Unit tests set this flag before they load the file: the pure helpers
    // are exposed at the end and nothing is installed (no UI, no hooks).
    const TEST_MODE = pageWin.__OPENPLACE_TEMPLATE_TEST__ === true;
    // One copy only: with both the userscript and the app's embedded copy
    // loaded, the second would fight the first for the paint hook and the
    // layers (audit BUG-54).
    if (!TEST_MODE) {
        if (pageWin.__rtplRunning) {
            console.warn("[Template] another copy of the overlay is already running; this copy exits.");
            return;
        }
        pageWin.__rtplRunning = true;
    }

    const gpxToLng = (gpx) => (gpx / TILE_SIZE) / TILE_COUNT * 360 - 180;
    const gpyToLat = (gpy) => {
        const tileYFloat = (gpy / TILE_SIZE);
        return Math.atan(Math.sinh(Math.PI * (1 - 2 * tileYFloat / TILE_COUNT))) * 180 / Math.PI;
    };
    const lngToGpx = (lng) => ((lng + 180) / 360 * TILE_COUNT) * TILE_SIZE;
    const latToGpy = (lat) => {
        const latRad = lat * Math.PI / 180;
        const tileYFloat = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * TILE_COUNT;
        return tileYFloat * TILE_SIZE;
    };

    // In-tile pixel numbers: 0-based in the app, like its own pixel panel;
    // 1-based in the userscript, as before (audit B-75).
    const PX_BASE = EMBEDDED ? 0 : 1;
    const PX_MAX = TILE_SIZE - 1 + PX_BASE;
    const gpToTilePixel = (gpx, gpy) => {
        const tx = Math.floor(gpx / TILE_SIZE);
        const ty = Math.floor(gpy / TILE_SIZE);
        const px = Math.floor(gpx - tx * TILE_SIZE) + PX_BASE;
        const py = Math.floor(gpy - ty * TILE_SIZE) + PX_BASE;
        return { tx, ty, px, py };
    };

    const PAID_PALETTE_INDEX = 32;
    const PALETTE = [
        ["Black",1,[0,0,0]],["Dark Gray",2,[60,60,60]],["Gray",3,[120,120,120]],
        ["Medium Gray",32,[170,170,170]],["Light Gray",4,[210,210,210]],["White",5,[255,255,255]],
        ["Deep Red",6,[96,0,24]],["Dark Red",33,[165,14,30]],["Red",7,[237,28,36]],
        ["Light Red",34,[250,128,114]],["Dark Orange",35,[228,92,26]],["Orange",8,[255,127,39]],
        ["Gold",9,[246,170,9]],["Yellow",10,[249,221,59]],["Light Yellow",11,[255,250,188]],
        ["Dark Goldenrod",37,[156,132,49]],["Goldenrod",38,[197,173,49]],["Light Goldenrod",39,[232,212,95]],
        ["Dark Olive",40,[74,107,58]],["Olive",41,[90,148,74]],["Light Olive",42,[132,197,115]],
        ["Dark Green",12,[14,185,104]],["Green",13,[19,230,123]],["Light Green",14,[135,255,94]],
        ["Dark Teal",15,[12,129,110]],["Teal",16,[16,174,166]],["Light Teal",17,[19,225,190]],
        ["Dark Cyan",43,[15,121,159]],["Cyan",20,[96,247,242]],["Light Cyan",44,[187,250,242]],
        ["Dark Blue",18,[40,80,158]],["Blue",19,[64,147,228]],["Light Blue",45,[125,199,255]],
        ["Dark Indigo",46,[77,49,184]],["Indigo",21,[107,80,246]],["Light Indigo",22,[153,177,251]],
        ["Dark Slate Blue",47,[74,66,132]],["Slate Blue",48,[122,113,196]],["Light Slate Blue",49,[181,174,241]],
        ["Dark Purple",23,[120,12,153]],["Purple",24,[170,56,185]],["Light Purple",25,[224,159,249]],
        ["Dark Pink",26,[203,0,122]],["Pink",27,[236,31,128]],["Light Pink",28,[243,141,169]],
        ["Dark Peach",53,[155,82,73]],["Peach",54,[209,128,120]],["Light Peach",55,[250,182,164]],
        ["Dark Brown",29,[104,70,52]],["Brown",30,[149,104,42]],["Light Brown",50,[219,164,99]],
        ["Dark Tan",56,[123,99,82]],["Tan",57,[156,132,107]],["Light Tan",36,[214,181,148]],
        ["Dark Beige",51,[209,128,81]],["Beige",31,[248,178,119]],["Light Beige",52,[255,197,165]],
        ["Dark Stone",61,[109,100,63]],["Stone",62,[148,140,107]],["Light Stone",63,[205,197,158]],
        ["Dark Slate",58,[51,57,65]],["Slate",59,[109,117,141]],["Light Slate",60,[179,185,209]]
    ].map(([name, index, rgb]) => ({ name, index, rgb }));

    const PALETTE_BY_INDEX = Object.fromEntries(PALETTE.map((c) => [c.index, c]));

    let userExtraColorsBitmap = 0;

    const isColorUnlocked = (index) => {
        if (index < PAID_PALETTE_INDEX) return true;
        return (userExtraColorsBitmap & (1 << (index - PAID_PALETTE_INDEX))) !== 0;
    };

    const closestInSet = (r, g, b, set) => {
        let best = null, bestD = Infinity;
        for (const c of set) {
            const dr = r - c.rgb[0], dg = g - c.rgb[1], db = b - c.rgb[2];
            const d = dr * dr + dg * dg + db * db;
            if (d < bestD) { bestD = d; best = c; }
        }
        return best;
    };

    const getBackendBase = () => {
        try {
            const api = pageWin.__openplaceApiBase;
            if (typeof api === "string" && /^https?:\/\//i.test(api)) return api.replace(/\/$/, "");
            const u = pageWin.__NUXT__?.config?.public?.backendUrl;
            if (typeof u === "string" && u.length) return u.replace(/\/$/, "");
        } catch (e) {  }
        return location.origin;
    };
    const SEASON = typeof pageWin.__openplaceSeason === "string" && /^s\d{1,4}$/.test(pageWin.__openplaceSeason) ? pageWin.__openplaceSeason : "s0";

    const me = { droplets: null, charges: null, max: null, cooldownMs: null, syncAt: 0, liveCharges: null, liveMax: null };
    let accountRefreshTimer = null;
    let accountMirrorObserver = null, accountMirrorQueued = false;

    /** Apply a /me profile (fetched here, or handed over by the host app). */
    function applyMe(u) {
        if (!u) {
            userExtraColorsBitmap = 0;
            favoriteLocations = [];
            me.droplets = me.charges = me.max = me.cooldownMs = null;
            updateAccountBar();
            return;
        }
        const bm = Number(u.extraColorsBitmap);
        if (Number.isFinite(bm)) userExtraColorsBitmap = bm | 0;
        if (typeof u.droplets === "number") me.droplets = u.droplets;
        if (Array.isArray(u.favoriteLocations)) favoriteLocations = u.favoriteLocations;
        if (u.charges && typeof u.charges.count === "number") {
            me.charges = u.charges.count;
            me.max = u.charges.max;
            me.cooldownMs = u.charges.cooldownMs;
            me.syncAt = Date.now();
        }
        updateAccountBar();
    }

    async function fetchUserColors() {
        try {
            const res = await fetch(`${getBackendBase()}/me`, { credentials: "include" });
            if (!res.ok) return;
            const data = await res.json();
            applyMe(data?.user ?? data);
        } catch (e) {  }
    }

    function queueAccountRefresh(delay = 700) {
        // Embedded: the app refreshes its own profile after a paint and hands
        // it over through the "openplace:me" event (audit P13).
        if (EMBEDDED) return;
        clearTimeout(accountRefreshTimer);
        accountRefreshTimer = setTimeout(() => {
            accountRefreshTimer = null;
            fetchUserColors();
        }, delay);
    }

    function estimatedCharges() {
        if (me.charges == null || me.max == null || !me.cooldownMs) return me.charges;
        return Math.min(me.max, me.charges + (Date.now() - me.syncAt) / me.cooldownMs);
    }

    function syncLiveChargeStatus() {
        // New frontend: machine-readable data attributes on the charge chip.
        const chip = document.querySelector("[data-openplace-charges]");
        if (chip) {
            const charges = Number(chip.getAttribute("data-openplace-charges"));
            const max = Number(chip.getAttribute("data-openplace-charges-max"));
            if (Number.isFinite(charges) && Number.isFinite(max)) {
                me.liveCharges = Math.floor(charges);
                me.liveMax = Math.floor(max);
                updateAccountBar();
                return true;
            }
        }
        // Legacy frontend: parse the "Paint N / M" button text.
        const button = document.querySelector(".paint-button");
        const countdown = button?.querySelector(".paint-button-time")?.textContent || "";
        const buttonText = button?.textContent || "";
        const text = countdown && buttonText.endsWith(countdown) ? buttonText.slice(0, -countdown.length) : buttonText;
        const match = text.match(/\bPaint\s+([\d,]+)\s*\/\s*([\d,]+)/i);
        if (!match) return false;
        const charges = Number(match[1].replace(/,/g, ""));
        const max = Number(match[2].replace(/,/g, ""));
        if (!Number.isFinite(charges) || !Number.isFinite(max)) return false;
        me.liveCharges = charges;
        me.liveMax = max;
        updateAccountBar();
        return true;
    }

    function watchLiveChargeStatus() {
        if (accountMirrorObserver || !document.documentElement) return;
        const schedule = () => {
            if (accountMirrorQueued) return;
            accountMirrorQueued = true;
            requestAnimationFrame(() => {
                accountMirrorQueued = false;
                syncLiveChargeStatus();
            });
        };
        accountMirrorObserver = new MutationObserver(schedule);
        accountMirrorObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        syncLiveChargeStatus();
    }

    const fmtDuration = (ms) => {
        if (ms <= 0) return "full";
        const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
        return h ? `${h}h ${m}m` : m ? `${m}m ${sec}s` : `${sec}s`;
    };

    let accountBarEl = null;
    function updateAccountBar() {
        if (!accountBarEl) return;
        // Embedded in the app the status bar is redundant — the paint HUD
        // already shows charges and the account menu shows droplets.
        if (EMBEDDED || me.charges == null) { accountBarEl.style.display = "none"; return; }
        accountBarEl.style.display = "flex";
        const max = me.liveMax ?? me.max;
        const charges = me.liveCharges ?? estimatedCharges();
        const cur = Math.min(max, Math.max(0, Math.floor(charges)));
        const full = (max - cur) * me.cooldownMs;
        accountBarEl.innerHTML =
            `<span title="Droplets">💧 ${me.droplets != null ? me.droplets.toLocaleString() : "—"}</span>` +
            `<span title="Charges">⚡ ${cur}/${max}</span>` +
            `<span title="Time to full charges">⏳ ${fmtDuration(full)}</span>`;
    }

    function templateTargetAt(gx, gy) {
        let inBounds = false, target = -1, correct = false;
        for (const t of templates) {
            if (!t.visible || t.archived) continue;
            const a = t._analysis;
            if (!a || !a.target) continue;
            const wrappedX = unwrapHorizontalNear(gx, a.gx + a.w / 2);
            if (wrappedX < a.gx || gy < a.gy || wrappedX >= a.gx + a.w || gy >= a.gy + a.h) continue;
            inBounds = true;
            const idx = (gy - a.gy) * a.w + (wrappedX - a.gx);
            const tcol = a.target[idx];
            if (tcol >= 0) { target = tcol; correct = !!(a.correct && a.correct[idx]); break; }
        }
        return { inBounds, target, correct };
    }

    function easyPaintKeep(gx, gy, color) {
        const info = templateTargetAt(gx, gy);
        if (!info.inBounds) return true;
        if (info.target < 0) return false;
        if (info.target !== color) return false;
        if (info.correct) return false;
        return true;
    }

    function filterPaintBody(tx, ty, body) {
        const { colors, coords } = body;
        if (!Array.isArray(colors) || !Array.isArray(coords)) return null;
        const nc = [], nco = [];
        let removed = 0;
        for (let i = 0; i < colors.length; i++) {
            const x = coords[2 * i], y = coords[2 * i + 1];
            if (easyPaintKeep(tx * TILE_SIZE + x, ty * TILE_SIZE + y, colors[i])) { nc.push(colors[i]); nco.push(x, y); }
            else removed++;
        }
        if (!removed) return null;
        return { ...body, colors: nc, coords: nco };
    }

    let analysisRefreshTimer = null;
    function scheduleAnalysisRefresh() {
        clearTimeout(analysisRefreshTimer);
        analysisRefreshTimer = setTimeout(() => { try { autoAnalyzeTick(); } catch (e) {} }, 1500);
    }

    let paintFilter = null;
    function setupPaintFilter() {
        if (pageWin.__rtplPaintHook) return;
        const orig = pageWin.fetch;
        if (typeof orig !== "function") return;
        const hook = function (input, init) {
            // A standalone copy that stood down (see standDownOnSpa) keeps a
            // plain pass-through if the page already holds this function.
            if (!paintFilter) return orig.apply(this, [input, init]);
            let isPaint = false;
            try {
                const url = typeof input === "string" ? input : (input && input.url) || "";
                const m = url.match(/\/s\d+\/pixel\/(\d+)\/(\d+)(?:[/?#]|$)/);
                if (m && init && /post/i.test(init.method || "")) {
                    isPaint = true;
                    if (typeof init.body === "string") {
                        const paintBody = JSON.parse(init.body);
                        if (Array.isArray(paintBody.colors) && paintBody.colors.length) setSelectedPaintColor(paintBody.colors[0]);
                        if (gEasyPaint) {
                            const filtered = filterPaintBody(parseInt(m[1]), parseInt(m[2]), paintBody);
                        if (filtered) {
                            if (filtered.colors.length === 0) {

                                LOG("easy paint: nothing to paint here, request skipped");
                                scheduleAnalysisRefresh();
                                const R = pageWin.Response || Response;
                                return Promise.resolve(new R(JSON.stringify({ painted: 0, skippedByTemplateOverlay: true }), {
                                    status: 200, headers: { "Content-Type": "application/json", "X-Template-Overlay": "easy-paint-skipped" }
                                }));
                            }
                            LOG(`easy paint: painting ${filtered.colors.length} matching pixel(s)`);
                            init = Object.assign({}, init, { body: JSON.stringify(filtered) });
                        }
                        }
                    }
                }
            } catch (e) {  }
            const res = orig.apply(this, [input, init]);
            if (isPaint) { try { res.then(() => scheduleAnalysisRefresh(), () => {}); } catch (e) {  } }
            return res;
        };
        pageWin.fetch = hook;
        paintFilter = { orig, hook };
        pageWin.__rtplPaintHook = true;
        LOG("paint filter installed");
    }

    function removePaintFilter() {
        if (!paintFilter) return;
        if (pageWin.fetch === paintFilter.hook) pageWin.fetch = paintFilter.orig;
        paintFilter = null;
        pageWin.__rtplPaintHook = false;
    }

    // The new openplace frontend (a single-page app) marks its index.html
    // with <meta name="openplace-frontend" content="spa"> and bundles its own
    // embedded copy of this tool. When it is served at a URL this userscript
    // matches (/beta*), the standalone copy stands down before it builds any
    // UI, so the app's embedded copy can run (audit B-79).
    const hostIsSpa = () => pageWin.__openplaceEmbeddedTemplates === true
        || !!document.querySelector('meta[name="openplace-frontend"][content="spa"]');
    function standDownOnSpa() {
        if (EMBEDDED || !hostIsSpa()) return false;
        removePaintFilter();
        pageWin.__rtplRunning = false;
        console.info("[Template] the openplace app bundles its own template overlay; the userscript copy stays inactive on this page.");
        return true;
    }

    const STORE_KEY = "rtpl_templates_v1";
    const SETTINGS_KEY = "rtpl_settings_v1";
    const PRESETS_KEY = "rtpl_presets_v1";
    const hasGM = typeof GM !== "undefined" && GM.getValue && GM.setValue;

    async function rawGet(key) {
        try {
            if (hasGM) return await GM.getValue(key, null);
            return localStorage.getItem(key);
        } catch (e) { return null; }
    }
    let lastStorageWarning = 0;
    function storageFullWarning() {
        if (Date.now() - lastStorageWarning <= 30_000) return;
        lastStorageWarning = Date.now();
        try { showToast("Could not save your templates: the browser storage is full. Export a backup and remove or shrink some templates.", "error", 8000); } catch (_) {}
    }
    /** Returns true when the value was stored. A failure (quota) is shown to the player (audit BUG-51). */
    async function rawSet(key, value) {
        try {
            if (hasGM) await GM.setValue(key, value);
            else localStorage.setItem(key, value);
            return true;
        } catch (e) {
            WARN("save failed (storage may be full)", e);
            storageFullWarning();
            return false;
        }
    }

    // ---- Template storage (audit P-9) --------------------------------------
    // With GM storage (userscript managers) everything stays there, as before.
    // Elsewhere (the app's embedded copy) each template image is one record in
    // IndexedDB and localStorage keeps only the small metadata list
    // (STORE_KEY_V2), so large templates no longer fill the page's ~5 MB
    // localStorage quota. The old format (STORE_KEY, images inline) moves over
    // on the first load; without IndexedDB it stays in use.
    const STORE_KEY_V2 = "rtpl_templates_v2";
    const IMAGE_DB_NAME = "rtpl-template-images";
    const IMAGE_STORE = "images";
    let storageMode = hasGM ? "gm" : "inline"; // "gm" | "idb" | "inline" | "blocked"
    let imageDb = null;
    const storedImages = new Map(); // template id → data URL held by IndexedDB
    let saveChain = Promise.resolve();
    let savesFrozen = false;

    function openImageDb(timeoutMs = 4000) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = (db) => {
                if (settled) { try { db?.close(); } catch (_) {} return; }
                settled = true;
                clearTimeout(timer);
                resolve(db);
            };
            const timer = setTimeout(() => finish(null), timeoutMs);
            try {
                const idb = pageWin.indexedDB;
                if (!idb) { finish(null); return; }
                const request = idb.open(IMAGE_DB_NAME, 1);
                request.onupgradeneeded = () => {
                    if (!request.result.objectStoreNames.contains(IMAGE_STORE)) request.result.createObjectStore(IMAGE_STORE);
                };
                request.onsuccess = () => finish(request.result);
                request.onerror = () => finish(null);
                request.onblocked = () => finish(null);
            } catch (_) { finish(null); }
        });
    }
    /** Runs fn(store) in one transaction; resolves when it commits. */
    function imageTransaction(mode, fn) {
        return new Promise((resolve, reject) => {
            const tx = imageDb.transaction(IMAGE_STORE, mode);
            fn(tx.objectStore(IMAGE_STORE));
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed"));
            tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
        });
    }
    async function readStoredImages() {
        const images = new Map();
        await imageTransaction("readonly", (store) => {
            const cursor = store.openCursor();
            cursor.onsuccess = () => {
                const c = cursor.result;
                if (!c) return;
                if (typeof c.value === "string" && Number.isInteger(c.key)) images.set(c.key, c.value);
                c.continue();
            };
        });
        return images;
    }
    const parseStored = (text) => { try { const v = text ? JSON.parse(text) : null; return Array.isArray(v) ? v : null; } catch (_) { return null; } };
    const metadataOf = (t) => { const meta = serialize(t); delete meta.dataUrl; return meta; };

    /** Write the template list: changed images, then the metadata, then drop old images. */
    async function writeTemplates(list) {
        if (storageMode === "blocked") return false;
        if (storageMode !== "idb") return rawSet(STORE_KEY, JSON.stringify(list.map(serialize)));
        try {
            const ids = new Set(list.map((t) => t.id));
            const changed = list.filter((t) => storedImages.get(t.id) !== t.dataUrl);
            if (changed.length) await imageTransaction("readwrite", (store) => { for (const t of changed) store.put(t.dataUrl, t.id); });
            for (const t of changed) storedImages.set(t.id, t.dataUrl);
            if (!await rawSet(STORE_KEY_V2, JSON.stringify(list.map(metadataOf)))) return false;
            const stale = [...storedImages.keys()].filter((id) => !ids.has(id));
            if (stale.length) {
                await imageTransaction("readwrite", (store) => { for (const id of stale) store.delete(id); });
                for (const id of stale) storedImages.delete(id);
            }
            return true;
        } catch (e) {
            WARN("saving template images failed", e);
            storageFullWarning();
            return false;
        }
    }

    /** Load the saved templates (normalised) and pick the storage mode; migrates old saves. */
    async function loadTemplates() {
        if (storageMode === "gm") return normalizeTemplateList(parseStored(await rawGet(STORE_KEY))).map(liveTemplate);
        const legacy = parseStored(await rawGet(STORE_KEY));
        const meta = parseStored(await rawGet(STORE_KEY_V2));
        imageDb = await openImageDb();
        const unavailable = () => {
            if (legacy || !meta?.length) { storageMode = "inline"; return normalizeTemplateList(legacy).map(liveTemplate); }
            // The templates live in IndexedDB, which this session cannot read: leave them untouched.
            storageMode = "blocked";
            setTimeout(() => showToast("Your templates are saved in this browser's database, which is not available right now (private window or blocked storage). Changes are not saved in this session.", "error", 10000), 0);
            return [];
        };
        if (!imageDb) return unavailable();
        try {
            for (const [id, image] of await readStoredImages()) storedImages.set(id, image);
        } catch (e) {
            WARN("reading template images failed", e);
            imageDb = null;
            return unavailable();
        }
        storageMode = "idb";
        if (legacy) {
            // Saves by an older copy (images inline): they are the newest data. Move them over.
            const list = normalizeTemplateList(legacy).map(liveTemplate);
            if (await writeTemplates(list)) {
                try { localStorage.removeItem(STORE_KEY); } catch (_) {}
                LOG(`moved ${list.length} saved template(s) to IndexedDB`);
            } else {
                storageMode = "inline";
            }
            return list;
        }
        const records = (meta || []).map((m) => (m && typeof m === "object" ? { ...m, dataUrl: storedImages.get(m.id) } : m));
        const list = normalizeTemplateList(records).map(liveTemplate);
        const missing = (meta || []).length - list.length;
        if (missing > 0) setTimeout(() => showToast(`${missing} saved template${missing === 1 ? "" : "s"} could not be loaded (image missing from the browser's database).`, "error", 8000), 0);
        return list;
    }

    let saveTimer = null;
    function storeSet() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            if (savesFrozen) return;
            saveChain = saveChain.then(() => writeTemplates(templates)).catch((e) => WARN("save failed", e));
        }, 400);
    }

    const settingsSnapshot = () => ({ errorMode, gOutlineMode, gShrink, gEasyPaint, gHideCompleted, dlOutline, gPanStep, gTeleportCap, gColorSort, gMapScaleAlgorithm, gEditorScaleAlgorithm, gSelectedColorMode, selectedPaintColor, archiveExpanded, panelPosition, fabPosition, panelOpen, performanceMode, walkthroughSeen, lastSeenVersion, uiTheme });
    function saveSettings() {
        rawSet(SETTINGS_KEY, JSON.stringify(settingsSnapshot()));
    }

    const COLOR_SORTS = ["count", "countAsc", "missing", "missingAsc", "id", "name"];
    const isScaleAlgorithm = (v) => SCALE_ALGORITHMS.some(([k]) => k === v);
    const finitePoint = (p) => (Number.isFinite(p?.left) && Number.isFinite(p?.top) ? { left: p.left, top: p.top } : undefined);
    /** The known settings only, each with its own check (audit X-16): used on load and on backup import. */
    function sanitizeSettings(s) {
        const out = {};
        if (!s || typeof s !== "object") return out;
        for (const key of ["errorMode", "gShrink", "gEasyPaint", "gHideCompleted", "dlOutline", "gSelectedColorMode", "archiveExpanded", "panelOpen", "performanceMode", "walkthroughSeen"]) {
            if (typeof s[key] === "boolean") out[key] = s[key];
        }
        if (out.gEasyPaint === undefined && typeof s.gSkipCorrect === "boolean") out.gEasyPaint = s.gSkipCorrect;
        if (OUTLINE_MODES.includes(s.gOutlineMode)) out.gOutlineMode = s.gOutlineMode;
        if (Number.isFinite(s.gPanStep) && s.gPanStep > 0) out.gPanStep = clamp(s.gPanStep, 1, 5000);
        if (Number.isFinite(s.gTeleportCap)) out.gTeleportCap = clamp(Math.trunc(s.gTeleportCap), 1, 1000);
        if (COLOR_SORTS.includes(s.gColorSort)) out.gColorSort = s.gColorSort;
        if (isScaleAlgorithm(s.gMapScaleAlgorithm)) out.gMapScaleAlgorithm = s.gMapScaleAlgorithm;
        if (isScaleAlgorithm(s.gEditorScaleAlgorithm)) out.gEditorScaleAlgorithm = s.gEditorScaleAlgorithm;
        if (isPaletteIndex(s.selectedPaintColor)) out.selectedPaintColor = s.selectedPaintColor;
        const panelAt = finitePoint(s.panelPosition), fabAt = finitePoint(s.fabPosition);
        if (panelAt) out.panelPosition = panelAt;
        if (fabAt) out.fabPosition = fabAt;
        if (typeof s.lastSeenVersion === "string" && s.lastSeenVersion.length <= 40) out.lastSeenVersion = s.lastSeenVersion;
        if (s.uiTheme === "light" || s.uiTheme === "dark") out.uiTheme = s.uiTheme;
        return out;
    }
    async function loadSettings() {
        let s;
        try {
            const v = await rawGet(SETTINGS_KEY);
            if (!v) return;
            s = sanitizeSettings(JSON.parse(v));
        } catch (e) { return; }
        if (s.errorMode !== undefined) errorMode = s.errorMode;
        if (s.gOutlineMode !== undefined) gOutlineMode = s.gOutlineMode;
        if (s.gShrink !== undefined) gShrink = s.gShrink;
        if (s.gEasyPaint !== undefined) gEasyPaint = s.gEasyPaint;
        if (s.gHideCompleted !== undefined) gHideCompleted = s.gHideCompleted;
        if (s.dlOutline !== undefined) dlOutline = s.dlOutline;
        if (s.gPanStep !== undefined) gPanStep = s.gPanStep;
        if (s.gTeleportCap !== undefined) gTeleportCap = s.gTeleportCap;
        if (s.gColorSort !== undefined) gColorSort = s.gColorSort;
        if (s.gMapScaleAlgorithm !== undefined) gMapScaleAlgorithm = s.gMapScaleAlgorithm;
        if (s.gEditorScaleAlgorithm !== undefined) gEditorScaleAlgorithm = s.gEditorScaleAlgorithm;
        if (s.gSelectedColorMode !== undefined) gSelectedColorMode = s.gSelectedColorMode;
        if (s.selectedPaintColor !== undefined) selectedPaintColor = s.selectedPaintColor;
        if (s.archiveExpanded !== undefined) archiveExpanded = s.archiveExpanded;
        if (s.panelPosition !== undefined) panelPosition = s.panelPosition;
        if (s.fabPosition !== undefined) fabPosition = s.fabPosition;
        if (s.panelOpen !== undefined) panelOpen = s.panelOpen;
        if (s.performanceMode !== undefined) performanceMode = s.performanceMode;
        if (s.walkthroughSeen !== undefined) walkthroughSeen = s.walkthroughSeen;
        if (s.lastSeenVersion !== undefined) lastSeenVersion = s.lastSeenVersion;
        if (s.uiTheme !== undefined) uiTheme = s.uiTheme;
    }

    const PRESET_NAME_MAX = 120;
    function sanitizePresets(list) {
        return (Array.isArray(list) ? list : [])
            .filter((p) => p && typeof p.name === "string" && Array.isArray(p.colors))
            .map((p) => ({ name: cleanText(p.name, "", PRESET_NAME_MAX), colors: paletteIndices(p.colors) }))
            .filter((p) => p.name);
    }
    async function loadUserPresets() {
        try {
            const v = await rawGet(PRESETS_KEY);
            return sanitizePresets(v ? JSON.parse(v) : []);
        } catch (e) { return []; }
    }
    function saveUserPresets() { rawSet(PRESETS_KEY, JSON.stringify(userPresets)); }

    const serialize = (t) => ({
        id: t.id, name: t.name, dataUrl: t.dataUrl,
        naturalW: t.naturalW, naturalH: t.naturalH,
        gx: t.gx, gy: t.gy, w: t.w, h: t.h,
        opacity: t.opacity, visible: t.visible, locked: t.locked,
        aspectLock: t.aspectLock, disabled: t.disabled, collapsed: t.collapsed, archived: !!t.archived,
        colorUsage: t._usageFor === colorUsageSignature(t) ? t._usage : null,
        colorUsageFor: t._usageFor
    });

    // ---- Input normalisation (audit X-16, X-27, OV-5) ---------------------
    // Saved templates, backups and share codes come from files and codes that
    // players pass around: every field is checked and repaired here, and
    // unknown fields are dropped.
    const TEMPLATE_NAME_MAX = 200;
    const SHARED_NAME_MAX = 120;
    /** Text without control characters, trimmed and capped. */
    function cleanText(value, fallback = "", max = TEMPLATE_NAME_MAX) {
        let out = "";
        for (const ch of String(value ?? "")) {
            const c = ch.codePointAt(0);
            out += c < 32 || (c >= 127 && c < 160) || c === 0x2028 || c === 0x2029 ? " " : ch;
        }
        out = [...out.trim()].slice(0, max).join("").trim();
        return out || fallback;
    }
    const isPaletteIndex = (v) => Number.isInteger(v) && !!PALETTE_BY_INDEX[v];
    const paletteIndices = (list) => (Array.isArray(list) ? [...new Set(list.filter(isPaletteIndex))] : []);
    const finiteNumber = (v) => {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
        return Number.isFinite(n) ? n : null;
    };
    const positiveSize = (v) => { const n = finiteNumber(v); return n != null && n > 0 ? Math.max(1, Math.round(n)) : null; };
    const isImageDataUrl = (v) => typeof v === "string" && /^data:image\//i.test(v);

    /** A normalised record as a live template: the stored colour counts become the cache. */
    function liveTemplate(record) {
        const { colorUsage, colorUsageFor, ...t } = record;
        if (colorUsage && colorUsageFor === colorUsageSignature(t)) {
            t._usage = colorUsage.map((u) => ({ index: u.index, count: u.count, name: PALETTE_BY_INDEX[u.index].name, rgb: PALETTE_BY_INDEX[u.index].rgb }));
            t._usageFor = colorUsageFor;
        }
        return t;
    }

    /** One stored template record, repaired; null when it cannot be used. */
    function normalizeTemplateRecord(raw, requireImage = true) {
        if (!raw || typeof raw !== "object") return null;
        if (requireImage && !isImageDataUrl(raw.dataUrl)) return null;
        let w = positiveSize(raw.w), h = positiveSize(raw.h);
        const naturalW = positiveSize(raw.naturalW), naturalH = positiveSize(raw.naturalH);
        if (w == null || h == null) { w = naturalW; h = naturalH; }
        if (w == null || h == null) return null;
        const safe = safeWorkingSize(w, h);
        if (safe.scaled) { w = safe.w; h = safe.h; }
        const id = finiteNumber(raw.id);
        const opacity = finiteNumber(raw.opacity);
        const bool = (v, fallback) => (typeof v === "boolean" ? v : fallback);
        const gx = finiteNumber(raw.gx), gy = finiteNumber(raw.gy);
        const usage = Array.isArray(raw.colorUsage)
            ? raw.colorUsage.filter((u) => isPaletteIndex(u?.index) && Number.isFinite(u.count) && u.count > 0).map((u) => ({ index: u.index, count: Math.floor(u.count) }))
            : null;
        return {
            id: id != null && id > 0 && Number.isInteger(id) ? id : null,
            name: cleanText(raw.name),
            dataUrl: isImageDataUrl(raw.dataUrl) ? raw.dataUrl : null,
            naturalW: naturalW ?? w, naturalH: naturalH ?? h,
            gx: wrapHorizontal(Math.round(gx ?? 0)),
            gy: clamp(Math.round(gy ?? 0), 0, Math.max(0, WORLD_PIXELS - h)),
            w, h,
            opacity: opacity == null ? 0.7 : clamp(opacity, 0, 1),
            visible: bool(raw.visible, true), locked: bool(raw.locked, false), aspectLock: bool(raw.aspectLock, true),
            collapsed: bool(raw.collapsed, false), archived: bool(raw.archived, false),
            disabled: paletteIndices(raw.disabled),
            colorUsage: usage,
            colorUsageFor: typeof raw.colorUsageFor === "string" ? raw.colorUsageFor.slice(0, 64) : null
        };
    }

    /** A list of stored templates: repaired records with unique ids and names. */
    function normalizeTemplateList(list, requireImage = true) {
        const out = [], used = new Set();
        for (const raw of Array.isArray(list) ? list : []) {
            const t = normalizeTemplateRecord(raw, requireImage);
            if (!t) continue;
            if (t.id != null && !used.has(t.id)) used.add(t.id);
            else t.id = null;
            out.push(t);
        }
        let next = 1;
        for (const id of used) next = Math.max(next, id + 1);
        for (const t of out) {
            if (t.id == null) t.id = next++;
            if (!t.name) t.name = `template ${t.id}`;
        }
        return out;
    }

    const BACKUP_FORMAT = "openplace-template-overlay-backup";
    function downloadBackup() {
        const backup = { format: BACKUP_FORMAT, version: 1, createdAt: new Date().toISOString(), templates: templates.map(serialize), settings: settingsSnapshot(), presets: userPresets };
        const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `openplace-template-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast("Backup exported.", "success");
    }

    async function importBackup(file) {
        showToast("Reading backup…", "progress", 0);
        let backup = null;
        try { backup = JSON.parse(await file.text()); } catch (_) { backup = null; }
        if (!backup || backup.format !== BACKUP_FORMAT || !Array.isArray(backup.templates) || !Array.isArray(backup.presets)) throw new Error("This is not a valid openplace Template Overlay backup.");
        const templatesBackup = normalizeTemplateList(backup.templates);
        const skipped = backup.templates.length - templatesBackup.length;
        const skippedNote = skipped ? ` ${skipped} damaged entr${skipped === 1 ? "y is" : "ies are"} skipped.` : "";
        if (!confirm(`Restore ${templatesBackup.length} template${templatesBackup.length === 1 ? "" : "s"}?${skippedNote} This replaces your current templates, presets, and settings.`)) { showToast("Backup import cancelled.", "info"); return; }
        clearTimeout(saveTimer);
        savesFrozen = true; // no pending save may overwrite the restored list before the reload
        await saveChain;
        const stored = await writeTemplates(templatesBackup.map(liveTemplate));
        const storedPresets = await rawSet(PRESETS_KEY, JSON.stringify(sanitizePresets(backup.presets)));
        const storedSettings = await rawSet(SETTINGS_KEY, JSON.stringify(sanitizeSettings(backup.settings)));
        if (!stored || !storedPresets || !storedSettings) {
            savesFrozen = false;
            throw new Error("The backup could not be stored: the browser storage is full. Remove some templates and try again.");
        }
        showToast("Backup restored. Reloading…", "success", 1200);
        setTimeout(() => location.reload(), 300);
    }

    let map = null;

    let templates = [];
    let selectedId = null;
    let nextId = 1;
    let errorMode = false;
    let gOutlineMode = "off";
    const OUTLINE_MODES = ["off", "all", "outer"];
    const OUTLINE_LABELS = { off: "Off", all: "All edges", outer: "Outer edge" };
    let gShrink = true;
    const SHRINK = 3;
    const DOT_FULL_PIXEL_LIMIT = 4_000_000;
    const MIN_TEMPLATE_ZOOM = 9;
    const DOT_ZOOM = 13;
    let gEasyPaint = false;
    let gHideCompleted = false;
    let gPanStep = 150;
    // Missing-pixel limit for the color list's 📍 button (1–1000).
    let gTeleportCap = 100;
    let gColorSort = "count";

    let gMapScaleAlgorithm = "high", gEditorScaleAlgorithm = "high";
    let gSelectedColorMode = false;
    let archiveExpanded = false;
    let panelPosition = null, fabPosition = null, panelOpen = false;
    let performanceMode = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    let walkthroughSeen = false, lastSeenVersion = "";
    let uiTheme = "dark";

    let lastPixel = null;
    // favoriteLocations from /me: lets a favourite-pin click resolve to the
    // pin's exact pixel at any zoom (see attachFavoriteMarkerHandler).
    let favoriteLocations = [];
    let selectedPaintColor = null;

    function applyTheme() {
        const light = uiTheme === "light";
        for (const el of [panel, fab, editor, toastEl, shareDialog?.root, document.querySelector(".rtpl-walk-root")]) el?.classList.toggle("rtpl-light", light);
        const button = panel?.querySelector(".rtpl-theme");
        if (button) {
            const nextTheme = light ? "dark" : "light";
            button.textContent = light ? "☾" : "☀";
            button.title = `Use ${nextTheme} theme`;
            button.setAttribute("aria-label", `Use ${nextTheme} theme`);
        }
    }
    function setTheme(theme) {
        uiTheme = theme === "light" ? "light" : "dark";
        applyTheme();
        saveSettings();
    }
    function templateInViewport(t) {
        if (!map || !t?.visible || t.archived || map.getZoom() < MIN_TEMPLATE_ZOOM) return false;
        const canvas = map.getCanvas?.();
        const scale = screenPerGlobalPx();
        if (!canvas || !Number.isFinite(scale) || scale <= 0) return true;
        const center = map.getCenter();
        const centerX = lngToGpx(center.lng), centerY = latToGpy(center.lat);
        const pad = TILE_SIZE;
        const halfW = canvas.clientWidth / (2 * scale) + pad + t.w / 2;
        const halfH = canvas.clientHeight / (2 * scale) + pad + t.h / 2;
        return wrappedPixelDistance(t.gx + t.w / 2 - centerX) <= halfW
            && Math.abs(t.gy + t.h / 2 - centerY) <= halfH;
    }

    const templateCanBackgroundWork = (t) => !!(t?.locked && !map?.isMoving?.() && templateInViewport(t));

    const gridSignature = (t) => `${renderSig(t)}|${t.w}x${t.h}`;

    function refreshViewportTemplateRenders() {
        if (!map) return;
        for (const t of templates) {
            const inViewport = templateInViewport(t);
            if (inViewport !== !!t._inViewport || (inViewport && t._gridSig !== gridSignature(t))) queueTemplateRender(t);
        }
    }

    function updateSelectedColorTemplates() {
        if (!map) return;
        for (const t of templates) if (t.locked && templateInViewport(t)) queueTemplateRender(t);
    }

    function setSelectedPaintColor(index) {
        if (!PALETTE_BY_INDEX[index] || selectedPaintColor === index) return;
        selectedPaintColor = index;
        saveSettings();
        updateSelectedColorTemplates();
    }

    function paletteColorFromElement(el) {
        const card = el.closest?.(".palette-card, [data-openplace-palette]");
        for (let node = el; node && node !== document.body; node = node.parentElement) {
            for (const attr of ["data-color", "data-color-index", "data-palette-index", "value", "aria-label", "title"]) {
                const value = node.getAttribute?.(attr);
                if (!value) continue;
                const numeric = Number(value);
                if (PALETTE_BY_INDEX[numeric]) return numeric;
                const found = PALETTE.find((c) => c.name.toLowerCase() === value.trim().toLowerCase());
                if (found) return found.index;
            }
            if (!card || node === card || !/background(?:-color)?\s*:/.test(node.getAttribute?.("style") || "")) continue;
            const match = getComputedStyle(node).backgroundColor.match(/\d+/g);
            if (match?.length >= 3 && (match.length < 4 || Number(match[3]) > 0)) {
                const color = closestInSet(Number(match[0]), Number(match[1]), Number(match[2]), PALETTE);
                if (color) return color.index;
            }
        }
        return null;
    }

    function attachPaletteSelectionTracking() {
        document.addEventListener("click", (e) => {
            const el = e.target instanceof Element ? e.target : null;
            if (!el?.closest(".palette-card, [data-openplace-palette]")) return;
            const color = paletteColorFromElement(el);
            if (color != null) setSelectedPaintColor(color);
        }, true);
    }

    const getTpl = (id) => templates.find((t) => t.id === id) || null;
    const selected = () => getTpl(selectedId);

    const renderSig = (t) => {
        const selected = gSelectedColorMode && t.locked ? selectedPaintColor ?? "none" : "all";
        return `${gMapScaleAlgorithm}|${gOutlineMode}|${selected}|${(t.disabled || []).join(",")}`;
    };

    function ensureImg(t) {
        if (t._imgEl) return Promise.resolve(t._imgEl);
        if (!t._imgPromise) t._imgPromise = loadImage(t.dataUrl).then((im) => { t._imgEl = im; return im; });
        return t._imgPromise;
    }

    /** Keep only edge pixels: an opaque pixel stays when one of its 8
     *  neighbours is off the image or transparent — or, in "all" mode, has
     *  another colour. No allocation per pixel (audit P-36). */
    function applyOutline(d, w, h, mode) {
        const snap = new Uint8ClampedArray(d);
        const W = w * 4, all = mode === "all";
        const differs = (i, j) => snap[j + 3] <= 128
            || (all && (snap[j] !== snap[i] || snap[j + 1] !== snap[i + 1] || snap[j + 2] !== snap[i + 2]));
        for (let y = 0; y < h; y++) {
            const inner = y > 0 && y < h - 1;
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4;
                if (snap[i + 3] <= 128) continue;
                // A missing neighbour (image border) always makes an edge.
                const edge = !inner || x === 0 || x === w - 1
                    || differs(i, i - 4) || differs(i, i + 4) || differs(i, i - W) || differs(i, i + W)
                    || differs(i, i - W - 4) || differs(i, i - W + 4) || differs(i, i + W - 4) || differs(i, i + W + 4);
                if (!edge) d[i + 3] = 0;
            }
        }
    }

    // ---- Palette quantisation (audit P-31, P-32, P-33) ---------------------
    // One palette-index pass per (image, size, sampling) feeds the grid, the
    // colour counts and the analysis target. Exact palette colours (all
    // painted tiles, most pixel art) skip the 63-colour search.
    const PALETTE_BY_RGB = new Map(PALETTE.map((c) => [(c.rgb[0] << 16) | (c.rgb[1] << 8) | c.rgb[2], c.index]));
    const MEMO_LIMIT = 65_536;
    function paletteIndexOf(r, g, b, memo) {
        const key = (r << 16) | (g << 8) | b;
        const exact = PALETTE_BY_RGB.get(key);
        if (exact !== undefined) return exact;
        let index = memo.get(key);
        if (index === undefined) {
            index = closestInSet(r, g, b, PALETTE)?.index ?? -1;
            if (memo.size < MEMO_LIMIT) memo.set(key, index);
        }
        return index;
    }
    const quantSignature = (t) => `${gMapScaleAlgorithm}|${t.w}x${t.h}|${t.naturalW}x${t.naturalH}`;
    /** Palette index of every template pixel at the template size (-1 = transparent). */
    async function quantizedIndices(t) {
        if (t._quant?.sig === quantSignature(t)) return t._quant;
        const img = await ensureImg(t);
        const sig = quantSignature(t);
        if (t._quant?.sig === sig) return t._quant;
        const w = t.w, h = t.h, n = w * h;
        const d = scaledImageData(img, t.naturalW, t.naturalH, w, h, gMapScaleAlgorithm);
        const indices = new Int16Array(n);
        const memo = new Map();
        for (let p = 0, i = 0; p < n; p++, i += 4) indices[p] = d[i + 3] <= 128 ? -1 : paletteIndexOf(d[i], d[i + 1], d[i + 2], memo);
        t._quant = { sig, indices, w, h };
        return t._quant;
    }
    /** The quantised pixels without the template's disabled colours (shared array when none are disabled). */
    function targetIndices(t, quant) {
        const disabled = t.disabled || [];
        if (!disabled.length) return quant.indices;
        const key = disabled.join(",");
        if (t._targetCache?.indices === quant.indices && t._targetCache.key === key) return t._targetCache.target;
        const off = new Set(disabled), target = Int16Array.from(quant.indices);
        for (let p = 0; p < target.length; p++) if (target[p] >= 0 && off.has(target[p])) target[p] = -1;
        t._targetCache = { indices: quant.indices, key, target };
        return target;
    }

    const ERR_YELLOW = [255, 224, 0];
    const ERR_RED = [255, 40, 40];

    async function analyzeTemplate(t) {
        if (!templateCanBackgroundWork(t)) return null;
        const workVersion = t._workVersion || 0;
        const quant = await quantizedIndices(t);
        if (!templateCanBackgroundWork(t) || workVersion !== (t._workVersion || 0) || quant.w !== t.w || quant.h !== t.h) return null;
        const target = targetIndices(t, quant);
        const n = target.length;
        const gx = t.gx, gy = t.gy, w = t.w, h = t.h;

        const { canvas: composite, ctx } = await compositeRegion(gx, gy, w, h);
        if (!templateCanBackgroundWork(t) || workVersion !== (t._workVersion || 0) || gx !== t.gx || gy !== t.gy) return null;
        const pd = ctx.getImageData(0, 0, w, h).data;
        composite.width = 0; composite.height = 0; // free the backing store now

        // The yellow/red difference image is only needed for Difference only (audit P-7).
        let err = null, ectx = null, eImg = null, ed = null;
        if (errorMode) {
            err = document.createElement("canvas");
            err.width = w; err.height = h;
            ectx = err.getContext("2d");
            eImg = ectx.createImageData(w, h);
            ed = eImg.data;
        }

        const perColor = new Map();
        const correctMask = new Uint8Array(n);
        const memo = new Map();
        let correct = 0, missing = 0, wrong = 0;

        // Per-colour counts cover every colour, hidden ones too, so unchecking
        // a colour keeps its "left to place" number. Totals, the mask and the
        // difference image only cover the colours that are shown.
        const all = quant.indices;
        for (let p = 0; p < n; p++) {
            const qi = all[p];
            if (qi < 0) continue;
            let pc = perColor.get(qi);
            if (!pc) { pc = { total: 0, correct: 0 }; perColor.set(qi, pc); }
            pc.total++;

            const i = p * 4;
            const painted = pd[i + 3] > 128;
            const match = painted && paletteIndexOf(pd[i], pd[i + 1], pd[i + 2], memo) === qi;
            if (match) pc.correct++;
            if (target[p] < 0) continue;
            let col;
            if (!painted) {
                missing++; col = ERR_YELLOW;
            } else if (match) {
                correct++; correctMask[p] = 1; continue;
            } else {
                wrong++; col = ERR_RED;
            }
            if (ed) { ed[i] = col[0]; ed[i + 1] = col[1]; ed[i + 2] = col[2]; ed[i + 3] = 255; }
        }
        if (ectx) ectx.putImageData(eImg, 0, 0);

        const total = correct + missing + wrong;
        t._analysis = {
            perColor, totals: { correct, missing, wrong, total }, errorCanvas: err, when: Date.now(),
            target, correct: correctMask, gx, gy, w, h
        };
        return t._analysis;
    }

    const colorUsageSignature = (t) => gMapScaleAlgorithm + "|" + t.w + "x" + t.h;

    async function computeColorUsage(t) {
        const sig = colorUsageSignature(t);
        const cached = () => t._usage && t._usageFor === sig ? t._usage : [];
        if (!templateCanBackgroundWork(t)) return cached();
        if (t._usage && t._usageFor === sig) return t._usage;
        if (t._usageTask?.sig === sig) return t._usageTask.promise;
        const workVersion = t._workVersion || 0;
        const task = (async () => {
            const quant = await quantizedIndices(t);
            if (!templateCanBackgroundWork(t) || workVersion !== (t._workVersion || 0) || colorUsageSignature(t) !== sig) return cached();
            const counts = new Int32Array(64);
            for (const index of quant.indices) if (index >= 0) counts[index]++;
            const usage = [];
            for (let index = 0; index < counts.length; index++) {
                if (counts[index] && PALETTE_BY_INDEX[index]) usage.push({ index, count: counts[index], name: PALETTE_BY_INDEX[index].name, rgb: PALETTE_BY_INDEX[index].rgb });
            }
            usage.sort((a, b) => b.count - a.count);
            t._usage = usage;
            t._usageFor = sig;
            storeSet();
            return usage;
        })();
        const entry = t._usageTask = { sig, promise: task };
        try {
            return await task;
        } finally {
            if (t._usageTask === entry) t._usageTask = null;
        }
    }

    const queuedColorUsage = new Set();
    let colorUsageRunning = false;

    function queueColorUsage(t) {
        if (!templateCanBackgroundWork(t)) return;
        queuedColorUsage.add(t);
        if (colorUsageRunning) return;
        colorUsageRunning = true;
        requestAnimationFrame(async () => {
            const template = queuedColorUsage.values().next().value;
            queuedColorUsage.delete(template);
            try {
                if (templateCanBackgroundWork(template)) await computeColorUsage(template);
            } catch (e) {
                WARN("color count failed", e);
            } finally {
                colorUsageRunning = false;
                if (queuedColorUsage.size) queueColorUsage(queuedColorUsage.values().next().value);
            }
        });
    }

    const loadImage = (url, label = "image") => new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => img.naturalWidth && img.naturalHeight ? res(img) : rej(new Error(`${label} decoded without usable dimensions.`));
        img.onerror = () => rej(new Error(`${label} could not be decoded. It may be corrupt, unsupported, or too large for this browser.`));
        img.src = url;
    });
    function applyScaleAlgorithm(ctx, algorithm) {
        const mode = SCALE_ALGORITHMS.some(([v]) => v === algorithm) ? algorithm : "high";
        ctx.imageSmoothingEnabled = mode !== "nearest"; ctx.imageSmoothingQuality = mode === "nearest" ? "low" : mode;
    }
    function safeWorkingSize(w, h) {
        w = Number.isFinite(w) && w > 0 ? w : 1;
        h = Number.isFinite(h) && h > 0 ? h : 1;
        const scale = Math.min(1, MAX_WORK_DIM / w, MAX_WORK_DIM / h, Math.sqrt(MAX_WORK_PIXELS / (w * h)));
        return { w: Math.max(1, Math.floor(w * scale)), h: Math.max(1, Math.floor(h * scale)), scaled: scale < .999999 };
    }
    function scaledImageData(src, sw, sh, dw, dh, algorithm) {
        if (algorithm === "high" && (dw < sw || dh < sh)) return downscaleData(src, sw, sh, dw, dh, algorithm);
        const cv = document.createElement("canvas"); cv.width = dw; cv.height = dh;
        const ctx = cv.getContext("2d", { willReadFrequently: true }); applyScaleAlgorithm(ctx, algorithm);
        ctx.drawImage(src, 0, 0, sw, sh, 0, 0, dw, dh); return ctx.getImageData(0, 0, dw, dh).data;
    }

    function rasterCoordinates(x0, x1, y0, y1) {
        const left = wrapHorizontal(x0), right = left + x1 - x0;
        const top = gpyToLat(y0), bottom = gpyToLat(y1);
        return [[gpxToLng(left), top], [gpxToLng(right), top], [gpxToLng(right), bottom], [gpxToLng(left), bottom]];
    }

    function refreshCanvasSource(id) {
        const s = map.getSource(id);
        if (s && typeof s.play === "function") {
            s.play();
            map.triggerRepaint();
            setTimeout(() => { if (typeof s.pause === "function") s.pause(); }, 0);
        }
    }

    const setTemplateOpacity = (t) => {
        if (!map) return;
        const op = t.visible ? t.opacity : 0;
        if (t._tiles) for (const e of t._tiles.values()) {
            if (map.getLayer(e.layerId)) map.setPaintProperty(e.layerId, "raster-opacity", op);
        }
        if (t._dotTiles) for (const e of t._dotTiles.values()) {
            if (map.getLayer(e.layerId)) map.setPaintProperty(e.layerId, "raster-opacity", op);
        }
    };

    function removeFilledTiles(t) {
        if (!t._tiles) return;
        for (const e of t._tiles.values()) {
            if (map.getLayer(e.layerId)) map.removeLayer(e.layerId);
            if (map.getSource(e.sourceId)) map.removeSource(e.sourceId);
        }
        t._tiles.clear();
    }
    function removeDotLayer(t) {
        if (!t._dotTiles) return;
        for (const e of t._dotTiles.values()) {
            if (map.getLayer(e.layerId)) map.removeLayer(e.layerId);
            if (map.getSource(e.sourceId)) map.removeSource(e.sourceId);
        }
        t._dotTiles.clear();
    }

    // Odd, so a dot sits on the centre cell of its S × S block.
    const DOT_SCALE = SHRINK % 2 ? SHRINK : SHRINK + 1;

    const largeDotTemplate = (t) => t.w * t.h > DOT_FULL_PIXEL_LIMIT;

    function wrappedPixelDistance(value) {
        return Math.abs((((value + WORLD_PIXELS / 2) % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS - WORLD_PIXELS / 2);
    }

    function visibleLargeDotTile(tx, ty) {
        const canvas = map?.getCanvas?.();
        if (!canvas) return true;
        const scale = screenPerGlobalPx();
        const center = map.getCenter();
        const centerX = lngToGpx(center.lng), centerY = latToGpy(center.lat);
        const halfW = canvas.clientWidth / (2 * scale) + TILE_SIZE;
        const halfH = canvas.clientHeight / (2 * scale) + TILE_SIZE;
        return wrappedPixelDistance(tx * TILE_SIZE + TILE_SIZE / 2 - centerX) <= halfW
            && Math.abs(ty * TILE_SIZE + TILE_SIZE / 2 - centerY) <= halfH;
    }

    // Templates sit below the host's interactive layers: the legacy hover
    // border, or the app's paint preview and pixel selection (audit BUG-52 —
    // the app has no hover border, so templates used to land on top).
    // The app keeps its paint preview above its pixel selection, so the lowest
    // anchor present in the style wins (audit B-82).
    const TEMPLATE_ANCHOR_LAYERS = ["openplace-hover-border", "openplace-paint-queue-canvas-fill", "openplace-pixel-selection-fill", "openplace-pixel-selection-line"];
    const layerOrder = () => (typeof map.getLayersOrder === "function" ? map.getLayersOrder() : null);
    function templateBeforeId() {
        const present = TEMPLATE_ANCHOR_LAYERS.filter((id) => map.getLayer(id));
        const order = present.length > 1 ? layerOrder() : null;
        if (!order) return present[0];
        return present.reduce((low, id) => (order.indexOf(id) < order.indexOf(low) ? id : low));
    }
    const TEMPLATE_LAYER_ID = /^rtpl-(?:dot-)?lyr-(\d+)-/;
    /** Where new layers of template t go: right below the lowest layer of the
     *  templates above it in the list, else below the anchor. No full restack
     *  per added layer (audit P-57). Null when the map cannot tell its layer
     *  order: then the caller restacks. */
    function layerBeforeIdFor(t) {
        const order = layerOrder();
        if (!order) return null;
        const above = new Set();
        for (const other of templates) { if (other === t) break; above.add(other.id); }
        if (above.size) {
            for (const id of order) {
                const m = TEMPLATE_LAYER_ID.exec(id);
                if (m && above.has(Number(m[1]))) return id;
            }
        }
        return templateBeforeId() ?? undefined;
    }

    function templateMode(t) {
        if (!map || !t.visible || t.archived || !templateInViewport(t)) return "hidden";
        const z = map.getZoom();
        if (z < MIN_TEMPLATE_ZOOM) return "hidden";

        const a = t._analysis;
        if (errorMode && t.visible && a && a.errorCanvas
            && a.w === t.w && a.h === t.h && a.gx === t.gx && a.gy === t.gy) return "err";
        if (t.locked && gShrink && z >= DOT_ZOOM) return "dots";
        return "filled";
    }

    async function updateTemplateTiles(t, version = t._renderVersion || 0) {
        if (!map || t._deleted) return;
        // Adding sources/layers while a style is (re)loading throws MapLibre's
        // "Style is not done loading" — e.g. an image dropped right after the
        // page opens or during a theme's style swap. Wait it out first.
        if (!styleAcceptsLayers(map)) {
            await whenStyleReady(map);
            if (t._deleted || version !== (t._renderVersion || 0)) return;
        }
        if (!t._tiles) t._tiles = new Map();
        const inViewport = templateInViewport(t);
        t._inViewport = inViewport;
        const op = t.visible ? t.opacity : 0;
        const mode = t._mode = templateMode(t);

        if (mode === "hidden") { removeFilledTiles(t); removeDotLayer(t); return; }
        let added = false;
        if (mode === "dots") { removeFilledTiles(t); added = await renderDotLayer(t, op, version); }
        else {
            removeDotLayer(t);
            t._dotGrid = null; t._dotGridSig = null; // only dot mode needs the copy (audit P-7)
            added = await renderFilledTiles(t, op, mode === "err", version);
        }
        if (version !== (t._renderVersion || 0)) return;
        // New layers were placed at their spot when the map knows its layer
        // order; otherwise restack (audit P33).
        if (added === "restack") restackTemplates();
    }

    function updateTemplateMoveCoordinates(t, scaleX = 1, scaleY = 1) {
        if (!map) return;
        // Rigid translate (move) or linear stretch (resize preview): every
        // existing slice keeps its content and is re-placed from its stored
        // position WITHIN the template (offX/offY/ow/oh). Slices stop
        // aligning to server-tile boundaries mid-drag — harmless for
        // rendering — and the drop re-slices/re-renders cleanly.
        const updateTiles = (tiles) => {
            if (!tiles) return;
            for (const e of tiles.values()) {
                if (!(e.ow > 0) || !(e.oh > 0)) continue;
                const ix0 = t.gx + e.offX * scaleX, iy0 = t.gy + e.offY * scaleY;
                const w = e.ow * scaleX, h = e.oh * scaleY;
                try {
                    map.getSource(e.sourceId)?.setCoordinates(rasterCoordinates(ix0, ix0 + w, iy0, iy0 + h));
                } catch (_) {}
            }
        };
        updateTiles(t._tiles);
        updateTiles(t._dotTiles);
        map.triggerRepaint();
    }

    /**
     * The only way to (re)render a template's layers: one pass at a time per
     * template, so two renders can never add the same source (audit B-80).
     * Requests during a pass run once more after it. Resolves when the pass
     * that covers this request is done.
     */
    function queueTemplateRender(t) {
        t._renderVersion = (t._renderVersion || 0) + 1;
        t._renderAgain = true;
        if (t._renderPass) return t._renderPass;
        t._renderPass = (async () => {
            await null; // coalesce the requests of this turn
            try {
                while (t._renderAgain) {
                    t._renderAgain = false;
                    await updateTemplateTiles(t, t._renderVersion);
                }
            } catch (e) { WARN("template render failed", e); }
            finally {
                t._renderPass = null;
                if (t._renderAgain && !t._deleted) queueTemplateRender(t);
            }
        })();
        return t._renderPass;
    }

    function restackTemplates() {
        if (!map) return;
        const before = templateBeforeId();

        for (let i = templates.length - 1; i >= 0; i--) {
            const t = templates[i];
            const ids = [];
            if (t._tiles) for (const e of t._tiles.values()) ids.push(e.layerId);
            if (t._dotTiles) for (const e of t._dotTiles.values()) ids.push(e.layerId);
            for (const id of ids) if (map.getLayer(id)) { try { map.moveLayer(id, before); } catch (e) {  } }
        }
    }

    // Tile canvases follow the screen size of a template pixel below zoom
    // ≈ 11 only; above it they are full size and zoom changes nothing.
    const canvasScaleKey = () => Math.min(1, screenPerGlobalPx());
    /** After a zoom: re-render only templates whose mode or canvas size changes (audit P-34). */
    function refreshTemplateModes() {
        if (!map) return;
        const scaleKey = canvasScaleKey();
        for (const t of templates) {
            const m = templateMode(t);
            if (m !== t._mode || ((m === "filled" || m === "err") && t._scaleKey !== scaleKey)) queueTemplateRender(t);
        }
    }

    const isPOT = (n) => n >= 1 && (n & (n - 1)) === 0;

    function screenPerGlobalPx() {
        try {
            const a = map.project([gpxToLng(0), gpyToLat(0)]);
            const b = map.project([gpxToLng(1), gpyToLat(0)]);
            const d = Math.abs(b.x - a.x);
            return d > 0 ? d : 1;
        } catch (e) { return 1; }
    }

    async function renderGridCanvas(t, onlyColor = null, includeOutline = true) {
        const { indices, w, h } = await quantizedIndices(t);
        const g = document.createElement("canvas");
        g.width = w; g.height = h;
        const gctx = g.getContext("2d", { willReadFrequently: true });
        const out = gctx.createImageData(w, h), d = out.data;
        const ds = new Set(t.disabled || []);
        for (let p = 0, i = 0; p < indices.length; p++, i += 4) {
            const index = indices[p];
            if (index < 0 || ds.has(index) || (onlyColor != null && index !== onlyColor)) continue;
            const rgb = PALETTE_BY_INDEX[index].rgb;
            d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; d[i + 3] = 255;
        }
        if (includeOutline && gOutlineMode !== "off") applyOutline(d, w, h, gOutlineMode);
        gctx.putImageData(out, 0, 0);
        return g;
    }

    async function buildGridCanvas(t) {
        const sig = gridSignature(t);
        if (t._gridCanvas && t._gridSig === sig) return t._gridCanvas;
        const onlyColor = gSelectedColorMode && t.locked ? selectedPaintColor : null;
        const grid = await renderGridCanvas(t, onlyColor);
        t._gridCanvas = grid;
        t._gridSig = sig;
        return grid;
    }

    const mapPreviewSignature = (t) => `${gMapScaleAlgorithm}|${t.naturalW}x${t.naturalH}|${t.w}x${t.h}|${(t.disabled || []).join(",")}`;

    async function createSharePreview(t) {
        const sig = mapPreviewSignature(t);
        if (t._mapPreview && t._mapPreviewSig === sig) return t._mapPreview;
        if (t._mapPreviewPromise && t._mapPreviewPromiseSig === sig) return t._mapPreviewPromise;
        const task = (async () => {
            const grid = await renderGridCanvas(t, null, false);
            const scale = Math.min(1, 512 / Math.max(grid.width, grid.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(grid.width * scale));
            canvas.height = Math.max(1, Math.round(grid.height * scale));
            const ctx = canvas.getContext("2d");
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(grid, 0, 0, canvas.width, canvas.height);
            const preview = canvas.toDataURL("image/png");
            if (mapPreviewSignature(t) === sig) { t._mapPreview = preview; t._mapPreviewSig = sig; }
            return preview;
        })();
        t._mapPreviewPromise = task;
        t._mapPreviewPromiseSig = sig;
        try { return await task; }
        finally { if (t._mapPreviewPromise === task) { t._mapPreviewPromise = null; t._mapPreviewPromiseSig = null; } }
    }
    async function sharedPreviewData(shared) {
        if (typeof shared.r === "string" && /^data:image\/png;base64,/i.test(shared.r)) return shared.r;
        const img = await loadImage(shared.d, "shared template preview");
        const safe = safeWorkingSize(Number(shared.w) || img.naturalWidth, Number(shared.h) || img.naturalHeight);
        return createSharePreview({ dataUrl: shared.d, naturalW: img.naturalWidth, naturalH: img.naturalHeight, w: safe.w, h: safe.h, disabled: Array.isArray(shared.x) ? shared.x : [], _imgEl: img });
    }
    let overlayPreviewQueue = [], overlayPreviewBusy = false;
    const deferOverlayPreview = (fn) => {
        if (typeof requestIdleCallback === "function") requestIdleCallback(fn, { timeout: 300 });
        else setTimeout(fn, 40);
    };

    function queueOverlayPreview(t, image) {
        if (!image) return;
        const sig = mapPreviewSignature(t);
        if (t._mapPreview && t._mapPreviewSig === sig) { image.src = t._mapPreview; return; }
        if (!t._previewTargets) t._previewTargets = new Set();
        t._previewTargets.add(image);
        if (t._previewQueued) return;
        t._previewQueued = true;
        overlayPreviewQueue.push(t);
        if (overlayPreviewBusy) return;
        overlayPreviewBusy = true;
        const next = async () => {
            const template = overlayPreviewQueue.shift();
            if (!template) { overlayPreviewBusy = false; return; }
            try {
                const preview = await createSharePreview(template);
                for (const target of template._previewTargets || []) if (target.isConnected) target.src = preview;
            } catch (e) { WARN("overlay preview failed", e); }
            finally {
                template._previewQueued = false;
                template._previewTargets?.clear();
                if (overlayPreviewQueue.length) deferOverlayPreview(next);
                else overlayPreviewBusy = false;
            }
        };
        deferOverlayPreview(next);
    }
    function downscaleData(img, sw, sh, dw, dh, algorithm = "high") {
        let cw = sw, ch = sh;
        let canvas = document.createElement("canvas");
        canvas.width = cw; canvas.height = ch;
        let ctx = canvas.getContext("2d", { willReadFrequently: true });
        applyScaleAlgorithm(ctx, algorithm);
        ctx.drawImage(img, 0, 0, cw, ch);
        while (cw > dw || ch > dh) {
            const nw = Math.max(dw, Math.ceil(cw / 2));
            const nh = Math.max(dh, Math.ceil(ch / 2));
            const next = document.createElement("canvas");
            next.width = nw; next.height = nh;
            const nctx = next.getContext("2d", { willReadFrequently: true });
            applyScaleAlgorithm(nctx, algorithm);
            nctx.drawImage(canvas, 0, 0, cw, ch, 0, 0, nw, nh);
            canvas = next; ctx = nctx; cw = nw; ch = nh;
        }
        return ctx.getImageData(0, 0, dw, dh).data;
    }

    /** Where this render pass inserts new layers; "restack" tells the caller
     *  to reorder instead (map without getLayersOrder). */
    function layerPlacement(t) {
        let placement = null;
        return () => {
            if (!placement) {
                const before = layerBeforeIdFor(t);
                placement = before === null ? { id: templateBeforeId(), added: "restack" } : { id: before, added: true };
            }
            return placement;
        };
    }

    /* Returns a truthy value when a layer was added ("restack": the caller reorders). */
    async function renderFilledTiles(t, op, useErr, version) {
        let added = false;
        const grid = useErr ? t._analysis.errorCanvas : await buildGridCanvas(t);
        if (version !== (t._renderVersion || 0)) return;

        const sig = useErr ? `err|${t.w}x${t.h}|${t._analysis.when}` : t._gridSig;

        const sp = screenPerGlobalPx();
        const scaleDown = sp < 1;
        t._scaleKey = Math.min(1, sp);
        const place = layerPlacement(t);

        const txa = Math.floor(t.gx / TILE_SIZE), txb = Math.floor((t.gx + t.w - 1) / TILE_SIZE);
        const tya = Math.floor(t.gy / TILE_SIZE), tyb = Math.floor((t.gy + t.h - 1) / TILE_SIZE);
        const needed = new Set();

        for (let ty = tya; ty <= tyb; ty++) {
            for (let tx = txa; tx <= txb; tx++) {
                if (ty < 0 || ty >= TILE_COUNT) continue;
                const tileLeft = tx * TILE_SIZE, tileTop = ty * TILE_SIZE;

                const ix0 = Math.max(t.gx, tileLeft), iy0 = Math.max(t.gy, tileTop);
                const ix1 = Math.min(t.gx + t.w, tileLeft + TILE_SIZE), iy1 = Math.min(t.gy + t.h, tileTop + TILE_SIZE);
                const ow = ix1 - ix0, oh = iy1 - iy0;
                if (ow <= 0 || oh <= 0) continue;
                const key = `${tx}-${ty}`;
                needed.add(key);

                let cw = scaleDown ? Math.max(1, Math.floor(ow * sp)) : ow;
                let ch = scaleDown ? Math.max(1, Math.floor(oh * sp)) : oh;

                if (isPOT(cw) && isPOT(ch)) cw *= 3;
                const offX = ix0 - t.gx, offY = iy0 - t.gy;

                let e = t._tiles.get(key);
                const fresh = !e;
                if (!e) {
                    const canvas = document.createElement("canvas");
                    const ctx = canvas.getContext("2d", { willReadFrequently: true });
                    e = { canvas, ctx, sourceId: `rtpl-src-${t.id}-${key}`, layerId: `rtpl-lyr-${t.id}-${key}` };
                    t._tiles.set(key, e);
                }

                const dimsChanged = e.cw !== cw || e.ch !== ch;
                const rebuilt = fresh || e.sig !== sig || dimsChanged
                    || e.offX !== offX || e.offY !== offY || e.ow !== ow || e.oh !== oh;
                if (rebuilt) {
                    if (dimsChanged) { e.canvas.width = cw; e.canvas.height = ch; }
                    e.ctx.imageSmoothingEnabled = false;
                    e.ctx.clearRect(0, 0, cw, ch);
                    e.ctx.drawImage(grid, offX, offY, ow, oh, 0, 0, cw, ch);
                    e.sig = sig; e.cw = cw; e.ch = ch; e.offX = offX; e.offY = offY; e.ow = ow; e.oh = oh;
                }

                const coords = rasterCoordinates(ix0, ix1, iy0, iy1);

                // A resized canvas is re-read by the source on the next
                // refresh (audit P34): no remove/add per zoom step.
                if (fresh || !map.getSource(e.sourceId)) {
                    // The style can have started rebuilding during the awaits
                    // above; MapLibre then throws "Style is not done loading".
                    // Stop here — the style.load handler re-adds everything.
                    if (!styleAcceptsLayers(map)) return added;
                    if (map.getLayer(e.layerId)) map.removeLayer(e.layerId);
                    if (map.getSource(e.sourceId)) map.removeSource(e.sourceId);
                    map.addSource(e.sourceId, { type: "canvas", canvas: e.canvas, coordinates: coords, animate: false });
                    map.addLayer({
                        id: e.layerId, type: "raster", source: e.sourceId,
                        paint: { "raster-opacity": op, "raster-resampling": "nearest", "raster-fade-duration": 0 }
                    }, place().id);
                    added = place().added;
                } else {
                    try { map.getSource(e.sourceId).setCoordinates(coords); } catch (err) {  }
                    if (rebuilt) refreshCanvasSource(e.sourceId);
                    map.setPaintProperty(e.layerId, "raster-opacity", op);
                }
            }
        }

        for (const [key, e] of [...t._tiles]) {
            if (needed.has(key)) continue;
            if (map.getLayer(e.layerId)) map.removeLayer(e.layerId);
            if (map.getSource(e.sourceId)) map.removeSource(e.sourceId);
            t._tiles.delete(key);
        }
        return added;
    }

    async function buildDotGrid(t) {
        const sig = gridSignature(t);
        if (t._dotGrid && t._dotGridSig === sig) return t._dotGrid;
        const grid = await buildGridCanvas(t);
        const gw = t.w, gh = t.h;
        const gctx = grid.getContext("2d", { willReadFrequently: true });
        t._dotGrid = { data: gctx.getImageData(0, 0, gw, gh).data, gw, gh };
        t._dotGridSig = sig;
        return t._dotGrid;
    }

    /* Returns a truthy value when a layer was added ("restack": the caller reorders). */
    async function renderDotLayer(t, op, version) {
        if (!t._dotTiles) t._dotTiles = new Map();
        let added = false;
        const place = layerPlacement(t);
        // One 3× pixel buffer per size for the whole pass (audit P-57).
        let scratch = null;
        const S = DOT_SCALE;
        const grid = await buildDotGrid(t);
        if (version !== (t._renderVersion || 0)) return;
        const sig = `${t._dotGridSig}|S${S}`;
        const c = Math.floor(S / 2);

        const txa = Math.floor(t.gx / TILE_SIZE), txb = Math.floor((t.gx + t.w - 1) / TILE_SIZE);
        const tya = Math.floor(t.gy / TILE_SIZE), tyb = Math.floor((t.gy + t.h - 1) / TILE_SIZE);
        const needed = new Set();

        for (let ty = tya; ty <= tyb; ty++) {
            for (let tx = txa; tx <= txb; tx++) {
                if (ty < 0 || ty >= TILE_COUNT) continue;
                const tileLeft = tx * TILE_SIZE, tileTop = ty * TILE_SIZE;

                const ix0 = Math.max(t.gx, tileLeft), iy0 = Math.max(t.gy, tileTop);
                const ix1 = Math.min(t.gx + t.w, tileLeft + TILE_SIZE), iy1 = Math.min(t.gy + t.h, tileTop + TILE_SIZE);
                const ow = ix1 - ix0, oh = iy1 - iy0;
                if (ow <= 0 || oh <= 0) continue;
                // Only tiles near the viewport get a 3× canvas, whatever the
                // template size (audit P15: every tile of every template
                // under 4 M px used to be built).
                if (!visibleLargeDotTile(tx, ty)) continue;
                const key = `${tx}-${ty}`;
                needed.add(key);

                let e = t._dotTiles.get(key);
                const fresh = !e;
                if (!e) {
                    e = { sourceId: `rtpl-dot-src-${t.id}-${key}`, layerId: `rtpl-dot-lyr-${t.id}-${key}` };
                    t._dotTiles.set(key, e);
                }

                const rebuilt = fresh || e.sig !== sig || e.ix0 !== ix0 || e.iy0 !== iy0 || e.ow !== ow || e.oh !== oh;
                if (rebuilt) {
                    const cv = e.canvas || (e.canvas = document.createElement("canvas"));
                    cv.width = ow * S; cv.height = oh * S;
                    const ctx = cv.getContext("2d");
                    if (scratch && scratch.width === cv.width && scratch.height === cv.height) scratch.data.fill(0);
                    else scratch = ctx.createImageData(cv.width, cv.height);
                    const out = scratch;
                    const od = out.data, W = cv.width, gd = grid.data, gw = grid.gw;
                    const offX = ix0 - t.gx, offY = iy0 - t.gy;
                    for (let y = 0; y < oh; y++) {
                        const gy = offY + y;
                        for (let x = 0; x < ow; x++) {
                            const gi = (gy * gw + (offX + x)) * 4;
                            if (gd[gi + 3] <= 128) continue;
                            const oi = ((y * S + c) * W + (x * S + c)) * 4;
                            od[oi] = gd[gi]; od[oi + 1] = gd[gi + 1]; od[oi + 2] = gd[gi + 2]; od[oi + 3] = 255;
                        }
                    }
                    ctx.putImageData(out, 0, 0);
                    e.sig = sig; e.ix0 = ix0; e.iy0 = iy0; e.offX = offX; e.offY = offY; e.ow = ow; e.oh = oh;
                }

                const coords = rasterCoordinates(ix0, ix1, iy0, iy1);

                if (fresh || !map.getSource(e.sourceId)) {
                    if (!styleAcceptsLayers(map)) return added; // style rebuilding: style.load re-adds
                    // Same as filled mode: a leftover source or layer is replaced (audit B-80).
                    if (map.getLayer(e.layerId)) map.removeLayer(e.layerId);
                    if (map.getSource(e.sourceId)) map.removeSource(e.sourceId);
                    map.addSource(e.sourceId, { type: "canvas", canvas: e.canvas, coordinates: coords, animate: false });
                    map.addLayer({
                        id: e.layerId, type: "raster", source: e.sourceId,
                        paint: { "raster-opacity": op, "raster-resampling": "nearest", "raster-fade-duration": 0 }
                    }, place().id);
                    added = place().added;
                } else {
                    try { map.getSource(e.sourceId).setCoordinates(coords); } catch (err) {  }
                    if (rebuilt) refreshCanvasSource(e.sourceId);
                    map.setPaintProperty(e.layerId, "raster-opacity", op);
                }
            }
        }

        for (const [key, e] of [...t._dotTiles]) {
            if (needed.has(key)) continue;
            if (map.getLayer(e.layerId)) map.removeLayer(e.layerId);
            if (map.getSource(e.sourceId)) map.removeSource(e.sourceId);
            t._dotTiles.delete(key);
        }
        return added;
    }

    function removeLayer(id) {
        if (!map) return;
        const t = getTpl(id);
        if (t) {
            t._deleted = true;
            t._renderVersion = (t._renderVersion || 0) + 1;
            t._renderAgain = false;
            removeFilledTiles(t);
            removeDotLayer(t);
        }
        const layerPrefixes = [`rtpl-lyr-${id}-`, `rtpl-dot-lyr-${id}-`];
        for (const layer of map.getStyle?.()?.layers || []) {
            if (layerPrefixes.some((prefix) => layer.id.startsWith(prefix)) && map.getLayer(layer.id)) map.removeLayer(layer.id);
        }
        const sourcePrefixes = [`rtpl-src-${id}-`, `rtpl-dot-src-${id}-`];
        for (const sourceId of Object.keys(map.getStyle?.()?.sources || {})) {
            if (sourcePrefixes.some((prefix) => sourceId.startsWith(prefix)) && map.getSource(sourceId)) map.removeSource(sourceId);
        }
        map.triggerRepaint();
    }

    const isImageFile = (f) => !!f && (/^image\//.test(f.type || "") || /\.(png|jpe?g|gif|webp|bmp|avif|ase|aseprite)$/i.test(f.name || ""));
    const isAsepriteFile = (f) => !!f && /\.(ase|aseprite)$/i.test(f.name || "");
    function importError(f, e) { return `Couldn't import “${f?.name || "image"}”: ${e?.message || "unknown browser error"}`; }

    async function canvasToPreparedImage(canvas) {
        // toBlob returns null under memory pressure / encoder limits (seen in
        // Firefox with big drops). Fall back to the synchronous encoder, then
        // halve the canvas and retry rather than failing the whole import —
        // failing here forced a second full-size decode, which is exactly the
        // memory spike that can take the map's WebGL context down with it.
        let blob = null;
        try {
            blob = await new Promise((resolve) => canvas.toBlob((value) => resolve(value || null), "image/png"));
        } catch (e) { blob = null; }
        if (blob) {
            const objectUrl = URL.createObjectURL(blob);
            try {
                const img = await loadImage(objectUrl, "processed image");
                const dataUrl = await fileToDataUrl(blob);
                return { dataUrl, img };
            } finally {
                URL.revokeObjectURL(objectUrl);
            }
        }
        try {
            const dataUrl = canvas.toDataURL("image/png");
            if (dataUrl && dataUrl.startsWith("data:image/")) {
                const img = await loadImage(dataUrl, "processed image");
                return { dataUrl, img };
            }
        } catch (e) {  }
        if (canvas.width >= 2 && canvas.height >= 2) {
            LOG(`encode failed at ${canvas.width}×${canvas.height}; retrying at half size`);
            const half = document.createElement("canvas");
            half.width = Math.max(1, canvas.width >> 1);
            half.height = Math.max(1, canvas.height >> 1);
            const ctx = half.getContext("2d");
            applyScaleAlgorithm(ctx, "high");
            ctx.drawImage(canvas, 0, 0, half.width, half.height);
            canvas.width = canvas.height = 1;
            return canvasToPreparedImage(half);
        }
        throw new Error("The browser could not encode the resized image.");
    }

    async function decodedFrameToImage(frame, w, h) {
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext("2d");
        applyScaleAlgorithm(ctx, "high");
        ctx.drawImage(frame, 0, 0, w, h);
        frame.close?.();
        return canvasToPreparedImage(canvas);
    }

    async function readImageDimensions(file) {
        const bytes = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
        const be32 = (offset) => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
        if (bytes.length >= 29 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return { w: be32(16), h: be32(20), png: { bitDepth: bytes[24], colorType: bytes[25], interlace: bytes[28] } };
        if (bytes.length >= 10 && bytes[0] === 0xff && bytes[1] === 0xd8) {
            for (let i = 2; i + 9 < bytes.length;) {
                if (bytes[i] !== 0xff) { i++; continue; }
                const marker = bytes[i + 1], len = (bytes[i + 2] << 8) + bytes[i + 3];
                if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) return { w: (bytes[i + 7] << 8) + bytes[i + 8], h: (bytes[i + 5] << 8) + bytes[i + 6] };
                if (!len) break;
                i += 2 + len;
            }
        }
        return null;
    }

    async function decodeResizedBitmap(file, dimensions) {
        if (typeof createImageBitmap !== "function" || !dimensions) return null;
        const safe = safeWorkingSize(dimensions.w, dimensions.h);
        if (!safe.scaled) return null;
        showToast(`Preparing ${dimensions.w}×${dimensions.h} image at ${safe.w}×${safe.h}…`, "progress", 0);
        const bitmap = await createImageBitmap(file, { resizeWidth: safe.w, resizeHeight: safe.h, resizeQuality: "high" });
        const result = await decodedFrameToImage(bitmap, safe.w, safe.h);
        return { ...result, sourceW: dimensions.w, sourceH: dimensions.h, scaled: true };
    }

    function pngIdatTransform() {
        let phase = "signature", header = [], length = 0, type = "", remaining = 0, crc = 0;
        const readHeader = () => {
            length = ((header[0] << 24) | (header[1] << 16) | (header[2] << 8) | header[3]) >>> 0;
            type = String.fromCharCode(header[4], header[5], header[6], header[7]);
            remaining = length;
            header = [];
            phase = "data";
        };
        return new TransformStream({
            transform(chunk, controller) {
                let at = 0;
                while (at < chunk.length) {
                    if (phase === "signature") {
                        const end = Math.min(chunk.length, at + 8 - header.length);
                        header.push(...chunk.subarray(at, end));
                        at = end;
                        if (header.length === 8) {
                            if (header.join(",") !== "137,80,78,71,13,10,26,10") throw new Error("The file is not a PNG.");
                            header = [];
                            phase = "header";
                        }
                        continue;
                    }
                    if (phase === "header") {
                        const end = Math.min(chunk.length, at + 8 - header.length);
                        header.push(...chunk.subarray(at, end));
                        at = end;
                        if (header.length === 8) readHeader();
                        continue;
                    }
                    if (phase === "data") {
                        const count = Math.min(remaining, chunk.length - at);
                        if (type === "IDAT" && count) controller.enqueue(chunk.slice(at, at + count));
                        at += count;
                        remaining -= count;
                        if (!remaining) { crc = 4; phase = "crc"; }
                        continue;
                    }
                    const count = Math.min(crc, chunk.length - at);
                    at += count;
                    crc -= count;
                    if (!crc) phase = "header";
                }
            }
        });
    }

    const pngPaeth = (a, b, c) => {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };

    async function decodePngStreamed(file, dimensions) {
        const info = dimensions?.png;
        if (!info || info.bitDepth !== 8 || info.interlace !== 0 || ![2, 6].includes(info.colorType)) throw new Error("This large PNG uses a format the streaming importer does not support.");
        if (typeof DecompressionStream !== "function" || !file.stream) throw new Error("This browser cannot stream-decode PNG files.");
        const safe = safeWorkingSize(dimensions.w, dimensions.h);
        const channels = info.colorType === 6 ? 4 : 3, rowBytes = dimensions.w * channels;
        const sourceX = new Int32Array(safe.w), sourceY = new Int32Array(safe.h);
        for (let x = 0; x < safe.w; x++) sourceX[x] = Math.min(dimensions.w - 1, Math.floor((x + .5) * dimensions.w / safe.w));
        for (let y = 0; y < safe.h; y++) sourceY[y] = Math.min(dimensions.h - 1, Math.floor((y + .5) * dimensions.h / safe.h));
        const canvas = document.createElement("canvas");
        canvas.width = safe.w; canvas.height = safe.h;
        const ctx = canvas.getContext("2d");
        const output = ctx.createImageData(safe.w, safe.h), data = output.data;
        const scanline = new Uint8Array(rowBytes + 1);
        let previous = new Uint8Array(rowBytes), current = new Uint8Array(rowBytes), filled = 0, sourceRow = 0, targetRow = 0;
        const useScanline = () => {
            const filter = scanline[0];
            if (filter > 4) throw new Error("The PNG uses an invalid scanline filter.");
            for (let i = 0; i < rowBytes; i++) {
                const value = scanline[i + 1], left = i >= channels ? current[i - channels] : 0, up = previous[i], upperLeft = i >= channels ? previous[i - channels] : 0;
                current[i] = (value + (filter === 1 ? left : filter === 2 ? up : filter === 3 ? ((left + up) >> 1) : filter === 4 ? pngPaeth(left, up, upperLeft) : 0)) & 255;
            }
            if (targetRow < safe.h && sourceY[targetRow] === sourceRow) {
                const rowOffset = targetRow * safe.w * 4;
                for (let x = 0; x < safe.w; x++) {
                    const sourceOffset = sourceX[x] * channels, out = rowOffset + x * 4;
                    data[out] = current[sourceOffset];
                    data[out + 1] = current[sourceOffset + 1];
                    data[out + 2] = current[sourceOffset + 2];
                    data[out + 3] = channels === 4 ? current[sourceOffset + 3] : 255;
                }
                targetRow++;
            }
            [previous, current] = [current, previous];
            sourceRow++;
            if (!(sourceRow & 127)) showToast("Preparing " + dimensions.w + "×" + dimensions.h + " image: " + Math.min(99, Math.round(sourceRow / dimensions.h * 100)) + "%…", "progress", 0);
        };
        const reader = file.stream().pipeThrough(pngIdatTransform()).pipeThrough(new DecompressionStream("deflate")).getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                let at = 0;
                while (at < value.length) {
                    const count = Math.min(scanline.length - filled, value.length - at);
                    scanline.set(value.subarray(at, at + count), filled);
                    filled += count;
                    at += count;
                    if (filled === scanline.length) {
                        useScanline();
                        filled = 0;
                    }
                }
            }
        } finally {
            reader.releaseLock();
        }
        if (filled || sourceRow !== dimensions.h || targetRow !== safe.h) throw new Error("The PNG data ended before the image was complete.");
        ctx.putImageData(output, 0, 0);
        const result = await canvasToPreparedImage(canvas);
        return { ...result, sourceW: dimensions.w, sourceH: dimensions.h, scaled: true };
    }

    // ---- Aseprite (.ase / .aseprite) ---------------------------------------
    // Follows docs/ase-file-specs.md from the Aseprite repository. Only the
    // first frame is read (it carries the layer list, the palette, the
    // tilesets and the cels we draw). Layers are composited the way Aseprite
    // renders them: visible layers only, cel × layer opacity, blend modes
    // (canvas compositing uses the same PDF blend formulas), groups
    // composited separately when the header says so, cel z-index order.
    // Blend mode index (layer chunk) → canvas globalCompositeOperation.
    // Addition ≈ "lighter"; Subtract and Divide have no canvas equivalent.
    const ASE_BLEND = ["source-over", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity", "lighter", "source-over", "source-over"];
    // Files are shared between players, so every size in them is checked
    // before anything is allocated (audit OV-1 … OV-5).
    const ASE_MAX_FILE_BYTES = 64 * 1024 * 1024;
    const ASE_MAX_LAYERS = 4096;
    const ASE_MAX_LAYER_TEMPLATES = 32;
    const ASE_MAX_TILES = 1_048_576;
    const MAX_INFLATE_BYTES = 256 * 1024 * 1024;

    const byteStream = (bytes) => new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });

    /** Inflate zlib data into at most `expected` bytes (audit OV-2): reading
     *  stops once the output is full, so a small file cannot expand into GBs. */
    async function inflateZlib(bytes, expected) {
        if (typeof DecompressionStream !== "function") throw new Error("this browser cannot decompress Aseprite files");
        if (!(expected > 0) || expected > MAX_INFLATE_BYTES) throw new Error("the compressed image data is too large");
        const out = new Uint8Array(expected);
        let filled = 0;
        const reader = byteStream(bytes).pipeThrough(new DecompressionStream("deflate")).getReader();
        try {
            while (filled < expected) {
                const { done, value } = await reader.read();
                if (done) break;
                const count = Math.min(value.length, expected - filled);
                out.set(value.subarray(0, count), filled);
                filled += count;
            }
        } finally {
            reader.cancel().catch(() => {});
        }
        return filled === expected ? out : out.subarray(0, filled);
    }

    /**
     * Parse an Aseprite file. Returns { width, height, frames, depth, palette,
     * layers, flatten, renderLayer, celPixels }: layers = the shown
     * image/tilemap layers that have a cel in the first frame (back to front),
     * flatten() = composited canvas, renderLayer(l) = that layer alone (full
     * opacity, normal blend) on a sprite-sized canvas, celPixels(cel) = the
     * cel's RGBA bytes. Sprites above the working limit (MAX_WORK_DIM,
     * MAX_WORK_PIXELS) throw an error with code "too-large" (audit OV-4).
     */
    async function decodeAseprite(buffer) {
        const dv = new DataView(buffer), bytes = new Uint8Array(buffer);
        const u8 = (p) => dv.getUint8(p), u16 = (p) => dv.getUint16(p, true), i16 = (p) => dv.getInt16(p, true), u32 = (p) => dv.getUint32(p, true);
        if (buffer.byteLength < 128 || u16(4) !== 0xA5E0) throw new Error("not an Aseprite file (bad magic number)");
        const frames = u16(6), width = u16(8), height = u16(10), depth = u16(12), flags = u32(14), transparentIndex = u8(28);
        if (depth !== 32 && depth !== 16 && depth !== 8) throw new Error(`unsupported color depth (${depth} bpp)`);
        if (!width || !height || !frames) throw new Error("the sprite is empty");
        if (safeWorkingSize(width, height).scaled) {
            const error = new Error(`the sprite is ${width}×${height}; the limit is ${MAX_WORK_DIM} px per side and ${MAX_WORK_PIXELS / 1e6} M pixels`);
            error.code = "too-large";
            throw error;
        }
        const layerOpacityValid = !!(flags & 1), groupBlendValid = !!(flags & 2);
        // Indexed pixels are one byte: 256 entries are all a sprite can use
        // (audit OV-1: declared sizes and packet offsets used to grow this).
        const palette = new Uint8Array(256 * 4).fill(255);
        const setColor = (i, r, g, b, a) => { if (i < 256) { palette[i * 4] = r; palette[i * 4 + 1] = g; palette[i * 4 + 2] = b; palette[i * 4 + 3] = a; } };
        let hasNewPalette = false;
        const layers = [], cels = [], tilesets = new Map();
        const maxCelPixels = Math.min(64_000_000, Math.max(4 * width * height, 4_194_304));
        const readString = (p, max) => { const len = u16(p); return [cleanText(new TextDecoder().decode(bytes.subarray(p + 2, p + 2 + len)), "", max), p + 2 + len]; };

        let off = 128;
        if (off + 16 > buffer.byteLength) throw new Error("truncated file");
        const frameBytes = u32(off);
        if (u16(off + 4) !== 0xF1FA) throw new Error("corrupt frame header");
        const chunkCount = u32(off + 12) || u16(off + 6);
        const frameEnd = Math.min(buffer.byteLength, off + frameBytes);
        off += 16;
        for (let c = 0; c < chunkCount && off + 6 <= frameEnd; c++) {
            const size = u32(off), type = u16(off + 4);
            if (size < 6 || off + size > frameEnd) throw new Error("corrupt chunk");
            const p = off + 6, end = off + size;
            if ((type === 0x0004 || type === 0x0011) && !hasNewPalette) {
                const scale = type === 0x0011 ? 4 : 1; // 0x0011 stores 0–63
                let q = p + 2, index = 0;
                for (let packets = u16(p); packets > 0 && q + 2 <= end; packets--) {
                    index += u8(q); const count = u8(q + 1) || 256; q += 2;
                    for (let i = 0; i < count && q + 3 <= end; i++, index++, q += 3) setColor(index, u8(q) * scale, u8(q + 1) * scale, u8(q + 2) * scale, 255);
                }
            } else if (type === 0x2019) {
                hasNewPalette = true;
                const from = u32(p + 4), to = u32(p + 8);
                let q = p + 20;
                for (let i = from; i <= to && q + 6 <= end; i++) {
                    const entryFlags = u16(q);
                    setColor(i, u8(q + 2), u8(q + 3), u8(q + 4), u8(q + 5));
                    q += 6;
                    if (entryFlags & 1) q += 2 + u16(q); // colour name: not needed
                }
            } else if (type === 0x2004) {
                if (layers.length >= ASE_MAX_LAYERS) throw new Error(`the file has more than ${ASE_MAX_LAYERS} layers`);
                const lflags = u16(p), ltype = u16(p + 2), childLevel = u16(p + 4), blend = u16(p + 10), opacity = u8(p + 12);
                const [name, q] = readString(p + 16, SHARED_NAME_MAX);
                layers.push({ index: layers.length, name: name || `Layer ${layers.length + 1}`, type: ltype, childLevel, blend, opacity, tilesetIndex: ltype === 2 ? u32(q) : -1, visible: !!(lflags & 1), background: !!(lflags & 8), reference: !!(lflags & 64), children: [], cels: [] });
            } else if (type === 0x2005) {
                const cel = { layerIndex: u16(p), x: i16(p + 2), y: i16(p + 4), opacity: u8(p + 6), type: u16(p + 7), zIndex: i16(p + 9) };
                const q = p + 16;
                if (cel.type === 0 || cel.type === 2) { cel.w = u16(q); cel.h = u16(q + 2); cel.data = bytes.subarray(q + 4, end); }
                else if (cel.type === 3) {
                    cel.w = u16(q); cel.h = u16(q + 2); cel.bitsPerTile = u16(q + 4) || 32; cel.idMask = u32(q + 6); cel.xMask = u32(q + 10); cel.yMask = u32(q + 14); cel.dMask = u32(q + 18); cel.data = bytes.subarray(q + 32, end);
                    if (![8, 16, 32].includes(cel.bitsPerTile)) throw new Error(`unsupported tilemap format (${cel.bitsPerTile} bits per tile)`);
                }
                // Linked cels (type 1) can't point anywhere from the first frame.
                if (cel.type !== 1 && cel.w && cel.h) {
                    if (cel.type !== 3 && cel.w * cel.h > maxCelPixels) throw new Error(`a ${cel.w}×${cel.h} cel is too large for a ${width}×${height} sprite`);
                    cels.push(cel);
                }
            } else if (type === 0x2023) {
                const ts = { id: u32(p), flags: u32(p + 4), count: u32(p + 8), tw: u16(p + 12), th: u16(p + 14), data: null };
                let q = p + 32;
                q += 2 + u16(q); // tileset name: not needed
                if (ts.flags & 1) q += 8; // external file reference: nothing we can load
                if (ts.flags & 2) { const len = u32(q); ts.data = bytes.subarray(q + 4, Math.min(end, q + 4 + len)); }
                tilesets.set(ts.id, ts);
            }
            off = end;
        }
        if (!layers.length) throw new Error("the file has no layers");

        // Layer tree from the child levels (NOTE.1); cels by layer index (NOTE.2).
        const roots = [], stack = [];
        for (const layer of layers) {
            stack.length = Math.min(stack.length, layer.childLevel);
            const parent = stack[layer.childLevel - 1];
            (parent ? parent.children : roots).push(layer);
            stack[layer.childLevel] = layer;
        }
        for (const cel of cels) layers[cel.layerIndex]?.cels.push(cel);
        const markShown = (list, shown) => { for (const l of list) { l.shown = shown && l.visible && !l.reference; markShown(l.children, l.shown); } };
        markShown(roots, true);

        const bytesPerPixel = depth / 8;
        // The length check comes before the allocation (audit OV-3).
        const toRGBA = (raw, w, h, isBackground) => {
            if (raw.length < w * h * bytesPerPixel) throw new Error("truncated image data");
            const out = new Uint8ClampedArray(w * h * 4);
            if (depth === 32) out.set(raw.subarray(0, out.length));
            else if (depth === 16) for (let i = 0, j = 0; j < out.length; i += 2, j += 4) { out[j] = out[j + 1] = out[j + 2] = raw[i]; out[j + 3] = raw[i + 1]; }
            else for (let i = 0, j = 0; j < out.length; i++, j += 4) {
                const idx = raw[i];
                if (idx === transparentIndex && !isBackground) continue;
                out[j] = palette[idx * 4]; out[j + 1] = palette[idx * 4 + 1]; out[j + 2] = palette[idx * 4 + 2]; out[j + 3] = palette[idx * 4 + 3];
            }
            return out;
        };
        const newCanvas = (w, h) => { const cv = document.createElement("canvas"); cv.width = w; cv.height = h; return cv; };
        const release = (cv) => { cv.width = 0; cv.height = 0; };
        const rgbaCanvas = (rgba, w, h) => {
            const cv = newCanvas(w, h);
            cv.getContext("2d").putImageData(new ImageData(rgba, w, h), 0, 0);
            return cv;
        };
        const celPixels = async (cel, isBackground = false) => {
            const need = cel.w * cel.h * bytesPerPixel;
            return toRGBA(cel.type === 2 ? await inflateZlib(cel.data, need) : cel.data, cel.w, cel.h, isBackground);
        };
        const tilesetCanvas = new Map();
        const tilesetImage = async (ts) => {
            if (!tilesetCanvas.has(ts.id)) {
                const usable = ts.data && ts.count > 0 && ts.tw > 0 && ts.th > 0;
                if (usable && ts.tw * ts.th * ts.count > MAX_WORK_PIXELS) throw new Error("a tileset is too large");
                tilesetCanvas.set(ts.id, usable ? rgbaCanvas(toRGBA(await inflateZlib(ts.data, ts.tw * ts.th * ts.count * bytesPerPixel), ts.tw, ts.th * ts.count, false), ts.tw, ts.th * ts.count) : null);
            }
            return tilesetCanvas.get(ts.id);
        };
        const tilemapBitmap = async (cel, layer) => {
            const ts = tilesets.get(layer.tilesetIndex);
            const tw = ts?.tw || 1, th = ts?.th || 1;
            if (cel.w * tw * cel.h * th > maxCelPixels) throw new Error("a tilemap is too large for the sprite");
            const sheet = ts ? await tilesetImage(ts) : null;
            const cv = newCanvas(Math.max(1, cel.w * tw), Math.max(1, cel.h * th));
            if (!sheet) return cv;
            const ctx = cv.getContext("2d");
            const stride = cel.bitsPerTile / 8;
            const raw = await inflateZlib(cel.data, cel.w * cel.h * stride);
            const tdv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
            const empty = (ts.flags & 4) ? 0 : 0xffffffff;
            // Only the tiles that touch the sprite are drawn.
            const tx0 = clamp(Math.floor(-cel.x / tw), 0, cel.w), tx1 = clamp(Math.ceil((width - cel.x) / tw), 0, cel.w);
            const ty0 = clamp(Math.floor(-cel.y / th), 0, cel.h), ty1 = clamp(Math.ceil((height - cel.y) / th), 0, cel.h);
            if ((tx1 - tx0) * (ty1 - ty0) > ASE_MAX_TILES) throw new Error("the tilemap has too many tiles");
            for (let ty = ty0; ty < ty1; ty++) for (let tx = tx0; tx < tx1; tx++) {
                const at = (ty * cel.w + tx) * stride;
                if (at + stride > raw.length) return cv;
                const value = stride === 1 ? tdv.getUint8(at) : stride === 2 ? tdv.getUint16(at, true) : tdv.getUint32(at, true);
                if (value === empty) continue;
                const id = (value & cel.idMask) >>> 0;
                if (id >= ts.count) continue;
                ctx.save();
                ctx.translate(tx * ts.tw + ts.tw / 2, ty * ts.th + ts.th / 2);
                if (value & cel.dMask) ctx.transform(0, 1, 1, 0, 0, 0);
                ctx.scale(value & cel.xMask ? -1 : 1, value & cel.yMask ? -1 : 1);
                ctx.drawImage(sheet, 0, id * ts.th, ts.tw, ts.th, -ts.tw / 2, -ts.th / 2, ts.tw, ts.th);
                ctx.restore();
            }
            return cv;
        };
        const drawCel = async (ctx, layer, cel, alpha, blend) => {
            const bitmap = cel.type === 3 ? await tilemapBitmap(cel, layer) : rgbaCanvas(await celPixels(cel, layer.background), cel.w, cel.h);
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.globalCompositeOperation = blend;
            ctx.drawImage(bitmap, cel.x, cel.y);
            ctx.restore();
            release(bitmap);
        };
        const layerAlpha = (layer) => layerOpacityValid ? layer.opacity / 255 : 1;
        const blendOp = (mode) => ASE_BLEND[mode] || "source-over";
        // Siblings in file order are back to front; cel z-index re-orders them (NOTE.5).
        const renderList = async (list, ctx) => {
            const items = [];
            for (const layer of list) {
                if (!layer.shown) continue;
                if (layer.type === 1) items.push({ layer, order: layer.index, z: 0 });
                else for (const cel of layer.cels) items.push({ layer, cel, order: layer.index + cel.zIndex, z: cel.zIndex });
            }
            items.sort((a, b) => a.order - b.order || a.z - b.z);
            for (const it of items) {
                if (it.cel) { await drawCel(ctx, it.layer, it.cel, (it.cel.opacity / 255) * layerAlpha(it.layer), blendOp(it.layer.blend)); continue; }
                if (!groupBlendValid) { await renderList(it.layer.children, ctx); continue; }
                const cv = newCanvas(width, height);
                await renderList(it.layer.children, cv.getContext("2d"));
                ctx.save(); ctx.globalAlpha = layerAlpha(it.layer); ctx.globalCompositeOperation = blendOp(it.layer.blend); ctx.drawImage(cv, 0, 0); ctx.restore();
                release(cv);
            }
        };
        const flatten = async () => {
            const cv = newCanvas(width, height);
            await renderList(roots, cv.getContext("2d"));
            return cv;
        };
        const renderLayer = async (layer) => {
            const cv = newCanvas(width, height);
            const ctx = cv.getContext("2d");
            for (const cel of layer.cels) await drawCel(ctx, layer, cel, 1, "source-over");
            return cv;
        };
        return { width, height, frames, depth, palette, layers: layers.filter((l) => l.shown && l.type !== 1 && l.cels.length), flatten, renderLayer, celPixels };
    }

    const tooLargeMessage = (file) => `${file.name} is too large for this browser to decode safely.`;

    /** Read and parse an Aseprite file (no image is prepared yet). */
    async function decodeAsepriteFile(file) {
        if (file.size > ASE_MAX_FILE_BYTES) throw new Error(tooLargeMessage(file));
        showToast(`Decoding ${file.name}…`, "progress", 0);
        try { return await decodeAseprite(await file.arrayBuffer()); }
        catch (e) {
            if (e?.code === "too-large") throw new Error(tooLargeMessage(file));
            throw new Error(`Aseprite decode failed: ${e?.message || e}`);
        }
    }

    /** Encode one rendered Aseprite canvas, then free it. */
    async function prepareAsepriteCanvas(ase, canvas) {
        try {
            const result = await canvasToPreparedImage(canvas);
            return { ...result, sourceW: ase.width, sourceH: ase.height, scaled: false };
        } finally {
            canvas.width = 0; canvas.height = 0;
        }
    }

    /** prepareImageFile() for Aseprite files: the flattened first frame. */
    async function prepareAsepriteFile(file) {
        const ase = await decodeAsepriteFile(file);
        return prepareAsepriteCanvas(ase, await ase.flatten());
    }

    /** Modal choice: resolves with the picked option's value, or null on cancel / Escape / backdrop click. */
    function chooseDialog({ title, text, options, cancelLabel = "Cancel" }) {
        return new Promise((resolve) => {
            const root = document.createElement("div");
            root.className = "rtpl-share-dialog"; // shares the modal look and the light-theme rules
            root.classList.toggle("rtpl-light", uiTheme === "light");
            Object.assign(root.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px", background: "rgba(0,0,0,.62)" });
            const box = document.createElement("div");
            Object.assign(box.style, { width: "min(440px,100%)", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: "12px", padding: "20px", border: "1px solid #344150", borderRadius: "14px", background: "#10161c", color: "#eef3f8", font: "13px system-ui,sans-serif", boxShadow: "0 18px 48px #0009" });
            const heading = document.createElement("div"); heading.textContent = title;
            Object.assign(heading.style, { fontSize: "16px", fontWeight: "700", textAlign: "center" });
            const body = document.createElement("div"); body.textContent = text;
            Object.assign(body.style, { color: "#b7c3d0", lineHeight: "1.45", textAlign: "center" });
            const actions = document.createElement("div");
            Object.assign(actions.style, { display: "flex", flexDirection: "column", gap: "8px", marginTop: "2px" });
            const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); } };
            const finish = (value) => { document.removeEventListener("keydown", onKey, true); root.remove(); resolve(value); };
            options.forEach((opt, i) => {
                const b = document.createElement("button"); b.type = "button"; b.textContent = opt.label;
                Object.assign(b.style, { width: "100%", minHeight: "40px", borderRadius: "7px", cursor: "pointer", fontWeight: "650", color: "#fff", border: i === 0 ? "1px solid #4a82ed" : "1px solid #344150", background: i === 0 ? "#477df0" : "#1b232c" });
                b.addEventListener("click", () => finish(opt.value));
                actions.appendChild(b);
                if (i === 0) setTimeout(() => b.focus(), 0);
            });
            const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = cancelLabel;
            Object.assign(cancel.style, { alignSelf: "center", padding: "3px 8px", border: "none", background: "transparent", color: "#9eabb9", fontSize: "11px", cursor: "pointer" });
            cancel.addEventListener("click", () => finish(null));
            actions.appendChild(cancel);
            root.addEventListener("click", (e) => { if (e.target === root) finish(null); });
            document.addEventListener("keydown", onKey, true);
            box.append(heading, body, actions);
            root.appendChild(box);
            document.body.appendChild(root);
        });
    }

    async function prepareImageFile(file) {
        if (!isImageFile(file)) throw new Error("Please choose a supported image file.");
        if (isAsepriteFile(file)) return prepareAsepriteFile(file);
        showToast(`Reading ${file.name}…`, "progress", 0);
        const dimensions = await readImageDimensions(file);
        const large = !!dimensions && safeWorkingSize(dimensions.w, dimensions.h).scaled;

        try {
            const resized = await decodeResizedBitmap(file, dimensions);
            if (resized) return resized;
        } catch (e) {
            LOG("resized bitmap decode unavailable", e);
        }

        if (large && dimensions?.png) {
            try {
                showToast(`Preparing ${dimensions.w}×${dimensions.h} image without full-size decoding…`, "progress", 0);
                return await decodePngStreamed(file, dimensions);
            } catch (e) {
                LOG("streamed PNG decode unavailable", e);
                throw new Error(file.name + " could not be safely resized: " + (e?.message || "unknown PNG decoding error"));
            }
        }

        if (typeof ImageDecoder === "function" && file.type) {
            let decoder = null;
            try {
                // The target size belongs to the constructor (audit BUG-56):
                // decode() has no size options, so large files were decoded
                // at full size. The header gives the dimensions up front.
                const data = await file.arrayBuffer();
                const header = dimensions && Number.isFinite(dimensions.w) && Number.isFinite(dimensions.h) && dimensions.w > 0 && dimensions.h > 0 ? dimensions : null;
                const headerSafe = header ? safeWorkingSize(header.w, header.h) : null;
                decoder = new ImageDecoder({
                    data, type: file.type,
                    ...(headerSafe && headerSafe.scaled ? { desiredWidth: headerSafe.w, desiredHeight: headerSafe.h } : {})
                });
                await decoder.tracks.ready;
                const track = decoder.tracks.selectedTrack;
                const sourceW = header ? header.w : track.codedWidth, sourceH = header ? header.h : track.codedHeight;
                const safe = safeWorkingSize(sourceW, sourceH);
                showToast(safe.scaled ? `Preparing ${sourceW}×${sourceH} image at ${safe.w}×${safe.h}…` : `Decoding ${file.name}…`, "progress", 0);
                const { image } = await decoder.decode();
                const result = await decodedFrameToImage(image, safe.w, safe.h);
                return { ...result, sourceW, sourceH, scaled: safe.scaled };
            } catch (e) {
                LOG("native image decode unavailable; using browser fallback", e);
            } finally {
                decoder?.close?.();
            }
        }

        if (large) throw new Error(file.name + " is too large for this browser to decode safely.");

        const url = await fileToDataUrl(file, (loaded, total) => total && showToast(`Reading ${file.name}: ${Math.round(loaded / total * 100)}%…`, "progress", 0));
        showToast(`Decoding ${file.name}…`, "progress", 0);
        const original = await loadImage(url, file.name);
        return { dataUrl: url, img: original, sourceW: original.naturalWidth, sourceH: original.naturalHeight, scaled: false };
    }

    async function createTemplateFromFile(file, lngLat) {
        try {
            if (isAsepriteFile(file)) return await createTemplatesFromAseprite(file, lngLat);
            const prepared = await prepareImageFile(file);
            const t = await addTemplateFromDataUrl(prepared.dataUrl, file.name.replace(/\.[^.]+$/, ""), lngLat, prepared.img);
            if (t) showToast(prepared.scaled ? `Added “${file.name}” at ${prepared.img.naturalWidth}×${prepared.img.naturalHeight}.` : `Added “${file.name}”.`, "success");
            return t;
        } catch (e) { WARN("image import failed", e); const m = importError(file, e); showToast(m, "error", 7000); return null; }
    }

    /** Aseprite import: ask first, then prepare only the chosen variant (audit OV-7). */
    async function createTemplatesFromAseprite(file, lngLat) {
        const base = file.name.replace(/\.[^.]+$/, "");
        const ase = await decodeAsepriteFile(file);
        const layers = ase.layers;
        let choice = "single";
        if (layers.length > 1 && layers.length <= ASE_MAX_LAYER_TEMPLATES) {
            const frameNote = ase.frames > 1 ? ` Only the first of ${ase.frames} frames is used.` : "";
            choice = await chooseDialog({
                title: `“${file.name}” has ${layers.length} layers`,
                text: `Add each visible layer as its own template (they stay aligned, so you can show, lock and check them separately), or flatten them into one template?${frameNote}`,
                options: [{ value: "layers", label: `${layers.length} templates — one per layer` }, { value: "single", label: "One flattened template" }]
            });
            if (!choice) { showToast("Import cancelled.", "info"); return null; }
        }
        if (choice === "layers") {
            let first = null, position = null, added = 0;
            const partial = () => `Added ${added} of ${layers.length} layer templates from “${file.name}”.`;
            for (const layer of layers) {
                let t = null;
                try {
                    showToast(`Preparing layer “${layer.name}” (${added + 1} of ${layers.length})…`, "progress", 0);
                    const p = await prepareAsepriteCanvas(ase, await ase.renderLayer(layer));
                    // Every layer canvas is sprite-sized: pin the rest to the first one's spot.
                    t = await addTemplateFromDataUrl(p.dataUrl, `${base} – ${layer.name}`, lngLat, p.img, position);
                } catch (e) {
                    WARN("layer import failed", e);
                    showToast(`${added ? partial() + " " : ""}Layer “${layer.name}” failed: ${e?.message || "unknown browser error"}`, "error", 8000);
                    return first;
                }
                if (!t) {
                    if (added) showToast(partial(), "error", 7000);
                    return first;
                }
                added++;
                if (!first) { first = t; position = [t.gx, t.gy]; }
            }
            showToast(`Added ${added} layer templates from “${file.name}”.`, "success");
            return first;
        }
        const prepared = await prepareAsepriteCanvas(ase, await ase.flatten());
        const t = await addTemplateFromDataUrl(prepared.dataUrl, base, lngLat, prepared.img);
        const flattenedNote = layers.length > ASE_MAX_LAYER_TEMPLATES ? ` Its ${layers.length} layers were flattened (one template per layer works up to ${ASE_MAX_LAYER_TEMPLATES} layers).` : "";
        if (t) showToast(`Added “${file.name}”.${flattenedNote}`, "success", flattenedNote ? 7000 : 3500);
        return t;
    }

    /** Add a template. `look` (optional) sets the size, opacity, ratio lock,
     *  disabled colours and lock before the first render (audit P-57). */
    async function addTemplateFromDataUrl(dataUrl, name, lngLat, loadedImg = null, globalPosition = null, look = null) {
        if (!map) { setStatus("Map not ready yet — try again in a moment.", "error", 5000); return null; }
        const img = loadedImg || await loadImage(dataUrl, name || "image");
        const naturalW = img.naturalWidth, naturalH = img.naturalHeight;
        const safe = safeWorkingSize(look?.w || naturalW, look?.h || naturalH);

        let gx, gy;
        if (Array.isArray(globalPosition) && Number.isFinite(globalPosition[0]) && Number.isFinite(globalPosition[1])) {
            gx = Math.round(globalPosition[0]);
            gy = Math.round(globalPosition[1]);
        } else if (lngLat) {
            gx = Math.round(lngToGpx(lngLat[0]));
            gy = Math.round(latToGpy(lngLat[1]));
        } else {
            const c = map.getCenter();
            gx = Math.round(lngToGpx(c.lng)) - Math.round(safe.w / 2);
            gy = Math.round(latToGpy(c.lat)) - Math.round(safe.h / 2);
        }
        gx = wrapHorizontal(gx);
        gy = clamp(gy, 0, WORLD_PIXELS - safe.h);

        const id = nextId++;
        const t = {
            id,
            name: cleanText(name, `template ${id}`),
            dataUrl, naturalW, naturalH,
            gx, gy, w: safe.w, h: safe.h,
            opacity: look?.opacity ?? 0.7, visible: true, locked: !!look?.locked, archived: false,
            aspectLock: look?.aspectLock ?? true, disabled: look?.disabled ? [...look.disabled] : []
        };
        templates.unshift(t);
        selectedId = t.id;
        showToast(`Placing “${t.name}”…`, "progress", 0);
        await queueTemplateRender(t);
        queueColorUsage(t);
        storeSet();
        renderPanel();
        updateOverlay();
        LOG(`added "${t.name}" ${naturalW}x${naturalH} at tile ${Math.floor(gx / TILE_SIZE)},${Math.floor(gy / TILE_SIZE)}`);
        return t;
    }

    const fileToDataUrl = (file, onProgress) => new Promise((res, rej) => {
        const r = new FileReader(); r.onload = () => res(r.result);
        r.onerror = () => rej(new Error(r.error?.message || "The browser could not read this file."));
        r.onabort = () => rej(new Error("Reading the file was cancelled."));
        r.onprogress = (e) => onProgress?.(e.loaded, e.total);
        try { r.readAsDataURL(file); } catch (e) { rej(e); }
    });

    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const wrapHorizontal = (x) => ((x % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS;
    const unwrapHorizontalNear = (x, reference) => x + Math.round((reference - x) / WORLD_PIXELS) * WORLD_PIXELS;

    function resetTemplateCaches(t) {
        t._gridCanvas = null; t._gridSig = null;
        t._quant = null; t._targetCache = null;
        t._mapPreview = null; t._mapPreviewSig = null; t._mapPreviewPromise = null; t._mapPreviewPromiseSig = null;
        t._usage = null; t._usageFor = null;
        queueColorUsage(t);
        t._analysis = null;
        t._dotGrid = null; t._dotGridSig = null;
        if (map) { removeFilledTiles(t); removeDotLayer(t); }
    }

    /** Free a template's big buffers (decoded image, grid, quantisation,
     *  analysis): archived, hidden and long out-of-view templates hold
     *  hundreds of MB otherwise (audit P-7). Everything is rebuilt on demand. */
    function releaseTemplateMemory(t) {
        t._workVersion = (t._workVersion || 0) + 1; // in-flight work stops
        if (t._gridCanvas) { t._gridCanvas.width = 0; t._gridCanvas.height = 0; }
        t._gridCanvas = null; t._gridSig = null;
        t._dotGrid = null; t._dotGridSig = null;
        t._quant = null; t._targetCache = null;
        t._analysis = null;
        t._imgEl = null; t._imgPromise = null;
    }
    const IDLE_RELEASE_MS = 60_000;
    function releaseIdleTemplates() {
        if (!map) return;
        const now = Date.now();
        for (const t of templates) {
            if (templateInViewport(t)) { t._outOfViewSince = 0; continue; }
            if (!t._outOfViewSince) { t._outOfViewSince = now; continue; }
            if (now - t._outOfViewSince >= IDLE_RELEASE_MS && (t._gridCanvas || t._imgEl || t._quant || t._analysis)) releaseTemplateMemory(t);
        }
    }

    async function setTemplateArchived(t, archived) {
        t.archived = archived;
        if (archived) {
            t.visible = false;
            queuedColorUsage.delete(t);
            releaseTemplateMemory(t);
        } else {
            t.visible = true;
        }
        await queueTemplateRender(t);
        storeSet();
        renderPanel();
        updateOverlay();
    }
    async function deleteTemplate(id) {
        removeLayer(id);
        templates = templates.filter((t) => t.id !== id);
        if (selectedId === id) selectedId = templates.length ? templates[0].id : null;
        storeSet();
        renderPanel();
        updateOverlay();
    }

    function goToTemplate(t) {
        if (!map) return;
        selectedId = t.id;
        const left = gpxToLng(t.gx), right = gpxToLng(t.gx + t.w);
        const top = gpyToLat(t.gy), bottom = gpyToLat(t.gy + t.h);
        const sw = [Math.min(left, right), Math.min(top, bottom)];
        const ne = [Math.max(left, right), Math.max(top, bottom)];
        map.fitBounds([sw, ne], { padding: 80, maxZoom: 18, duration: 800 });
        renderPanel();
        updateOverlay();
    }

    const coordString = (tx, ty, px, py) => `tX: ${tx} tY: ${ty} X: ${px} Y: ${py}`;

    function parseCoords(str) {
        // The app's pixel-panel copy format "[tX, tY] · X, Y" (0-based pixels).
        const dotted = String(str || "").match(/^\[?\s*(\d+)\s*,\s*(\d+)\s*\]?\s*[·•]\s*(\d+)\s*,\s*(\d+)\s*$/);
        if (dotted) {
            const [tx, ty, px, py] = dotted.slice(1).map(Number);
            return {
                gx: clamp(tx, 0, TILE_COUNT - 1) * TILE_SIZE + clamp(px, 0, TILE_SIZE - 1),
                gy: clamp(ty, 0, TILE_COUNT - 1) * TILE_SIZE + clamp(py, 0, TILE_SIZE - 1)
            };
        }
        const m = String(str || "").match(/\d+/g);
        if (!m) return null;
        const n = m.map(Number);
        let tx, ty, px = PX_BASE, py = PX_BASE;
        if (n.length >= 4) [tx, ty, px, py] = n;
        else if (n.length === 2) [tx, ty] = n;
        else return null;
        tx = clamp(tx, 0, TILE_COUNT - 1); ty = clamp(ty, 0, TILE_COUNT - 1);
        px = clamp(px, PX_BASE, PX_MAX); py = clamp(py, PX_BASE, PX_MAX);
        return { gx: tx * TILE_SIZE + px - PX_BASE, gy: ty * TILE_SIZE + py - PX_BASE };
    }

    const paintPanelOpen = () =>
        !!document.querySelector(".palette-card") || !!document.querySelector("[data-openplace-palette]");

    function selectPixelAfterMove(lng, lat) {
        let done = false;
        const fire = () => {
            if (done) return; done = true;
            map.off("moveend", fire);
            if (paintPanelOpen()) return;
            try { map.fire("click", { lngLat: { lng, lat }, point: map.project([lng, lat]), originalEvent: null }); } catch (e) {  }
        };
        map.once("moveend", fire);
        setTimeout(fire, 1100);
    }

    function teleportTo(str) {
        const c = parseCoords(str);
        if (!c) { setStatus("Couldn't read coordinates. Try: tX tY X Y (e.g. 415 811 50 434).", "error", 5000); return false; }
        if (!map) { setStatus("Map not ready yet — try again in a moment.", "error", 5000); return false; }
        const lng = gpxToLng(c.gx + 0.5), lat = gpyToLat(c.gy + 0.5);
        map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 14), duration: 800 });
        selectPixelAfterMove(lng, lat);
        setStatus("");
        return true;
    }

    function teleportToGp(gx, gy) {
        if (!map) { setStatus("Map not ready yet — try again in a moment.", "error", 5000); return; }
        const lng = gpxToLng(gx + 0.5), lat = gpyToLat(gy + 0.5);
        map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 14), duration: 800 });
        selectPixelAfterMove(lng, lat);
    }

    async function copyToClipboard(text) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
        } catch (e) {  }
        try {
            const ta = document.createElement("textarea");
            ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
            document.body.appendChild(ta); ta.focus(); ta.select();
            const ok = document.execCommand("copy"); ta.remove();
            return ok;
        } catch (e) { return false; }
    }

    const SHARE_CODE_PREFIX = "OPTT1";
    const MAX_SHARE_CODE_CHARS = 50_000_000;
    // Decompressed share payloads above this size are refused (audit X-27).
    const MAX_SHARE_JSON_BYTES = 64 * 1024 * 1024;
    // The host page may point the overlay at another share service before it
    // loads the script (window.__openplaceShareServiceOrigin); https only,
    // plus http on localhost for a local worker.
    const DEFAULT_SHARE_SERVICE_ORIGIN = "https://share.example.invalid";
    function serviceOrigin(value) {
        if (typeof value !== "string" || !value) return null;
        try {
            const url = new URL(value);
            const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
            return url.protocol === "https:" || local ? url.origin : null;
        } catch (_) { return null; }
    }
    const SHARE_SERVICE_ORIGIN = serviceOrigin(pageWin.__openplaceShareServiceOrigin) || DEFAULT_SHARE_SERVICE_ORIGIN;
    const SHORT_SHARE_CODE = /^[A-Za-z0-9]{10}$/;
    let shareDialog = null;

    function bytesToShareText(bytes) {
        let text = "";
        for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384));
        return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function shareTextToBytes(text) {
        const base64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - text.length % 4) % 4);
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    /** gzip / gunzip through the browser's streams; `limit` bounds the output. */
    async function transformShareBytes(bytes, Stream, limit = Infinity) {
        const reader = byteStream(bytes).pipeThrough(new Stream("gzip")).getReader();
        const chunks = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                total += value.length;
                if (total > limit) throw new Error("This share code is too large.");
                chunks.push(value);
            }
        } finally {
            reader.cancel().catch(() => {});
        }
        const out = new Uint8Array(total);
        let at = 0;
        for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
        return out;
    }

    /** Encode a share payload object as an OPTT1 code (gzip when the browser can). */
    async function encodeSharePayload(payload) {
        const bytes = new TextEncoder().encode(JSON.stringify(payload));
        if (typeof CompressionStream === "function") {
            const compressed = await transformShareBytes(bytes, CompressionStream);
            return SHARE_CODE_PREFIX + "G." + bytesToShareText(compressed);
        }
        return SHARE_CODE_PREFIX + "J." + bytesToShareText(bytes);
    }
    async function createShareCode(t) {
        const preview = await createSharePreview(t);
        return encodeSharePayload({ v: 3, n: t.name, d: t.dataUrl, r: preview, w: t.w, h: t.h, o: t.opacity, a: t.aspectLock, x: t.disabled || [], p: [t.gx, t.gy] });
    }
    /** The fields that make two shares "the same template" (image, size, look, place). */
    const shareIdentityOf = (s) => ({ d: s.d, w: s.w, h: s.h, o: s.o, a: s.a, x: [...(s.x || [])].sort((a, b) => a - b), p: s.p });
    const templateShareIdentity = (t) => shareIdentityOf({ d: t.dataUrl, w: t.w, h: t.h, o: t.opacity, a: t.aspectLock, x: t.disabled, p: [t.gx, t.gy] });
    async function createShareIdentity(t) {
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(templateShareIdentity(t))));
        return bytesToShareText(new Uint8Array(hash));
    }

    /** A decoded share payload with every field checked (audit X-27): sizes
     *  and the position are finite (sizes positive), the name is clean text. */
    function normalizeSharePayload(payload) {
        if (!payload || typeof payload !== "object" || ![1, 2, 3].includes(payload.v) || !isImageDataUrl(payload.d)) throw new Error("This share code does not contain a valid template image.");
        const x = finiteNumber(payload.p?.[0]), y = finiteNumber(payload.p?.[1]);
        const o = finiteNumber(payload.o);
        return {
            v: payload.v,
            n: cleanText(payload.n, "Shared template", SHARED_NAME_MAX),
            d: payload.d,
            r: typeof payload.r === "string" && /^data:image\/png;base64,/i.test(payload.r) ? payload.r : null,
            w: positiveSize(payload.w), h: positiveSize(payload.h),
            o: o == null ? 0.7 : clamp(o, 0, 1),
            a: payload.a !== false,
            x: paletteIndices(payload.x),
            p: Array.isArray(payload.p) && x != null && y != null ? [x, y] : null
        };
    }
    async function readShareCode(code) {
        const text = String(code || "").trim();
        if (text.length > MAX_SHARE_CODE_CHARS) throw new Error("This share code is too large.");
        const match = text.match(/^OPTT1([GJ])\.([A-Za-z0-9_-]+)$/);
        if (!match) throw new Error("This is not a valid openplace template share code.");
        let bytes = shareTextToBytes(match[2]);
        if (match[1] === "G") {
            if (typeof DecompressionStream !== "function") throw new Error("This browser cannot open compressed share codes.");
            bytes = await transformShareBytes(bytes, DecompressionStream, MAX_SHARE_JSON_BYTES);
        }
        if (bytes.length > MAX_SHARE_JSON_BYTES) throw new Error("This share code is too large.");
        let payload = null;
        try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch (_) { payload = null; }
        return normalizeSharePayload(payload);
    }

    async function shareServiceRequest(path, options = {}) {
        let response;
        try {
            response = await fetch(SHARE_SERVICE_ORIGIN + path, { credentials: "omit", cache: "no-store", ...options });
        } catch (_) {
            throw new Error("The sharing service could not be reached.");
        }
        const text = await response.text();
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch (_) {  }
        if (!response.ok) throw new Error(body?.error || "The sharing service could not complete that request.");
        return body ?? text;
    }

    function requestShareProof() {
        return new Promise((resolve, reject) => {
            const root = document.createElement("div");

            const frame = document.createElement("iframe");
            const origin = new URL(SHARE_SERVICE_ORIGIN).origin;
            let settled = false;
            const finish = (error, proof) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                window.removeEventListener("message", receive);
                root.remove();
                error ? reject(error) : resolve(proof);
            };
            const receive = (event) => {
                if (event.origin !== origin || !event.data || typeof event.data !== "object") return;
                if (event.data.type === "openplace-template-share-proof" && typeof event.data.token === "string") finish(null, event.data.token);
                if (event.data.type === "openplace-template-share-error") finish(new Error(event.data.message || "Share verification failed."));
            };
            const timeout = setTimeout(() => finish(new Error("Share verification timed out.")), 120000);
            Object.assign(root.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "grid", placeItems: "center", padding: "16px", background: "rgba(0,0,0,.62)" });
            Object.assign(frame.style, { width: "min(380px,100%)", height: "190px", border: "1px solid #344150", borderRadius: "10px", background: "#10161c", boxShadow: "0 18px 48px #0009" });
            root.addEventListener("click", (event) => { if (event.target === root) finish(new Error("Share verification cancelled.")); });
            window.addEventListener("message", receive);
            frame.src = SHARE_SERVICE_ORIGIN + "/v1/challenge";
            root.appendChild(frame);
            document.body.appendChild(root);
        });
    }

    async function storeShareCode(payload, proof, identity) {
        const result = await shareServiceRequest("/v1/share", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ payload, proof, identity }) });
        if (!SHORT_SHARE_CODE.test(result?.code || "")) throw new Error("The sharing service returned an invalid share code.");
        return result;
    }

    async function resolveShareCode(code) {
        const text = String(code || "").trim();
        if (text.startsWith(SHARE_CODE_PREFIX)) return text;
        if (!SHORT_SHARE_CODE.test(text)) throw new Error("Enter a valid 10-character share code.");
        const payload = await shareServiceRequest("/v1/share/" + text);
        if (typeof payload !== "string") throw new Error("The sharing service returned an invalid template.");
        return payload;
    }
    function getShareDialog() {
        if (shareDialog) return shareDialog;
        const root = document.createElement("div");
        root.className = "rtpl-share-dialog";
        root.classList.toggle("rtpl-light", uiTheme === "light");
        const box = document.createElement("div");
        const icon = document.createElement("div");
        const marker = document.createElement("div");
        const title = document.createElement("div");
        const subtitle = document.createElement("div");
        const code = document.createElement("div");
        const preview = document.createElement("div");
        const previewImage = document.createElement("img");
        const previewText = document.createElement("div");
        const actions = document.createElement("div");
        const primary = document.createElement("button");
        const close = document.createElement("button");
        const inputs = Array.from({ length: 10 }, () => document.createElement("input"));
        const setCode = (value) => {
            const chars = shareCodeFromText(value).slice(0, inputs.length).split("");
            inputs.forEach((input, index) => { input.value = chars[index] || ""; });
        };
        const getCode = () => inputs.map((input) => input.value).join("");
        const setReadOnly = (readOnly) => inputs.forEach((input) => { input.readOnly = readOnly; input.tabIndex = readOnly ? -1 : 0; });
        Object.assign(root.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "none", alignItems: "center", justifyContent: "center", padding: "16px", background: "rgba(0,0,0,.62)" });
        Object.assign(box.style, { width: "min(480px,100%)", boxSizing: "border-box", display: "flex", flexDirection: "column", alignItems: "stretch", gap: "12px", padding: "20px", border: "1px solid #344150", borderRadius: "14px", background: "#10161c", color: "#eef3f8", font: "13px system-ui,sans-serif", boxShadow: "0 18px 48px #0009" });
        Object.assign(icon.style, { width: "42px", height: "42px", display: "grid", placeItems: "center", alignSelf: "center", border: "1px solid #2e3947", borderRadius: "50%", background: "#131b25" });
        Object.assign(marker.style, { width: "15px", height: "15px", border: "1px dashed #dce6f0", borderRadius: "3px" });
        Object.assign(title.style, { textAlign: "center", fontSize: "16px", fontWeight: "700", marginTop: "2px" });
        Object.assign(subtitle.style, { minHeight: "18px", textAlign: "center", color: "#9eabb9", fontSize: "12px" });
        Object.assign(code.style, { display: "grid", gridTemplateColumns: "repeat(10,minmax(0,1fr))", gap: "5px" });
        Object.assign(preview.style, { display: "none", gap: "14px", alignItems: "center", padding: "12px", border: "1px solid #2e3947", borderRadius: "9px", background: "#0c1116" });
        Object.assign(previewImage.style, { width: "112px", height: "112px", objectFit: "contain", borderRadius: "6px", background: "#161d26" });
        Object.assign(previewText.style, { minWidth: "0", color: "#cbd6e2", fontSize: "12px", lineHeight: "1.45", whiteSpace: "pre-line" });
        for (const [index, input] of inputs.entries()) {
            input.type = "text";
            input.maxLength = 1;
            input.autocomplete = index === 0 ? "one-time-code" : "off";
            input.inputMode = "text";
            input.spellcheck = false;
            Object.assign(input.style, { minWidth: "0", height: "42px", boxSizing: "border-box", border: "1px solid #344150", borderRadius: "7px", outline: "none", background: "#0c1116", color: "#eef3f8", textAlign: "center", font: "700 18px ui-monospace,monospace" });
            input.addEventListener("focus", () => { input.style.borderColor = "#4b82ed"; });
            input.addEventListener("blur", () => { input.style.borderColor = "#344150"; });
            input.addEventListener("input", () => {
                input.value = input.value.replace(/[^A-Za-z0-9]/g, "").slice(-1);
                if (input.value && index < inputs.length - 1) inputs[index + 1].focus();
                shareDialog?.onCodeChange?.();
            });
            input.addEventListener("keydown", (event) => {
                if (event.key === "Backspace" && !input.value && index > 0) { inputs[index - 1].focus(); inputs[index - 1].select(); }
            });
            input.addEventListener("paste", (event) => {
                const pasted = event.clipboardData?.getData("text");
                if (!pasted) return;
                event.preventDefault();
                setCode(pasted);
                shareDialog?.onCodeChange?.();
                const next = Math.min(getCode().length, inputs.length - 1);
                inputs[next].focus();
            });
            code.appendChild(input);
        }
        Object.assign(actions.style, { display: "flex", flexDirection: "column", gap: "8px", marginTop: "2px" });
        Object.assign(primary.style, { width: "100%", minHeight: "40px", border: "1px solid #4a82ed", borderRadius: "7px", background: "#477df0", color: "#fff", fontWeight: "650", cursor: "pointer", transition: "transform .06s ease, background .15s ease, border-color .15s ease" });
        // Physical press feedback — the button visibly reacts to every click.
        primary.addEventListener("pointerdown", () => { primary.style.transform = "scale(.96)"; });
        const releasePress = () => { primary.style.transform = ""; };
        primary.addEventListener("pointerup", releasePress);
        primary.addEventListener("pointerleave", releasePress);
        Object.assign(close.style, { alignSelf: "center", padding: "3px 8px", border: "none", background: "transparent", color: "#9eabb9", fontSize: "11px", cursor: "pointer" });
        icon.appendChild(marker);
        preview.append(previewImage, previewText);
        root.addEventListener("click", (event) => { if (event.target === root) root.style.display = "none"; });
        close.addEventListener("click", () => { root.style.display = "none"; });
        actions.append(primary, close);
        box.append(icon, title, subtitle, code, preview, actions);
        root.appendChild(box);
        document.body.appendChild(root);
        shareDialog = { root, box, title, subtitle, inputs, primary, close, preview, previewImage, previewText, setCode, getCode, setReadOnly, onCodeChange: null };
        return shareDialog;
    }

    // Restore the primary button after a copy-feedback flash (also called when
    // the dialog is reused for another mode while a revert timer is pending).
    function resetShareDialogPrimary(dialog) {
        clearTimeout(dialog.revertTimer);
        dialog.primary.style.background = "#477df0";
        dialog.primary.style.borderColor = "#4a82ed";
    }

    /** In the app: a link that opens the map at the template and its import preview. */
    function shareLinkFor(t, code) {
        const w = Math.max(1, Number(t?.w) || 1), h = Math.max(1, Number(t?.h) || 1);
        const lng = gpxToLng((Number(t?.gx) || 0) + w / 2), lat = gpyToLat((Number(t?.gy) || 0) + h / 2);
        // The template fills about 60% of an 800 x 450 view.
        const worldPerPixel = Math.max(w / 480, h / 270, 1 / 16);
        const zoom = Math.min(16, Math.max(6, Math.log2(WORLD_PIXELS / (512 * worldPerPixel))));
        return `${location.origin}/?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&zoom=${zoom.toFixed(2)}&template=${code}`;
    }

    /** The share code in pasted text: a template link's `template=` value, else its letters and digits. */
    function shareCodeFromText(value) {
        const text = String(value || "");
        const linked = /[?&#]template=([A-Za-z0-9]{10})(?![A-Za-z0-9])/.exec(text);
        return linked ? linked[1] : text.replace(/[^A-Za-z0-9]/g, "");
    }

    function showShareCode(code, t) {
        const dialog = getShareDialog();
        resetShareDialogPrimary(dialog);
        // In the app the button copies a link; the code copies itself on click.
        const asLink = EMBEDDED && !!t;
        const primaryLabel = asLink ? "Copy link" : "Copy share code";
        const codeRow = dialog.inputs[0].parentElement;
        codeRow.style.cursor = asLink ? "pointer" : "";
        codeRow.title = asLink ? "Copy code" : "";
        codeRow.onclick = asLink ? async () => {
            const ok = await copyToClipboard(dialog.getCode());
            showToast(ok ? "Share code copied." : "Copy failed.", ok ? "success" : "error", 2500);
        } : null;
        dialog.title.textContent = "Share template";
        dialog.subtitle.textContent = asLink ? "Send this link, or the 10-character code." : "Send this 10-character code to another user.";
        dialog.preview.style.display = "none";
        dialog.onCodeChange = null;
        dialog.setCode(code);
        dialog.setReadOnly(true);
        dialog.primary.textContent = primaryLabel;
        dialog.close.textContent = "Close";
        dialog.primary.onclick = async () => {
            const ok = await copyToClipboard(asLink ? shareLinkFor(t, dialog.getCode()) : dialog.getCode());
            // The button itself confirms the copy: label + color flash.
            resetShareDialogPrimary(dialog);
            dialog.primary.textContent = ok ? "Copied!" : "Copy failed";
            dialog.primary.style.background = ok ? "#2f9e63" : "#c24b45";
            dialog.primary.style.borderColor = ok ? "#2f9e63" : "#c24b45";
            dialog.revertTimer = setTimeout(() => {
                resetShareDialogPrimary(dialog);
                dialog.primary.textContent = primaryLabel;
            }, 1500);
            if (!ok) showToast("Copy failed. Select the code and copy it manually.", "error", 5000);
        };
        dialog.root.style.display = "flex";
    }

    function showImportShareDialog(prefillCode) {
        const dialog = getShareDialog();
        resetShareDialogPrimary(dialog);
        let pendingShare = null;
        const resetPreview = () => {
            pendingShare = null;
            dialog.preview.style.display = "none";
            dialog.primary.textContent = "Preview template";
            dialog.subtitle.textContent = "Paste the link or the 10-character code.";
        };
        dialog.title.textContent = "Import template";
        const codeRow = dialog.inputs[0].parentElement;
        codeRow.onclick = null;
        codeRow.style.cursor = "";
        codeRow.title = "";
        dialog.setCode("");
        dialog.setReadOnly(false);
        dialog.close.textContent = "Cancel";
        dialog.onCodeChange = resetPreview;
        resetPreview();
        dialog.primary.onclick = async () => {
            try {
                if (!pendingShare) {
                    pendingShare = await previewShareCode(dialog.getCode());
                    const size = `${Math.max(1, Math.round(Number(pendingShare.w) || 0))}×${Math.max(1, Math.round(Number(pendingShare.h) || 0))} px`;
                    const position = Array.isArray(pendingShare.p) && Number.isFinite(pendingShare.p[0]) && Number.isFinite(pendingShare.p[1]) ? gpToTilePixel(pendingShare.p[0], pendingShare.p[1]) : null;
                    showToast("Preparing template preview…", "progress", 0);
                    dialog.previewImage.src = await sharedPreviewData(pendingShare);
                    dialog.previewImage.alt = "Shared template preview";
                    dialog.previewText.textContent = `${String(pendingShare.n || "Shared template").slice(0, 120)}\n${size}${position ? `\nTile ${position.tx}, ${position.ty} · px ${position.px}, ${position.py}` : "\nNo saved location"}`;
                    dialog.preview.style.display = "flex";
                    dialog.subtitle.textContent = "Review the shared template before importing.";
                    dialog.primary.textContent = "Import template";
                    showToast("Preview ready.", "success", 2200);
                    return;
                }
                await importSharedTemplate(pendingShare);
                dialog.root.style.display = "none";
            } catch (e) {
                showToast(e?.message || "Could not import this share code.", "error", 7000);
            }
        };
        dialog.root.style.display = "flex";
        dialog.inputs[0].focus();
        // Prefilled code (e.g. from an event notification): load the preview
        // right away — the player still reviews before importing. Guarded so
        // a click-event arg from the panel button never counts as a code.
        const prefillText = typeof prefillCode === "string" ? prefillCode.replace(/[^A-Za-z0-9]/g, "") : "";
        if (prefillText.length === 10) { dialog.setCode(prefillText); dialog.primary.onclick(); }
    }

    async function shareTemplate(t) {
        if (!t?.locked) {
            showToast("Lock this template before sharing it.", "info");
            return;
        }
        if (!confirm("Share codes let another person preview and import this locked template at the same map location. Anyone you give the code to can access that shared template. Continue?")) {
            showToast("Share code cancelled.", "info");
            return;
        }
        showToast("Preparing share preview…", "progress", 0);
        try {
            const payload = await createShareCode(t);
            const identity = await createShareIdentity(t);
            showToast("Complete verification to create a share code…", "progress", 0);
            const proof = await requestShareProof();
            showToast("Saving share code…", "progress", 0);
            const result = await storeShareCode(payload, proof, identity);
            // An existing code is only handed out when it holds this very
            // template (audit X-17 / SS-1: the service trusts the identity hash).
            if (result.reused) {
                showToast("Checking the existing share code…", "progress", 0);
                const stored = await previewShareCode(result.code);
                if (JSON.stringify(shareIdentityOf(stored)) !== JSON.stringify(templateShareIdentity(t))) {
                    throw new Error("The sharing service returned an existing code that holds a different template, so it was not copied. Try again later.");
                }
            }
            showShareCode(result.code, t);
            if (EMBEDDED) {
                showToast(await copyToClipboard(shareLinkFor(t, result.code)) ? "Link copied." : "Link is ready to copy.", "success", 5000);
            } else {
                const message = result.reused ? "Existing share code copied." : "Share code copied.";
                showToast(await copyToClipboard(result.code) ? message : "Share code is ready to copy.", "success", 5000);
            }
        } catch (e) {
            showToast(e?.message || "Could not create a share code.", "error", 7000);
        }
    }

    async function previewShareCode(code) {
        showToast("Reading shared template…", "progress", 0);
        return readShareCode(await resolveShareCode(code));
    }

    async function importSharedTemplate(shared) {
        showToast("Importing shared template…", "progress", 0);
        const img = await loadImage(shared.d, "shared template");
        const placement = lastPixel ? [gpxToLng(lastPixel.gx), gpyToLat(lastPixel.gy)] : null;
        const sharedPosition = shared.p;
        // The shared size, look and lock apply before the first render (audit P-57: it rendered twice).
        const t = await addTemplateFromDataUrl(shared.d, shared.n, placement, img, sharedPosition, {
            w: shared.w || img.naturalWidth, h: shared.h || img.naturalHeight,
            opacity: shared.o, aspectLock: shared.a, disabled: shared.x, locked: true
        });
        if (!t) throw new Error("The map is not ready yet.");
        goToTemplate(t);
        showToast(sharedPosition ? "Shared template added locked at its original location." : "Shared template added locked.", "success", 5000);
        return t;
    }

    async function copyTemplateCoords(t) {
        const { tx, ty, px, py } = gpToTilePixel(t.gx, t.gy);
        const s = coordString(tx, ty, px, py);
        const ok = await copyToClipboard(s);
        setStatus(ok ? `Copied: ${s}` : "Copy failed — your browser blocked clipboard access.");
        if (ok) setTimeout(() => { if (statusMsg.startsWith("Copied:")) setStatus(""); }, 2000);
    }

    const SVGNS = "http://www.w3.org/2000/svg";
    let overlayRoot = null, svg = null, fillPoly = null, outline = null, rulerLine = null;
    let handleEls = [];
    let labelEl = null, rulerLabel = null;

    let dlPoly = null;
    let dlOutline = true;
    let dlC1 = null, dlC2 = null;
    let rulerMode = false, rulerStart = null, rulerEnd = null, rulerVisible = false;

    const HANDLES = [
        { id: "tl", fx: "right", fy: "bottom", corner: true },
        { id: "tr", fx: "left", fy: "bottom", corner: true },
        { id: "br", fx: "left", fy: "top", corner: true },
        { id: "bl", fx: "right", fy: "top", corner: true },
        { id: "t", fy: "bottom" },
        { id: "b", fy: "top" },
        { id: "l", fx: "right" },
        { id: "r", fx: "left" }
    ];

    function buildOverlay() {
        const container = map.getContainer();
        overlayRoot?.remove();
        handleEls = [];
        overlayBoxVisible = overlayDownloadVisible = rulerVisible = false;
        overlayRoot = document.createElement("div");
        overlayRoot.className = "rtpl-overlay";
        Object.assign(overlayRoot.style, {
            position: "absolute", inset: "0", pointerEvents: "none", zIndex: 5, display: "none"
        });

        svg = document.createElementNS(SVGNS, "svg");
        svg.setAttribute("class", "rtpl-map-svg");
        svg.setAttribute("width", "100%");
        svg.setAttribute("height", "100%");
        svg.style.position = "absolute";
        svg.style.inset = "0";
        svg.style.overflow = "visible";

        fillPoly = document.createElementNS(SVGNS, "polygon");
        fillPoly.setAttribute("class", "rtpl-fill");

        fillPoly.setAttribute("fill", "rgba(0,0,0,0)");
        fillPoly.setAttribute("stroke", "none");
        fillPoly.style.cursor = "move";
        fillPoly.style.touchAction = "none";
        svg.appendChild(fillPoly);

        outline = document.createElementNS(SVGNS, "polygon");
        outline.setAttribute("fill", "none");
        outline.setAttribute("stroke", "#3a86ff");
        outline.setAttribute("stroke-width", "2");
        outline.style.pointerEvents = "none";
        svg.appendChild(outline);

        dlPoly = document.createElementNS(SVGNS, "polygon");
        dlPoly.setAttribute("fill", "none");
        dlPoly.setAttribute("stroke", "#ffb300");
        dlPoly.setAttribute("stroke-width", "2");
        dlPoly.setAttribute("stroke-dasharray", "8 6");
        dlPoly.style.pointerEvents = "none";
        dlPoly.style.display = "none";
        svg.appendChild(dlPoly);
        rulerLine = document.createElementNS(SVGNS, "line");
        rulerLine.setAttribute("stroke", "#35d07f");
        rulerLine.setAttribute("stroke-width", "2");
        rulerLine.setAttribute("stroke-dasharray", "6 4");
        rulerLine.style.display = "none";
        svg.appendChild(rulerLine);

        for (const def of HANDLES) {
            const r = document.createElementNS(SVGNS, "rect");
            r.setAttribute("width", "16");
            r.setAttribute("height", "16");
            r.setAttribute("rx", "3");
            r.setAttribute("fill", "#fff");
            r.setAttribute("stroke", "#3a86ff");
            r.setAttribute("stroke-width", "2");
            r.dataset.handle = def.id;
            r.style.display = "none";
            r.style.pointerEvents = "none";
            r.style.cursor = handleCursor(def.id);
            r.style.touchAction = "none";
            svg.appendChild(r);
            handleEls.push({ def, el: r });
        }

        labelEl = document.createElement("div");
        labelEl.className = "rtpl-label";
        Object.assign(labelEl.style, {
            position: "absolute", padding: "2px 6px", borderRadius: "4px",
            background: "rgba(0,0,0,0.75)", color: "#fff", font: "11px ui-monospace,monospace",
            pointerEvents: "none", whiteSpace: "nowrap"
        });

        overlayRoot.appendChild(svg);
        overlayRoot.appendChild(labelEl);        rulerLabel = document.createElement("div");
        Object.assign(rulerLabel.style, { position: "absolute", padding: "2px 6px", borderRadius: "4px", background: "rgba(7,58,34,.9)", color: "#fff", font: "11px ui-monospace,monospace", pointerEvents: "none", whiteSpace: "nowrap", display: "none" });
        overlayRoot.appendChild(rulerLabel);
        container.appendChild(overlayRoot);

        svg.addEventListener("wheel", (e) => {
            e.preventDefault();
            const canvas = map.getCanvas();
            canvas.dispatchEvent(new WheelEvent("wheel", {
                deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode,
                clientX: e.clientX, clientY: e.clientY,
                bubbles: true, cancelable: true,
                ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey
            }));
        }, { passive: false });

        attachPointerHandlers();
        map.on("move", updateOverlay);
        map.on("resize", updateOverlay);
    }

    const handleCursor = (id) => ({
        tl: "nwse-resize", br: "nwse-resize", tr: "nesw-resize", bl: "nesw-resize",
        t: "ns-resize", b: "ns-resize", l: "ew-resize", r: "ew-resize"
    }[id] || "pointer");

    const dragHandleSize = () => matchMedia("(pointer: coarse)").matches ? 28 : 16;

    function projGp(gx, gy) {
        const lng = gpxToLng(gx);
        const center = map.getCenter().lng;
        const wrappedLng = lng + Math.round((center - lng) / 360) * 360;
        const p = map.project([wrappedLng, gpyToLat(gy)]);
        return [p.x, p.y];
    }

    let overlayBoxVisible = false, overlayDownloadVisible = false;

    function updateOverlay() {
        if (!overlayRoot) return;
        if (!map) {
            overlayRoot.style.display = "none";
            overlayBoxVisible = overlayDownloadVisible = rulerVisible = false;
            return;
        }
        const t = selected();
        const farAway = !!map && map.getZoom() < MIN_TEMPLATE_ZOOM;
        const showBox = !!t && !farAway && !t.locked && !t.archived;
        const showDl = !!(dlOutline && dlC1 && dlC2 && dlPoly);
        const showRuler = !!(rulerStart && rulerEnd && rulerLine && rulerLabel);
        const visible = showBox || showDl || showRuler;

        if (!visible) {
            if (!overlayBoxVisible && !overlayDownloadVisible && !rulerVisible) return;
            overlayRoot.style.display = "none";
            if (dlPoly) dlPoly.style.display = "none";
            if (rulerLine) rulerLine.style.display = "none";
            if (rulerLabel) rulerLabel.style.display = "none";
            outline.style.display = "none";
            fillPoly.style.pointerEvents = "none";
            fillPoly.setAttribute("points", "");
            labelEl.style.display = "none";
            for (const { el } of handleEls) { el.style.display = "none"; el.style.pointerEvents = "none"; }
            overlayBoxVisible = false;
            overlayDownloadVisible = false;
            return;
        }
        overlayRoot.style.display = "block";

        if (dlPoly) {
            if (showDl) {
                const selection = downloadSelection(dlC1, dlC2);
                const a = projGp(selection.minX, selection.minY), b = projGp(selection.maxX + 1, selection.minY), c = projGp(selection.maxX + 1, selection.maxY + 1), e = projGp(selection.minX, selection.maxY + 1);
                dlPoly.setAttribute("points", `${a[0]},${a[1]} ${b[0]},${b[1]} ${c[0]},${c[1]} ${e[0]},${e[1]}`);
                dlPoly.style.display = "block";
                overlayDownloadVisible = true;
            } else if (overlayDownloadVisible) {
                dlPoly.style.display = "none";
                overlayDownloadVisible = false;
            }
        }

        if (showRuler) {
            const endX = unwrapHorizontalNear(rulerEnd[0], rulerStart[0]);
            const a = projGp(rulerStart[0], rulerStart[1]), b = projGp(endX, rulerEnd[1]);
            const dx = endX - rulerStart[0], dy = rulerEnd[1] - rulerStart[1];
            rulerLine.setAttribute("x1", a[0]); rulerLine.setAttribute("y1", a[1]);
            rulerLine.setAttribute("x2", b[0]); rulerLine.setAttribute("y2", b[1]);
            rulerLine.style.display = "block";
            rulerLabel.textContent = `${Math.round(Math.hypot(dx, dy)).toLocaleString()} px · ΔX ${dx.toLocaleString()} · ΔY ${dy.toLocaleString()}`;
            rulerLabel.style.display = "block";
            rulerLabel.style.left = `${(a[0] + b[0]) / 2}px`;
            rulerLabel.style.top = `${(a[1] + b[1]) / 2 - 22}px`;
            rulerVisible = true;
        } else if (rulerVisible) {
            rulerLine.style.display = "none";
            rulerLabel.style.display = "none";
            rulerVisible = false;
        }
        if (!showBox) {
            if (!overlayBoxVisible) return;
            outline.style.display = "none";
            fillPoly.style.pointerEvents = "none";
            fillPoly.setAttribute("points", "");
            labelEl.style.display = "none";
            for (const { el } of handleEls) { el.style.display = "none"; el.style.pointerEvents = "none"; }
            overlayBoxVisible = false;
            return;
        }
        overlayBoxVisible = true;
        outline.style.display = "block";

        const tl = projGp(t.gx, t.gy);
        const tr = projGp(t.gx + t.w, t.gy);
        const br = projGp(t.gx + t.w, t.gy + t.h);
        const bl = projGp(t.gx, t.gy + t.h);
        const pts = `${tl[0]},${tl[1]} ${tr[0]},${tr[1]} ${br[0]},${br[1]} ${bl[0]},${bl[1]}`;
        outline.setAttribute("points", pts);
        fillPoly.setAttribute("points", pts);

        fillPoly.style.pointerEvents = "all";

        const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const pos = {
            tl, tr, br, bl,
            t: mid(tl, tr), b: mid(bl, br), l: mid(tl, bl), r: mid(tr, br)
        };
        const handleSize = dragHandleSize();
        for (const { def, el } of handleEls) {
            const p = pos[def.id];
            el.setAttribute("width", handleSize);
            el.setAttribute("height", handleSize);
            el.setAttribute("x", p[0] - handleSize / 2);
            el.setAttribute("y", p[1] - handleSize / 2);
            el.style.display = "block";
            el.style.pointerEvents = "auto";
        }

        const { tx, ty, px, py } = gpToTilePixel(t.gx, t.gy);
        labelEl.style.display = "block";
        labelEl.textContent = `${t.w}×${t.h}px  @ tile ${tx},${ty} px ${px},${py}`;
        labelEl.style.left = `${tl[0]}px`;
        labelEl.style.top = `${Math.min(tl[1], tr[1]) - 22}px`;
    }

    let drag = null;

    function clientToGp(clientX, clientY) {
        const rect = map.getContainer().getBoundingClientRect();
        const lngLat = map.unproject([clientX - rect.left, clientY - rect.top]);
        return [lngToGpx(lngLat.lng), latToGpy(lngLat.lat)];
    }

    function attachPointerHandlers() {
        const onDown = (e) => {
            const t = selected();
            if (!t || t.locked || t.archived || !e.isPrimary) return;
            const handle = e.target?.dataset?.handle;
            const isFill = e.target === fillPoly;
            if (!handle && !isFill) return;
            e.preventDefault();
            e.stopPropagation();
            try { e.target.setPointerCapture(e.pointerId); } catch (_) {}
            const [rawX, pgy] = clientToGp(e.clientX, e.clientY);
            const pgx = unwrapHorizontalNear(rawX, t.gx + t.w / 2);
            drag = {
                pointerId: e.pointerId,
                mode: handle ? "resize" : "move",
                handle,
                start: { gx: t.gx, gy: t.gy, w: t.w, h: t.h },
                pStart: { gx: pgx, gy: pgy }
            };
        };

        const onMove = (e) => {
            if (!drag || e.pointerId !== drag.pointerId) return;
            const t = selected();
            if (!t) return;
            e.preventDefault();
            e.stopPropagation();
            const [rawX, pgy] = clientToGp(e.clientX, e.clientY);
            const pgx = unwrapHorizontalNear(rawX, drag.pStart.gx);
            const dx = pgx - drag.pStart.gx;
            const dy = pgy - drag.pStart.gy;

            if (drag.mode === "move") {

                const nx = Math.round(drag.start.gx + dx);
                const ny = Math.round(drag.start.gy + dy);
                t.gx = wrapHorizontal(nx);
                t.gy = clamp(ny, 0, WORLD_PIXELS - t.h);
            } else {
                resizeFromHandle(t, drag, pgx, pgy, e.shiftKey);
            }
            t._analysis = null;
            // Both gestures reposition the existing slices only (buttery):
            // moves translate, resizes stretch as a live preview. The real
            // re-render happens once on drop.
            if (drag.mode === "move") updateTemplateMoveCoordinates(t);
            else updateTemplateMoveCoordinates(t, t.w / (drag.start.w || 1), t.h / (drag.start.h || 1));
            updateOverlay();
            renderPanelLight();
        };

        const onUp = (e) => {
            if (!drag || e.pointerId !== drag.pointerId) return;
            const wasMoving = !!selected();
            drag = null;
            storeSet();
            renderPanel();
            const dropped = selected();
            if (wasMoving && dropped) queueTemplateRender(dropped);

            const t = selected();
            if (wasMoving && t && errorMode && t.visible) {
                const card = panelBody.querySelector(`[data-card="${t.id}"]`);
                if (card) refreshAnalysis(t, card);
                else { analyzeTemplate(t).then(() => queueTemplateRender(t)).catch(() => {}); }
            }
        };

        svg.addEventListener("pointerdown", onDown);
        svg.addEventListener("pointermove", onMove, { passive: false });
        svg.addEventListener("pointerup", onUp);
        svg.addEventListener("pointercancel", onUp);
    }

    function resizeFromHandle(t, d, pgx, pgy, shiftKey) {
        const s = d.start;
        const def = HANDLES.find((h) => h.id === d.handle);
        let left = s.gx, top = s.gy, right = s.gx + s.w, bottom = s.gy + s.h;

        const movesX = def.fx ? "x" : null;
        const movesY = def.fy ? "y" : null;
        const edgeX = def.fx === "left" ? s.gx + s.w : s.gx;
        let pX = Math.round(unwrapHorizontalNear(pgx, edgeX)), pY = Math.round(pgy);

        if (movesX) {
            if (def.fx === "left") right = Math.max(left + 1, pX);
            else left = Math.min(right - 1, pX);
        }
        if (movesY) {
            if (def.fy === "top") bottom = Math.max(top + 1, pY);
            else top = Math.min(bottom - 1, pY);
        }

        let w = right - left, h = bottom - top;

        const ratio = s.w / s.h;
        if ((t.aspectLock || shiftKey) && def.corner) {
            if (w / h > ratio) w = Math.round(h * ratio);
            else h = Math.round(w / ratio);

            if (def.fx === "left") right = left + w; else left = right - w;
            if (def.fy === "top") bottom = top + h; else top = bottom - h;
        }

        t.gx = wrapHorizontal(Math.round(left));
        t.w = Math.max(1, Math.round(right - left));
        t.h = Math.max(1, Math.round(bottom - top));
        const safe = safeWorkingSize(t.w, t.h);
        if (safe.scaled) { t.w = safe.w; t.h = safe.h; }
        // Clamp with the height so the template stays inside the world (audit BUG-58).
        t.gy = clamp(Math.round(top), 0, Math.max(0, WORLD_PIXELS - t.h));
    }

    function attachDropHandlers() {
        const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
        const hasFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
        // Also claim link drags (e.g. an image dragged from another tab or the
        // browser's downloads list) — otherwise the browser's default action
        // navigates, which Firefox logs as a file:/// security error.
        const importableDrag = (e) => !!e.dataTransfer && (hasFiles(e) || Array.from(e.dataTransfer.types || []).includes("text/uri-list"));
        let dropHint = null;
        let dragDepth = 0;
        const editorOpen = () => editor && !editor.classList.contains("rtpl-hidden");
        const showHint = () => {
            const text = editorOpen() ? "Drop image to load into the editor" : "Drop image to add as template";
            if (dropHint) { dropHint.textContent = text; return; }
            dropHint = document.createElement("div");
            dropHint.className = "rtpl-drophint";
            dropHint.textContent = text;
            document.body.appendChild(dropHint);
        };
        const hideHint = () => { dragDepth = 0; dropHint?.remove(); dropHint = null; };

        window.addEventListener("dragenter", (e) => {
            if (!importableDrag(e)) return;
            stop(e); dragDepth++; showHint();
        });
        window.addEventListener("dragover", (e) => {
            if (!importableDrag(e)) return;
            stop(e); e.dataTransfer.dropEffect = "copy";
        });
        window.addEventListener("dragleave", (e) => {
            if (!importableDrag(e)) return;
            dragDepth--;

            if (dragDepth <= 0 || e.relatedTarget === null) hideHint();
        });

        window.addEventListener("dragend", hideHint);
        window.addEventListener("blur", hideHint);
        document.addEventListener("mouseleave", () => { if (dropHint) hideHint(); });

        window.addEventListener("drop", async (e) => {
            const files = e.dataTransfer?.files;
            // Read synchronously — the drag data store is cleared after the event.
            const uriList = e.dataTransfer?.getData?.("text/uri-list") || "";
            hideHint();
            const hasDroppedFiles = !!files && files.length > 0;
            if (!hasDroppedFiles && !uriList) return;
            stop(e);
            const dropPoint = { x: e.clientX, y: e.clientY };

            const importAll = async (list) => {
                if (editorOpen()) {
                    const img = [...list].find(isImageFile);
                    try {
                        if (!img) throw new Error("Drop an image file to load it into the editor.");
                        const prepared = await prepareImageFile(img);
                        await editorSetSource(prepared.dataUrl, img.name.replace(/\.[^.]+$/, ""), null, prepared.img);
                        showToast(prepared.scaled ? `Loaded “${img.name}” at ${prepared.img.naturalWidth}×${prepared.img.naturalHeight}.` : `Loaded “${img.name}”.`, "success");
                    } catch (err) { WARN("editor drop failed", err); showToast(importError(img, err), "error", 7000); }
                    return;
                }
                if (!map) { setStatus("Map not ready yet — try again in a moment.", "error", 5000); return; }
                const rect = map.getContainer().getBoundingClientRect();
                let lngLat = null;
                if (dropPoint.x >= rect.left && dropPoint.x <= rect.right && dropPoint.y >= rect.top && dropPoint.y <= rect.bottom) {
                    const ll = map.unproject([dropPoint.x - rect.left, dropPoint.y - rect.top]);
                    lngLat = [ll.lng, ll.lat];
                }
                for (const f of list) await createTemplateFromFile(f, lngLat);
            };

            if (hasDroppedFiles) { await importAll(files); return; }

            // Link-only drop (image dragged from another tab / downloads list).
            const url = uriList.split(/\r?\n/).find((line) => line && !line.startsWith("#")) || "";
            if (/^file:/i.test(url)) { showToast("That drop was a link to a local file — drag the file itself from your file manager instead.", "error", 6000); return; }
            if (!/^https?:/i.test(url)) return;
            try {
                showToast("Downloading dropped image…", "progress", 0);
                const res = await fetch(url, { mode: "cors" });
                if (!res.ok) throw new Error("HTTP " + res.status);
                const blob = await res.blob();
                const rawName = (url.split("/").pop() || "").split("?")[0];
                let name = rawName;
                try { name = decodeURIComponent(rawName); } catch (_) { /* malformed %-escape: keep the raw text */ }
                name = cleanText(name, "dropped-image");
                if (!/^image\//.test(blob.type || "") && !isAsepriteFile({ name })) throw new Error("The link does not point to an image.");
                await importAll([new File([blob], name, { type: blob.type })]);
            } catch (err) {
                WARN("image link drop failed", err);
                showToast("Couldn't download that image link (the site may block cross-origin requests). Save the image and drop the file instead.", "error", 7000);
            }
        });
    }

    let panel = null, panelBody = null, fab = null, statusMsg = "";
    let toastEl = null, toastTimer = null, toastId = 0, statusToastId = 0;

    function showToast(message, kind = "info", ms = 3500) {
        if (!toastEl) {
            toastEl = document.createElement("div");
            toastEl.className = "rtpl-toast";
            document.body.appendChild(toastEl);
        }
        const id = ++toastId;
        clearTimeout(toastTimer);
        toastEl.textContent = message;
        toastEl.className = "rtpl-toast rtpl-toast-" + kind + " rtpl-toast-on" + (uiTheme === "light" ? " rtpl-light" : "");
        if (ms > 0) toastTimer = setTimeout(() => { if (id === toastId) toastEl?.classList.remove("rtpl-toast-on"); }, ms);
        return id;
    }

    // The app keeps this script alive on pages without a map: the panel and
    // the toast step aside there and come back with the map (audit B-83).
    function setOffMap(off) {
        panel?.classList.toggle("rtpl-offmap", off);
        if (off) {
            pointerOnOverlayUi = false;
            clearTimeout(toastTimer);
            toastEl?.classList.remove("rtpl-toast-on");
        }
    }

    function hideToast(id) {
        if (id !== toastId) return;
        clearTimeout(toastTimer);
        toastEl?.classList.remove("rtpl-toast-on");
    }

    function setStatus(msg, kind = "info", ms = 3500) {
        statusMsg = msg || "";
        if (statusToastId) hideToast(statusToastId);
        statusToastId = statusMsg ? showToast(statusMsg, kind, ms) : 0;
    }

    function announceUpdate() {
        const previous = lastSeenVersion;
        lastSeenVersion = SCRIPT_VERSION;
        saveSettings();
        if (previous && previous !== SCRIPT_VERSION) showToast(`openplace Template Overlay updated to v${SCRIPT_VERSION}.`, "success", 5000);
    }

    function showWalkthrough(restart = false) {
        if (walkthroughSeen && !restart) return;
        document.querySelector(".rtpl-walk-root")?.remove();
        const steps = [
            { title: "Welcome to openplace Template Overlay", text: "This overlay keeps reference images on the map while you paint. It works independently from openplace, and its position, minimized state, and settings are remembered after a refresh." },
            { title: "Add an image", text: "Select Add image to open the editor. You can also drag and drop an image directly onto the map to start a template at that map location. If you have a pixel selected, importing through the editor uses that pixel as the image’s top-left corner." },
            { title: "Use the editor", text: "In the editor, import an image with the button, drag and drop an image onto the editor, or paste an image from your clipboard. Adjust its palette, resize it, rotate or flip it, then choose whether to add a new template or replace the source of the template you opened." },
            { title: "Move the interface", text: "Drag the overlay by its header to place it anywhere on screen. When it is minimized, hold Ctrl while dragging the small button on desktop; on touch devices, touch-drag it. Both positions are saved automatically." },
            { title: "Position and lock templates", text: "Templates are unlocked while you position them. Drag them or use their handles to resize. Lock the template once it is aligned: locking prevents accidental edits and enables sharing, color counts, selected color mode, Difference only, and Easy Paint." },
            { title: "Share with a code", text: "Only locked templates can create a share code. Share the code with someone else; they choose Import code, enter it, review the larger preview, and import the same image at the same map location. Imported shared templates stay locked." },
            { title: "Keyboard controls", text: "Use W, A, S, and D or the arrow keys to pan the map; hold two directions to move diagonally. While the Templates panel is open (or the pointer is on its button), press 1 through 9 to teleport to the first through ninth active templates, and - to lower or + to raise the selected template's opacity by 5%; otherwise these keys zoom the map. These keys do not run while you are typing in a field or using the editor." },
            { title: "Settings and painting help", text: "Settings contains display options, map scaling, Performance mode, and backup export/import. Easy Paint only paints matching pixels, while Difference only shows missing and incorrect pixels. Refresh the page after painting before relying on Easy Paint or Difference only results." }
        ];
        let step = 0;
        const root = document.createElement("div");
        root.className = "rtpl-walk-root" + (uiTheme === "light" ? " rtpl-light" : "");
        Object.assign(root.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "grid", placeItems: "center", padding: "16px", background: "rgba(0,0,0,.62)", color: "#eef3f8", font: "13px system-ui,sans-serif" });
        const box = document.createElement("div");
        Object.assign(box.style, { width: "min(440px,100%)", boxSizing: "border-box", padding: "22px", border: "1px solid #344150", borderRadius: "14px", background: "#10161c", boxShadow: "0 18px 48px #0009" });
        const finish = () => { walkthroughSeen = true; saveSettings(); root.remove(); };
        const render = () => {
            const current = steps[step];
            box.innerHTML = `<div style="color:#8fb8ff;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Step ${step + 1} of ${steps.length}</div><h2 style="margin:8px 0 10px;font-size:18px">${current.title}</h2><p style="margin:0;color:#c5cfda;line-height:1.55">${current.text}</p><div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:22px"><button class="rtpl-walk-back" style="padding:7px 10px;border:1px solid #3a4757;border-radius:7px;background:transparent;color:#cbd6e2;cursor:pointer">${step ? "Back" : "Skip"}</button><button class="rtpl-walk-next" style="padding:7px 14px;border:1px solid #3a86ff;border-radius:7px;background:#3a86ff;color:#fff;cursor:pointer">${step === steps.length - 1 ? "Finish" : "Next"}</button></div>`;
            box.querySelector(".rtpl-walk-back").addEventListener("click", () => { if (!step) finish(); else { step--; render(); } });
            box.querySelector(".rtpl-walk-next").addEventListener("click", () => { if (step === steps.length - 1) finish(); else { step++; render(); } });
        };
        root.appendChild(box);
        document.body.appendChild(root);
        render();
    }

    let changelogRoot = null;

    function showChangelog() {
        changelogRoot?.remove();
        const light = uiTheme === "light";
        const root = document.createElement("div");
        Object.assign(root.style, { position: "fixed", inset: "0", zIndex: "2147483647", display: "grid", placeItems: "center", padding: "16px", background: "rgba(0,0,0,.62)", font: "13px system-ui,sans-serif" });
        const box = document.createElement("div");
        Object.assign(box.style, { width: "min(480px,100%)", maxHeight: "min(680px,calc(100dvh - 32px))", boxSizing: "border-box", overflow: "auto", padding: "18px", border: `1px solid ${light ? "#c4d0dd" : "#344150"}`, borderRadius: "14px", background: light ? "#f8fbff" : "#10161c", color: light ? "#000" : "#eef3f8", boxShadow: "0 18px 48px #0009" });
        const entries = CHANGELOG.map(({ version, changes }) => `<section style="padding:12px 0;border-bottom:1px solid ${light ? "#d7e1eb" : "#29333e"}"><h2 style="margin:0 0 7px;font-size:15px">v${version}</h2>${changes.map(([type, text]) => `<div style="margin:4px 0"><strong>${escapeHtml(type)}:</strong> ${escapeHtml(text)}</div>`).join("")}</section>`).join("");
        box.innerHTML = `<div style="position:sticky;top:-18px;display:flex;align-items:center;justify-content:space-between;margin:-18px -18px 10px;padding:18px;background:${light ? "#eef4fa" : "#151c24"};border-bottom:1px solid ${light ? "#c4d0dd" : "#29333e"}"><strong style="font-size:16px">Changelog</strong><button class="rtpl-changelog-close" style="border:0;background:transparent;color:${light ? "#000" : "#fff"};font-size:18px;cursor:pointer">✕</button></div>${entries}`;
        root.appendChild(box);
        root.addEventListener("click", (e) => { if (e.target === root) root.remove(); });
        box.querySelector(".rtpl-changelog-close").addEventListener("click", () => root.remove());
        document.body.appendChild(root);
        changelogRoot = root;
    }
    function buildUI() {
        injectStyles();

        fab = document.createElement("button");
        fab.className = "rtpl-fab";
        fab.title = "Templates. Ctrl-drag to move; touch-drag on mobile.";
        fab.innerHTML = "🖼️";
        fab.addEventListener("click", () => {
            if (fab.dataset.dragged) { delete fab.dataset.dragged; return; }
            panelOpen = panel.classList.contains("rtpl-hidden");
            panel.classList.toggle("rtpl-hidden", !panelOpen);
            if (panelOpen) clampPanelIntoView();
            saveSettings();
        });
        document.body.appendChild(fab);
        if (fabPosition) { setFloatingPosition(fab, fabPosition); clampFabIntoView(); }
        makeFabDraggable();
        // Embedded: the host frontend has its own toolbar launcher, so hide
        // the tool's floating button entirely.
        if (EMBEDDED) fab.style.display = "none";

        panel = document.createElement("div");
        panel.className = "rtpl-panel" + (panelOpen ? "" : " rtpl-hidden");
        panel.innerHTML = `
            <div class="rtpl-top">
                <div class="rtpl-head">
                    <span>Templates</span>
                    <div class="rtpl-head-actions"><button class="rtpl-help" title="Show walkthrough" aria-label="Show walkthrough">?</button><button class="rtpl-changelog" title="Open changelog" aria-label="Open changelog">≡</button><button class="rtpl-theme" title="Use light theme" aria-label="Use light theme">☀</button><button class="rtpl-x" title="Close">✕</button></div>
                </div>
                <div class="rtpl-account" style="display:none"></div>
            </div>
            <div class="rtpl-actions rtpl-actions-row">
                <button class="rtpl-add rtpl-addimg">Add image</button>
                <button class="rtpl-add rtpl-openeditor">Image editor</button>
                <button class="rtpl-add rtpl-importcode">Import code</button>
                <input type="file" accept="image/*,.ase,.aseprite" multiple class="rtpl-file" hidden>
            </div>
            ${EMBEDDED ? "" : `
            <div class="rtpl-actions rtpl-tp">
                <input type="text" class="rtpl-tp-input" placeholder="Jump to tX tY X Y">
                <div class="rtpl-tp-btns">
                    <button class="rtpl-toggle rtpl-tp-go" title="Go to coordinates">Go</button>
                    <button class="rtpl-toggle rtpl-tp-pick" title="Put the last selected map pixel coordinates in the jump field and copy them">Copy coordinates</button>
                </div>
            </div>`}
            <div class="rtpl-tpl">
                <div class="rtpl-tpl-head"><button class="rtpl-tpl-caret">▾</button> Templates</div>
                <div class="rtpl-tpl-body">
                    <div class="rtpl-hint">Drop an image anywhere to add it. Drag a template to move it, or use its handles to resize.</div>
                    <div class="rtpl-list"></div>
                </div>
            </div>
            <div class="rtpl-dl rtpl-dl-collapsed">
                <div class="rtpl-dl-head"><button class="rtpl-dl-caret">▸</button> Download map area</div>
                <div class="rtpl-dl-body">
                    <label class="rtpl-dlout"><input type="checkbox" class="rtpl-dl-outline" checked> Show selection outline</label>
                    <div class="rtpl-row3">
                        <button class="rtpl-toggle rtpl-pick1">Pick corner 1</button>
                        <button class="rtpl-toggle rtpl-pick2">Pick corner 2</button>
                    </div>
                    <div class="rtpl-row3">
                        <label class="rtpl-num">C1 tile X<input type="number" class="rtpl-c1tx" min="0" max="2047"></label>
                        <label class="rtpl-num">C1 tile Y<input type="number" class="rtpl-c1ty" min="0" max="2047"></label>
                        <label class="rtpl-num">C1 px X<input type="number" class="rtpl-c1px" min="${PX_BASE}" max="${PX_MAX}"></label>
                        <label class="rtpl-num">C1 px Y<input type="number" class="rtpl-c1py" min="${PX_BASE}" max="${PX_MAX}"></label>
                    </div>
                    <div class="rtpl-row3">
                        <label class="rtpl-num">C2 tile X<input type="number" class="rtpl-c2tx" min="0" max="2047"></label>
                        <label class="rtpl-num">C2 tile Y<input type="number" class="rtpl-c2ty" min="0" max="2047"></label>
                        <label class="rtpl-num">C2 px X<input type="number" class="rtpl-c2px" min="${PX_BASE}" max="${PX_MAX}"></label>
                        <label class="rtpl-num">C2 px Y<input type="number" class="rtpl-c2py" min="${PX_BASE}" max="${PX_MAX}"></label>
                    </div>
                    <button class="rtpl-add rtpl-dl-go">Download PNG</button>
                </div>
            </div>
            <div class="rtpl-settings rtpl-settings-collapsed">
                <div class="rtpl-settings-head"><button class="rtpl-settings-caret">▸</button> Settings</div>
                <div class="rtpl-globaltoggles">
                    <label title="At close map zoom levels, draw each locked template pixel as a small centered dot."><input type="checkbox" class="rtpl-g-shrink"> Small pixels</label>
                    <label title="Reduces automatic comparison work to help slower devices. Enabled by default on mobile."><input type="checkbox" class="rtpl-g-performance"> Performance mode</label>
                    <label title="Show only the most recently selected openplace palette color on locked templates."><input type="checkbox" class="rtpl-g-selectedcolor"> Selected color mode</label>
                    <label><input type="checkbox" class="rtpl-g-easy"> Easy paint <span class="rtpl-info" tabindex="0" title="${EMBEDDED ? "While on, a stroke selects only the template pixels of your selected colour." : "Only paint pixels that match the template's colour here; everything else stays as-is. Already-correct pixels are skipped too. Refresh the page after painting to see the proper changes."}">?</span></label>
                    <label title="For visible templates, show only missing pixels in yellow and incorrect pixels in red. Correct pixels are transparent."><input type="checkbox" class="rtpl-g-err"> Difference only</label>
                    <label><input type="checkbox" class="rtpl-g-hidedone"> Hide completed colors</label>
                    <div class="rtpl-g-cmrow">Outline:
                        <button class="rtpl-toggle rtpl-g-outline"></button>
                    </div>
                    <div class="rtpl-g-cmrow">Map resize sampling <select class="rtpl-g-scale"></select></div>
                    <div class="rtpl-g-cmrow" title="The color list's 📍 button works while at most this many pixels of the color are missing. Click steps through the missing pixels from the top-left; Shift+click steps back; Ctrl+click, Alt+click or Cmd+click restarts.">📍 limit
                        <input type="number" class="rtpl-g-tpcap" min="1" max="1000" step="10">
                        <span class="rtpl-muted">missing px max</span>
                    </div>
                    ${EMBEDDED ? "" : `
                    <div class="rtpl-g-cmrow"><button class="rtpl-toggle rtpl-ruler" title="Measure the pixel distance between two map clicks">Ruler</button></div>
                    <div class="rtpl-g-cmrow">WASD pan step
                        <input type="number" class="rtpl-g-panstep" min="1" max="5000" step="10">
                        <span class="rtpl-muted">px / press</span>
                    </div>`}
                    <div class="rtpl-backup"><button class="rtpl-toggle rtpl-backup-export">Export backup</button><button class="rtpl-toggle rtpl-backup-import">Import backup</button><input type="file" accept="application/json,.json" class="rtpl-backup-file" hidden></div>
                </div>
            </div>
        `;
        document.body.appendChild(panel);
        for (const el of [panel, fab]) {
            el.addEventListener("pointerenter", () => { pointerOnOverlayUi = true; });
            el.addEventListener("pointerleave", () => { pointerOnOverlayUi = false; });
        }
        if (panelPosition) setFloatingPosition(panel, panelPosition);
        if (panelOpen) requestAnimationFrame(clampPanelIntoView);
        panelBody = panel.querySelector(".rtpl-list");
        accountBarEl = panel.querySelector(".rtpl-account");
        updateAccountBar();
        applyTheme();

        panel.querySelector(".rtpl-x").addEventListener("click", () => { panelOpen = false; panel.classList.add("rtpl-hidden"); saveSettings(); });
        panel.querySelector(".rtpl-help").addEventListener("click", () => showWalkthrough(true));
        panel.querySelector(".rtpl-changelog").addEventListener("click", showChangelog);
        panel.querySelector(".rtpl-theme").addEventListener("click", () => setTheme(uiTheme === "light" ? "dark" : "light"));

        if (EMBEDDED) {
            // Toolbar launcher in the host frontend toggles the panel.
            pageWin.addEventListener("openplace:templates-toggle", () => {
                panelOpen = panel.classList.contains("rtpl-hidden");
                panel.classList.toggle("rtpl-hidden", !panelOpen);
                if (panelOpen) clampPanelIntoView();
                saveSettings();
            });
            // Host eyedropper: the colour a visible template shows at a world
            // pixel ([r,g,b] or null). Topmost template wins; transparent
            // template pixels fall through to the one below.
            pageWin.__openplaceTemplateColorAt = async (gx, gy) => {
                for (const t of templates) {
                    if (!t.visible || t.archived || !(t.opacity > 0) || t._mode === "hidden") continue;
                    const lx = Math.floor(unwrapHorizontalNear(gx, t.gx + t.w / 2) - t.gx);
                    const ly = Math.floor(gy - t.gy);
                    if (lx < 0 || ly < 0 || lx >= t.w || ly >= t.h) continue;
                    try {
                        const grid = await buildGridCanvas(t);
                        if (lx >= grid.width || ly >= grid.height) continue;
                        const px = grid.getContext("2d", { willReadFrequently: true }).getImageData(lx, ly, 1, 1).data;
                        if (px[3] < 128) continue;
                        return [px[0], px[1], px[2]];
                    } catch (_) { /* grid unavailable — fall through */ }
                }
                return null;
            };

            // Event notifications can hand the player a template share code —
            // open the import dialog prefilled (preview first, then import).
            pageWin.addEventListener("openplace:template-import", (event) => {
                const code = String(event?.detail?.code || "").trim();
                if (!/^[A-Za-z0-9]{10}$/.test(code)) return;
                panelOpen = true;
                panel.classList.remove("rtpl-hidden");
                clampPanelIntoView();
                saveSettings();
                showImportShareDialog(code);
            });
            // The host app owns the theme (data-theme on <html>) — follow it
            // live and hide the tool's own theme toggle.
            panel.querySelector(".rtpl-theme").style.display = "none";
            const syncHostTheme = () => setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
            new MutationObserver(syncHostTheme)
                .observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
            syncHostTheme();
        }

        const settings = panel.querySelector(".rtpl-settings");
        panel.querySelector(".rtpl-settings-head").addEventListener("click", () => {
            const collapsed = settings.classList.toggle("rtpl-settings-collapsed");
            panel.querySelector(".rtpl-settings-caret").textContent = collapsed ? "▸" : "▾";
        });

        const tplSec = panel.querySelector(".rtpl-tpl");
        panel.querySelector(".rtpl-tpl-head").addEventListener("click", () => {
            const collapsed = tplSec.classList.toggle("rtpl-tpl-collapsed");
            panel.querySelector(".rtpl-tpl-caret").textContent = collapsed ? "▸" : "▾";
        });
        const fileInput = panel.querySelector(".rtpl-file");
        panel.querySelector(".rtpl-addimg").addEventListener("click", () => fileInput.click());
        panel.querySelector(".rtpl-openeditor").addEventListener("click", () => openEditor());
        panel.querySelector(".rtpl-importcode").addEventListener("click", showImportShareDialog);
        const backupInput = panel.querySelector(".rtpl-backup-file");
        panel.querySelector(".rtpl-backup-export").addEventListener("click", downloadBackup);
        panel.querySelector(".rtpl-backup-import").addEventListener("click", () => backupInput.click());
        backupInput.addEventListener("change", async () => {
            const file = backupInput.files[0];
            if (file) {
                try { await importBackup(file); }
                catch (e) { showToast(e?.message || "Could not import that backup.", "error", 7000); }
            }
            backupInput.value = "";
        });

        // Embedded: the host app's search field handles coordinate jumps, so
        // the whole teleport row is omitted from the panel.
        const tpInput = panel.querySelector(".rtpl-tp-input");
        if (tpInput) {
            const doTeleport = () => { if (teleportTo(tpInput.value)) tpInput.blur(); };
            panel.querySelector(".rtpl-tp-go").addEventListener("click", doTeleport);
            tpInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doTeleport(); } });

            panel.querySelector(".rtpl-tp-pick").addEventListener("click", async () => {
                if (!lastPixel) { setStatus("Click a pixel on the map first.", "error"); return; }
                const { tx, ty, px, py } = gpToTilePixel(lastPixel.gx, lastPixel.gy);
                const s = coordString(tx, ty, px, py);
                tpInput.value = s;
                const ok = await copyToClipboard(s);
                setStatus(ok ? `Copied: ${s}` : s, "info", 2500);
            });
        }
        fileInput.addEventListener("change", async (e) => {
            const placement = lastPixel ? [gpxToLng(lastPixel.gx), gpyToLat(lastPixel.gy)] : null;
            for (const f of e.target.files) await createTemplateFromFile(f, placement);
            fileInput.value = "";
        });
        const shrinkCb = panel.querySelector(".rtpl-g-shrink");
        const performanceCb = panel.querySelector(".rtpl-g-performance");
        const selectedColorCb = panel.querySelector(".rtpl-g-selectedcolor");
        const easyCb = panel.querySelector(".rtpl-g-easy");
        const errCb = panel.querySelector(".rtpl-g-err");
        const hideDoneCb = panel.querySelector(".rtpl-g-hidedone");
        const outlineBtn = panel.querySelector(".rtpl-g-outline");
        const rulerBtn = panel.querySelector(".rtpl-ruler");
        shrinkCb.checked = gShrink;
        performanceCb.checked = performanceMode;
        selectedColorCb.checked = gSelectedColorMode;
        easyCb.checked = gEasyPaint;
        errCb.checked = errorMode;
        hideDoneCb.checked = gHideCompleted;
        const setOutlineLabel = () => { outlineBtn.textContent = `${OUTLINE_LABELS[gOutlineMode]}`; };
        setOutlineLabel();
        // Embedded: the host app's measure tool covers the ruler — no button.
        if (rulerBtn) {
            updateRulerControl();
            rulerBtn.addEventListener("click", toggleRuler);
        }
        shrinkCb.addEventListener("change", async (e) => {
            gShrink = e.target.checked; saveSettings();
            await applyGlobalDisplayChange();
        });
        performanceCb.addEventListener("change", (e) => {
            performanceMode = e.target.checked;
            saveSettings();
            if (!performanceMode) autoAnalyzeTick();
            showToast(performanceMode ? "Performance mode enabled." : "Performance mode disabled.", "success");
        });
        selectedColorCb.addEventListener("change", (e) => {
            if (e.target.checked && selectedPaintColor == null) {
                e.target.checked = false;
                showToast("Select a color in the openplace palette first.", "info");
                return;
            }
            gSelectedColorMode = e.target.checked;
            saveSettings();
            updateSelectedColorTemplates();
        });
        const setEasyPaint = (on) => {
            gEasyPaint = !!on; easyCb.checked = gEasyPaint; saveSettings();
            if (gEasyPaint) autoAnalyzeTick();
            if (!EMBEDDED) return;
            try { pageWin.dispatchEvent(new (pageWin.CustomEvent || CustomEvent)("openplace:easy-paint", { detail: { enabled: gEasyPaint } })); } catch (e) {}
        };
        easyCb.addEventListener("change", (e) => setEasyPaint(e.target.checked));
        if (EMBEDDED) {
            // Host paint tools: with Easy paint on the host queues only the
            // pixels where a template wants the selected colour (targetAt:
            // { inBounds, target, correct } for a world pixel). The host has
            // its own Easy paint button: it sets the mode with the
            // "openplace:easy-paint-set" event and hears every change through
            // "openplace:easy-paint".
            pageWin.__openplaceEasyPaint = Object.freeze({
                enabled: () => gEasyPaint,
                targetAt: (gx, gy) => templateTargetAt(gx, gy),
            });
            pageWin.addEventListener("openplace:easy-paint-set", (e) => setEasyPaint(!!e?.detail?.enabled));
            setEasyPaint(gEasyPaint);
        }
        errCb.addEventListener("change", (e) => setErrorMode(e.target.checked));
        hideDoneCb.addEventListener("change", (e) => {
            gHideCompleted = e.target.checked; saveSettings();

            for (const t of templates) applyAnalysisToCard(t, cardOf(t));
        });
        outlineBtn.addEventListener("click", async () => {
            gOutlineMode = OUTLINE_MODES[(OUTLINE_MODES.indexOf(gOutlineMode) + 1) % OUTLINE_MODES.length];
            setOutlineLabel(); saveSettings();
            await applyGlobalDisplayChange();
        });
        const mapScale = panel.querySelector(".rtpl-g-scale");
        mapScale.innerHTML = SCALE_ALGORITHMS.map(([v, label]) => `<option value="${v}">${label}</option>`).join("");
        mapScale.value = gMapScaleAlgorithm;
        mapScale.addEventListener("change", async () => {
            gMapScaleAlgorithm = mapScale.value; saveSettings();
            for (const t of templates) resetTemplateCaches(t);
            showToast(`Map resize sampling: ${mapScale.selectedOptions[0].textContent}`, "success");
            await applyGlobalDisplayChange();
        });
        const tpCapIn = panel.querySelector(".rtpl-g-tpcap");
        tpCapIn.value = gTeleportCap;
        tpCapIn.addEventListener("change", (e) => {
            const v = parseInt(e.target.value);
            if (v > 0) {
                gTeleportCap = clamp(v, 1, 1000);
                saveSettings();
                for (const t of templates) applyAnalysisToCard(t, cardOf(t));
            }
            tpCapIn.value = gTeleportCap;
        });
        const panstepIn = panel.querySelector(".rtpl-g-panstep");
        if (panstepIn) {
            panstepIn.value = gPanStep;
            panstepIn.addEventListener("change", (e) => {
                const v = parseInt(e.target.value);
                if (v > 0) { gPanStep = clamp(v, 1, 5000); panstepIn.value = gPanStep; saveSettings(); }
                else panstepIn.value = gPanStep;
            });
        }

        wireDownloadTool();
        makeDraggable(panel, panel.querySelector(".rtpl-head"), () => { clampPanelIntoView(); panelPosition = floatingPosition(panel); saveSettings(); });
        let viewportClampQueued = false;
        window.addEventListener("resize", () => {
            if (viewportClampQueued) return;
            viewportClampQueued = true;
            requestAnimationFrame(() => {
                viewportClampQueued = false;
                clampFabIntoView();
                if (!panel.classList.contains("rtpl-hidden")) clampPanelIntoView();
            });
        });
    }

    async function applyGlobalDisplayChange() {
        for (const t of templates) await queueTemplateRender(t);
        refreshViewportTemplateRenders();
    }

    async function setErrorMode(on) {
        errorMode = on; saveSettings();
        if (!on) for (const t of templates) if (t._analysis) t._analysis.errorCanvas = null;
        if (on) {
            const pending = templates.filter((t) => templateCanBackgroundWork(t) && !t._analysis?.errorCanvas);
            for (let index = 0; index < pending.length; index++) {
                setStatus(`Comparing template ${index + 1} of ${pending.length}…`, "progress", 0);
                try { await analyzeTemplate(pending[index]); } catch (e) { WARN("analysis failed", e); }
            }
            if (pending.length) setStatus(`Compared ${pending.length} template${pending.length === 1 ? "" : "s"}.`, "success", 2500);
        }
        for (const t of templates) await queueTemplateRender(t);
        renderPanel();
    }

    let pickMode = 0;

    function dlSetCorner(n, gx, gy) {
        const { tx, ty, px, py } = gpToTilePixel(gx, gy);
        panel.querySelector(`.rtpl-c${n}tx`).value = tx;
        panel.querySelector(`.rtpl-c${n}ty`).value = ty;
        panel.querySelector(`.rtpl-c${n}px`).value = px;
        panel.querySelector(`.rtpl-c${n}py`).value = py;
        refreshDlOutline();
    }

    function dlReadCorner(n) {
        const v = (cls) => parseInt(panel.querySelector(`.rtpl-c${n}${cls}`).value);
        const tx = v("tx"), ty = v("ty"), px = v("px"), py = v("py");
        if ([tx, ty, px, py].some((x) => Number.isNaN(x))) return null;
        return [clamp(tx, 0, TILE_COUNT - 1) * TILE_SIZE + clamp(px, PX_BASE, PX_MAX) - PX_BASE, clamp(ty, 0, TILE_COUNT - 1) * TILE_SIZE + clamp(py, PX_BASE, PX_MAX) - PX_BASE];
    }

    function downloadSelection(c1, c2) {
        let x1 = c1[0], x2 = c2[0];
        if (Math.abs(x2 - x1) > WORLD_PIXELS / 2) {
            if (x1 < x2) x1 += WORLD_PIXELS;
            else x2 += WORLD_PIXELS;
        }
        const minX = Math.min(x1, x2), minY = Math.min(c1[1], c2[1]);
        const maxX = Math.max(x1, x2), maxY = Math.max(c1[1], c2[1]);
        return { minX, minY, maxX, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
    }
    function refreshDlOutline() {
        dlC1 = dlReadCorner(1);
        dlC2 = dlReadCorner(2);
        updateOverlay();
    }

    let downloadToastId = 0;
    const dlStatus = (m, kind = "info", ms = 3500) => {
        if (downloadToastId) hideToast(downloadToastId);
        downloadToastId = m ? showToast(m, kind, ms) : 0;
    };

    function wireDownloadTool() {
        const setPick = (n) => {
            pickMode = pickMode === n ? 0 : n;
            panel.querySelector(".rtpl-pick1").classList.toggle("rtpl-active", pickMode === 1);
            panel.querySelector(".rtpl-pick2").classList.toggle("rtpl-active", pickMode === 2);
            dlStatus(pickMode ? `Click a pixel on the map to set corner ${pickMode}.` : "");
        };
        panel.querySelector(".rtpl-pick1").addEventListener("click", () => setPick(1));
        panel.querySelector(".rtpl-pick2").addEventListener("click", () => setPick(2));
        panel.querySelector(".rtpl-dl-go").addEventListener("click", downloadArea);

        for (const cls of ["c1tx", "c1ty", "c1px", "c1py", "c2tx", "c2ty", "c2px", "c2py"]) {
            const input = panel.querySelector(`.rtpl-${cls}`);
            const isPixel = cls.endsWith("px") || cls.endsWith("py");
            input.addEventListener("input", () => {
                const value = Number(input.value);
                if (Number.isFinite(value)) input.value = clamp(Math.trunc(value), isPixel ? PX_BASE : 0, isPixel ? PX_MAX : TILE_COUNT - 1);
                refreshDlOutline();
            });
        }
        const outlineCb = panel.querySelector(".rtpl-dl-outline");
        outlineCb.checked = dlOutline;
        outlineCb.addEventListener("change", (e) => { dlOutline = e.target.checked; saveSettings(); updateOverlay(); });

        const dl = panel.querySelector(".rtpl-dl");
        panel.querySelector(".rtpl-dl-head").addEventListener("click", () => {
            const collapsed = dl.classList.toggle("rtpl-dl-collapsed");
            panel.querySelector(".rtpl-dl-caret").textContent = collapsed ? "▸" : "▾";
        });
    }

    function updateRulerControl() {
        const button = panel?.querySelector(".rtpl-ruler");
        if (!button) return;
        button.textContent = rulerMode ? "Cancel ruler" : rulerStart ? "New measure" : "Ruler";
        button.classList.toggle("rtpl-active", rulerMode);
    }

    function toggleRuler() {
        rulerMode = !rulerMode;
        rulerStart = null;
        rulerEnd = null;
        updateRulerControl();
        updateOverlay();
        if (rulerMode) showToast("Ruler: click two map pixels to measure the distance.", "info", 4000);
    }
    function attachPickHandler() {
        map.on("click", (e) => {
            const gx = Math.floor(lngToGpx(e.lngLat.lng));
            const gy = Math.floor(latToGpy(e.lngLat.lat));
            onPixelClick(gx, gy);
        });
        attachFavoriteMarkerHandler();
    }

    // The beta frontend draws favourite locations as ".favorite-marker" star
    // buttons over the map (MapLibre Marker, default centre anchor). A click
    // on a star never reaches the canvas (it even stops propagation), so map
    // "click" never fires, while the app itself selects the star's pixel.
    // Mirror that here so "Copy coordinates" and "Use selected pixel" see
    // the star, not the previous map click.
    const FAVORITE_PIN_SELECTOR = ".favorite-marker";
    const favoriteHookedContainers = new WeakSet();
    function attachFavoriteMarkerHandler() {
        const container = map.getContainer?.();
        if (!container || favoriteHookedContainers.has(container)) return;
        favoriteHookedContainers.add(container);
        container.addEventListener("click", (e) => {
            const pin = e.target instanceof Element ? e.target.closest(FAVORITE_PIN_SELECTOR) : null;
            if (!pin || !map || map.getContainer() !== container) return;
            const gp = favoritePinPixel(pin);
            if (gp) onPixelClick(gp.gx, gp.gy);
        }, true);
    }

    /** Global pixel of a favourite pin: the favourite's own coordinates when
     *  /me lists it (exact at any zoom), else the pin's anchor unprojected. */
    function favoritePinPixel(pin) {
        try {
            const rect = pin.getBoundingClientRect();
            const mapRect = map.getContainer().getBoundingClientRect();
            // Centre anchor: the star's middle sits on the location.
            const anchor = [rect.left + rect.width / 2 - mapRect.left, rect.top + rect.height / 2 - mapRect.top];
            const est = map.unproject(anchor);
            let best = null, bestDist = 6; // screen px; a pin sits within a pixel of its location
            for (const fav of favoriteLocations) {
                if (!Number.isFinite(fav?.latitude) || !Number.isFinite(fav?.longitude)) continue;
                // Compare on the world copy the pin is drawn on.
                let lng = fav.longitude;
                while (lng - est.lng > 180) lng -= 360;
                while (lng - est.lng < -180) lng += 360;
                const p = map.project([lng, fav.latitude]);
                const d = Math.hypot(p.x - anchor[0], p.y - anchor[1]);
                if (d < bestDist) { bestDist = d; best = fav; }
            }
            // Unknown pin (favourite added since the last /me): use the
            // estimate now and refresh the profile for next time.
            if (!best) queueAccountRefresh(0);
            const lng = best ? best.longitude : est.lng, lat = best ? best.latitude : est.lat;
            return { gx: wrapHorizontal(Math.floor(lngToGpx(lng))), gy: clamp(Math.floor(latToGpy(lat)), 0, WORLD_PIXELS - 1) };
        } catch (e) { return null; }
    }

    /** A map pixel was selected (canvas click or favourite pin). */
    function onPixelClick(gx, gy) {
        lastPixel = { gx, gy };
        queueAccountRefresh();
        if (rulerMode) {
            if (!rulerStart) {
                rulerStart = [gx, gy];
                showToast("Ruler start set. Click the second pixel.", "info", 3500);
            } else {
                rulerEnd = [gx, gy];
                rulerMode = false;
                showToast("Ruler measurement ready.", "success", 2500);
            }
            updateRulerControl();
            updateOverlay();
            return;
        }
        if (!pickMode) return;
        dlSetCorner(pickMode, gx, gy);
        dlStatus(`Corner ${pickMode} set to tile ${Math.floor(gx / TILE_SIZE)},${Math.floor(gy / TILE_SIZE)}.`);
        pickMode = 0;
        panel.querySelector(".rtpl-pick1").classList.remove("rtpl-active");
        panel.querySelector(".rtpl-pick2").classList.remove("rtpl-active");
    }

    const keyboardPanKeys = new Set();
    const keyboardPanCodes = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"]);
    let keyboardPanFrame = 0, keyboardPanAt = 0;

    // The template hotkeys (+, -, 1–9) act only while the Templates panel is
    // open or the pointer is on it or on the templates button: otherwise the
    // keys belong to the map (keyboard zoom) — audit B-78.
    let pointerOnOverlayUi = false;
    const panelShown = () => !!panel && !panel.classList.contains("rtpl-hidden") && !panel.classList.contains("rtpl-offmap");
    const templateHotkeysActive = () => pointerOnOverlayUi || panelShown();
    const overlayModalOpen = () => [...document.querySelectorAll(".rtpl-share-dialog, .rtpl-walk-root")].some((el) => el.style.display !== "none");

    function keyboardPanBlocked() {
        if (!map || (editor && !editor.classList.contains("rtpl-hidden")) || overlayModalOpen()) return true;
        const el = document.activeElement;
        return !!(el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable));
    }

    function stopKeyboardPan() {
        keyboardPanKeys.clear();
        if (keyboardPanFrame) cancelAnimationFrame(keyboardPanFrame);
        keyboardPanFrame = 0;
        keyboardPanAt = 0;
    }

    function runKeyboardPan(now) {
        if (!keyboardPanKeys.size || keyboardPanBlocked()) { stopKeyboardPan(); return; }
        const elapsed = Math.min(50, now - keyboardPanAt || 16.67);
        keyboardPanAt = now;
        const dx = (keyboardPanKeys.has("KeyD") || keyboardPanKeys.has("ArrowRight") ? 1 : 0) - (keyboardPanKeys.has("KeyA") || keyboardPanKeys.has("ArrowLeft") ? 1 : 0);
        const dy = (keyboardPanKeys.has("KeyS") || keyboardPanKeys.has("ArrowDown") ? 1 : 0) - (keyboardPanKeys.has("KeyW") || keyboardPanKeys.has("ArrowUp") ? 1 : 0);
        const length = Math.hypot(dx, dy);
        if (length) {
            const distance = Math.min(36, gPanStep * 18 * elapsed / 1000);
            map.panBy([dx / length * distance, dy / length * distance], { duration: 0 });
        }
        keyboardPanFrame = requestAnimationFrame(runKeyboardPan);
    }

    function adjustSelectedOpacity(delta) {
        const t = selected();
        if (!t || t.archived) return;
        t.opacity = clamp(Math.round((t.opacity + delta) * 20) / 20, 0, 1);
        setTemplateOpacity(t);
        const slider = cardOf(t)?.querySelector(".rtpl-opacity");
        if (slider) slider.value = t.opacity;
        storeSet();
    }
    function attachKeyboardPan() {
        window.addEventListener("keydown", (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey || keyboardPanBlocked()) return;
            if (["Minus", "NumpadSubtract", "Equal", "NumpadAdd"].includes(e.code)) {
                // Without a selected template the keys belong to the map
                // (keyboard zoom) — audit BUG-57.
                const current = selected();
                if (!current || current.archived || !templateHotkeysActive()) return;
                e.preventDefault();
                e.stopPropagation();
                adjustSelectedOpacity(["Minus", "NumpadSubtract"].includes(e.code) ? -0.05 : 0.05);
                return;
            }
            const hotkey = /^Digit([1-9])$/.exec(e.code) || /^Numpad([1-9])$/.exec(e.code);
            if (hotkey && templateHotkeysActive()) {
                const t = templates.filter((template) => !template.archived)[Number(hotkey[1]) - 1];
                if (!t) return;
                e.preventDefault();
                e.stopPropagation();
                goToTemplate(t);
                return;
            }
            // Embedded: the host app pans on WASD/arrows itself.
            if (EMBEDDED || !keyboardPanCodes.has(e.code)) return;
            e.preventDefault();
            e.stopPropagation();
            keyboardPanKeys.add(e.code);
            if (!keyboardPanFrame) { keyboardPanAt = performance.now(); keyboardPanFrame = requestAnimationFrame(runKeyboardPan); }
        }, true);
        window.addEventListener("keyup", (e) => {
            if (!keyboardPanCodes.has(e.code)) return;
            keyboardPanKeys.delete(e.code);
            if (!keyboardPanKeys.size) stopKeyboardPan();
        }, true);
        window.addEventListener("blur", stopKeyboardPan);
    }
    async function downloadArea() {
        const c1 = dlReadCorner(1), c2 = dlReadCorner(2);
        if (!c1 || !c2) { dlStatus("Enter or pick both corners first.", "error", 5000); return; }
        const selection = downloadSelection(c1, c2);
        const { minX, minY, w, h } = selection;
        if (w <= 0 || h <= 0) { dlStatus("Invalid area.", "error", 5000); return; }
        if (w > MAX_DL_DIM || h > MAX_DL_DIM) { dlStatus(`Area too big — max ${MAX_DL_DIM}px per side (this is ${w}×${h}).`); return; }
        if (w * h > MAX_DL_PIXELS) { dlStatus(`Area too large — max ${Math.round(MAX_DL_PIXELS / 1e6)}M pixels.`); return; }

        dlStatus(`Downloading ${w}×${h}px…`);
        try {
            const { canvas } = await compositeRegion(minX, minY, w, h);
            const blobUrl = canvas.toDataURL("image/png");
            const a = document.createElement("a");
            a.href = blobUrl;
            const { tx: a1x, ty: a1y, px: p1x, py: p1y } = gpToTilePixel(wrapHorizontal(minX), minY);
            a.download = `openplace_area_${a1x}-${a1y}-${p1x}-${p1y}_${w}x${h}.png`;
            a.click();
            dlStatus(`Saved ${w}×${h}px.`);
        } catch (e) {
            WARN("download failed", e);
            dlStatus("Download failed. Tiles may be cross-origin without CORS.", "error", 7000);
        }
    }

    // Tile downloads for the analysis (audit P12): the server answers 304 to
    // a conditional request when the tile did not change, so the browser
    // cache is used ("no-cache" revalidates, the old "no-store" plus a
    // Date.now() buster re-downloaded every PNG every 15 s). Requests run
    // a few at a time and one tile is shared between the templates of a
    // tick.
    const TILE_FETCH_CONCURRENCY = 6;
    const TILE_FETCH_TTL_MS = 5000;
    // Each entry is a decoded 1000×1000 tile (4 MB): expired entries go on
    // every request, at most 32 stay, and evicted bitmaps are closed as soon
    // as no composite uses them (audit P-8).
    const TILE_CACHE_MAX = 32;
    const tileBitmapCache = new Map(); // url → { at, promise, users, evicted }
    let tileFetchActive = 0;
    const tileFetchQueue = [];
    function pumpTileFetches() {
        while (tileFetchActive < TILE_FETCH_CONCURRENCY && tileFetchQueue.length) {
            const { job, resolve } = tileFetchQueue.shift();
            tileFetchActive++;
            job().then(resolve, () => resolve(null)).finally(() => { tileFetchActive--; pumpTileFetches(); });
        }
    }
    const closeTileEntry = (entry) => { entry.promise.then((bitmap) => { try { bitmap?.close?.(); } catch (_) {} }); };
    function evictTileEntry(url, entry) {
        tileBitmapCache.delete(url);
        entry.evicted = true;
        if (!entry.users) closeTileEntry(entry);
    }
    /** A cached (or new) tile download; pair every call with releaseTileBitmap(). */
    function acquireTileBitmap(url) {
        const now = Date.now();
        for (const [key, entry] of tileBitmapCache) if (now - entry.at >= TILE_FETCH_TTL_MS) evictTileEntry(key, entry);
        let entry = tileBitmapCache.get(url);
        if (!entry) {
            const promise = new Promise((resolve) => {
                tileFetchQueue.push({
                    resolve,
                    job: async () => {
                        const res = await fetch(url, { credentials: "include", cache: "no-cache" });
                        return res.ok ? await createImageBitmap(await res.blob()) : null;
                    }
                });
                pumpTileFetches();
            });
            entry = { at: now, promise, users: 0, evicted: false };
            tileBitmapCache.set(url, entry);
            while (tileBitmapCache.size > TILE_CACHE_MAX) {
                const [oldest, old] = tileBitmapCache.entries().next().value;
                evictTileEntry(oldest, old);
            }
        }
        entry.users++;
        return entry;
    }
    function releaseTileBitmap(entry) {
        entry.users--;
        if (entry.evicted && !entry.users) closeTileEntry(entry);
    }

    async function compositeRegion(gx, gy, w, h) {
        const out = document.createElement("canvas");
        out.width = w; out.height = h;
        const octx = out.getContext("2d", { willReadFrequently: true });
        octx.imageSmoothingEnabled = false;

        const base = getBackendBase();

        const tx0 = Math.floor(gx / TILE_SIZE), tx1 = Math.floor((gx + w - 1) / TILE_SIZE);
        const ty0 = Math.floor(gy / TILE_SIZE), ty1 = Math.floor((gy + h - 1) / TILE_SIZE);

        const wanted = [];
        for (let ty = ty0; ty <= ty1; ty++) {
            for (let tx = tx0; tx <= tx1; tx++) {
                const wx = ((tx % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
                const wy = ((ty % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
                wanted.push({ tx, ty, url: `${base}/files/${SEASON}/tiles/${wx}/${wy}.png` });
            }
        }
        const entries = wanted.map((tile) => acquireTileBitmap(tile.url));
        try {
            const bitmaps = await Promise.all(entries.map((entry) => entry.promise));
            for (let k = 0; k < wanted.length; k++) {
                const { tx, ty } = wanted[k];
                const bmp = bitmaps[k];
                if (!bmp) continue;
                const tileLeft = tx * TILE_SIZE, tileTop = ty * TILE_SIZE;
                const ix0 = Math.max(gx, tileLeft), iy0 = Math.max(gy, tileTop);
                const ix1 = Math.min(gx + w, tileLeft + TILE_SIZE), iy1 = Math.min(gy + h, tileTop + TILE_SIZE);
                const sw = ix1 - ix0, sh = iy1 - iy0;
                if (sw <= 0 || sh <= 0) continue;
                octx.drawImage(bmp, ix0 - tileLeft, iy0 - tileTop, sw, sh, ix0 - gx, iy0 - gy, sw, sh);
            }
        } finally {
            for (const entry of entries) releaseTileBitmap(entry);
        }
        return { canvas: out, ctx: octx };
    }

    function renderPanelLight() {
        const t = selected();
        if (!t || !panelBody) return;
        const card = panelBody.querySelector(`[data-card="${t.id}"]`);
        if (!card) return;
        const dim = card.querySelector(".rtpl-dim");
        if (dim) dim.textContent = templateDimText(t);
    }

    function templateDimText(t) {
        const { tx, ty, px, py } = gpToTilePixel(t.gx, t.gy);
        return `${t.w}×${t.h}px · tile ${tx},${ty} px ${px},${py}`;
    }

    function attachReorder(card, handle) {
        if (!handle) return;
        handle.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            try { handle.setPointerCapture(e.pointerId); } catch (_) {}
            card.classList.add("rtpl-dragging");
            const onMove = (ev) => {
                // Siblings only: the archive section is another container and
                // inserting before one of its cards threw (audit BUG-58).
                const parent = card.parentElement || panelBody;
                const others = [...parent.querySelectorAll(":scope > .rtpl-card:not(.rtpl-dragging)")];
                let placed = false;
                for (const s of others) {
                    const r = s.getBoundingClientRect();
                    if (ev.clientY < r.top + r.height / 2) { parent.insertBefore(card, s); placed = true; break; }
                }
                if (!placed) parent.appendChild(card);
            };
            const onUp = () => {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
                window.removeEventListener("pointercancel", onUp);
                card.classList.remove("rtpl-dragging");
                commitReorderFromDom();
            };
            window.addEventListener("pointermove", onMove);
            window.addEventListener("pointerup", onUp);
            window.addEventListener("pointercancel", onUp);
        });
    }

    function commitReorderFromDom() {
        if (!panelBody) return;
        const order = [...panelBody.querySelectorAll(".rtpl-card")].map((c) => Number(c.dataset.card));
        templates.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        storeSet();
        renderPanel();
        restackTemplates();
        updateOverlay();
    }

    function renderPanel() {
        if (!panelBody) return;
        panelBody.innerHTML = "";
        if (!templates.length) {
            panelBody.innerHTML = `<div class="rtpl-empty">No templates yet.</div>`;
            return;
        }
        const activeTemplates = templates.filter((t) => !t.archived);
        const archivedTemplates = templates.filter((t) => t.archived);
        const renderGroups = [{ items: activeTemplates, archived: false }];
        if (archivedTemplates.length) renderGroups.push({ items: archivedTemplates, archived: true });
        for (const group of renderGroups) {
            let target = panelBody;
            if (group.archived) {
                const head = document.createElement("button");
                head.className = "rtpl-archive-head";
                head.textContent = `${archiveExpanded ? "▾" : "▸"} Archived templates (${archivedTemplates.length})`;
                head.addEventListener("click", () => { archiveExpanded = !archiveExpanded; saveSettings(); renderPanel(); });
                target = document.createElement("div");
                target.className = "rtpl-archive-body";
                target.style.display = archiveExpanded ? "flex" : "none";
                panelBody.appendChild(head);
                panelBody.appendChild(target);
            }
            for (const t of group.items) {
            const card = document.createElement("div");
            card.className = "rtpl-card" + (t.id === selectedId ? " rtpl-sel" : "") + (t.collapsed ? " rtpl-collapsed" : "");
            card.dataset.card = t.id;
            const { tx, ty, px, py } = gpToTilePixel(t.gx, t.gy);
            // Template data reaches the DOM as text and property values only,
            // never inside HTML strings (audit X-16).
            if (t.archived) {
                card.innerHTML = `<div class="rtpl-row1"><div class="rtpl-meta"><div class="rtpl-name"></div><div class="rtpl-dim"></div></div><button class="rtpl-toggle rtpl-go">Go to</button><button class="rtpl-toggle rtpl-del">Delete</button></div><div class="rtpl-row3"><button class="rtpl-toggle rtpl-unarchive">Unarchive</button></div>`;
                card.querySelector(".rtpl-name").textContent = t.name;
                card.querySelector(".rtpl-dim").textContent = templateDimText(t);
                card.querySelector(".rtpl-go").addEventListener("click", () => goToTemplate(t));
                card.querySelector(".rtpl-del").addEventListener("click", () => { if (confirm(`Delete template "${t.name}"? This cannot be undone.`)) deleteTemplate(t.id); });
                card.querySelector(".rtpl-unarchive").addEventListener("click", () => setTemplateArchived(t, false));
                target.appendChild(card);
                continue;
            }
            card.innerHTML = `
                <div class="rtpl-row1">
                    <span class="rtpl-drag" title="Drag to reorder — top of the list is painted on top of overlaps">⠿</span>
                    <button class="rtpl-caret" title="Minimize / expand">${t.collapsed ? "▸" : "▾"}</button>
                    <input type="checkbox" class="rtpl-vischk" title="Show / hide">
                    <img class="rtpl-thumb" alt="">
                    <div class="rtpl-meta">
                        <input class="rtpl-name">
                        <div class="rtpl-dim"></div>
                    </div>
                    ${t.locked ? "" : `<button class="rtpl-icon rtpl-edit-img" title="Edit / dither image">✏️</button>`}
                    <button class="rtpl-icon rtpl-go" title="Go to template">📍</button>
                    <button class="rtpl-icon rtpl-del" title="Delete">🗑️</button>
                </div>
                <div class="rtpl-row2">
                    <label class="rtpl-op">Opacity
                        <input type="range" class="rtpl-opacity" min="0" max="1" step="0.05">
                    </label>
                </div>
                <div class="rtpl-collapsible">
                    <div class="rtpl-row3">
                        <button class="rtpl-toggle rtpl-lock">${t.locked ? "Unlock" : "Lock"}</button>
                        ${t.locked ? `<button class="rtpl-toggle rtpl-share">Share code</button>` : `
                        <button class="rtpl-toggle rtpl-ar">${t.aspectLock ? "Ratio" : "Free resize"}</button>
                        <button class="rtpl-toggle rtpl-one">1:1 size</button>
                        `}
                    </div>
                    <div class="rtpl-row3"><button class="rtpl-toggle rtpl-archive">Archive template</button></div>${t.locked ? "" : `
                    <div class="rtpl-row3">
                        <label class="rtpl-num">X tile<input type="number" class="rtpl-tx"></label>
                        <label class="rtpl-num">Y tile<input type="number" class="rtpl-ty"></label>
                    </div>
                    <div class="rtpl-row3">
                        <label class="rtpl-num">X px<input type="number" class="rtpl-px" min="${PX_BASE}" max="${PX_MAX}"></label>
                        <label class="rtpl-num">Y px<input type="number" class="rtpl-py" min="${PX_BASE}" max="${PX_MAX}"></label>
                    </div>
                    <div class="rtpl-row3">
                        <button class="rtpl-toggle rtpl-usepixel" title="Place this template's top-left at the last pixel you clicked on the map">Use selected pixel</button>
                    </div>
                    `}
                    <div class="rtpl-colors"></div>
                </div>
            `;
            card.querySelector(".rtpl-vischk").checked = !!t.visible;
            card.querySelector(".rtpl-name").value = t.name;
            card.querySelector(".rtpl-dim").textContent = templateDimText(t);
            card.querySelector(".rtpl-opacity").value = String(t.opacity);
            if (!t.locked) {
                card.querySelector(".rtpl-tx").value = String(tx);
                card.querySelector(".rtpl-ty").value = String(ty);
                card.querySelector(".rtpl-px").value = String(px);
                card.querySelector(".rtpl-py").value = String(py);
            }

            card.addEventListener("pointerdown", (e) => {
                // label: the color-list rows — rebuilding the panel mid-press
                // detached the pressed row (checkbox never toggled) and reset
                // the list's scroll position.
                if (e.target.closest("input,button,select,label,.rtpl-dim,.rtpl-drag")) return;
                if (selectedId === t.id) return;
                // Light selection (audit P33): swap the highlight instead of
                // rebuilding every card.
                selectedId = t.id;
                for (const other of panelBody.querySelectorAll(".rtpl-card")) other.classList.toggle("rtpl-sel", Number(other.dataset.card) === t.id);
                updateOverlay();
            });

            attachReorder(card, card.querySelector(".rtpl-drag"));

            card.querySelector(".rtpl-caret").addEventListener("click", () => {
                t.collapsed = !t.collapsed;
                card.classList.toggle("rtpl-collapsed", t.collapsed);
                card.querySelector(".rtpl-caret").textContent = t.collapsed ? "▸" : "▾";
                storeSet();
                if (!t.collapsed && t.locked) refreshAnalysis(t, card);
            });
            card.querySelector(".rtpl-go").addEventListener("click", () => goToTemplate(t));
            card.querySelector(".rtpl-share")?.addEventListener("click", () => shareTemplate(t));

            const dimEl = card.querySelector(".rtpl-dim");
            dimEl.title = "Click to copy coordinates";
            dimEl.addEventListener("click", (e) => { e.stopPropagation(); copyTemplateCoords(t); });
            card.querySelector(".rtpl-edit-img")?.addEventListener("click", () => {
                openEditor();
                editorSetSource(t.dataUrl, t.name, t.id);
            });
            card.querySelector(".rtpl-name").addEventListener("change", (e) => {
                t.name = e.target.value; storeSet();
            });
            card.querySelector(".rtpl-del").addEventListener("click", () => {
                if (confirm(`Delete template "${t.name}"? This cannot be undone.`)) deleteTemplate(t.id);
            });
            card.querySelector(".rtpl-archive").addEventListener("click", () => setTemplateArchived(t, true));

            card.querySelector(".rtpl-opacity").addEventListener("input", (e) => {
                t.opacity = parseFloat(e.target.value);
                setTemplateOpacity(t);
                storeSet();
            });
            card.querySelector(".rtpl-vischk").addEventListener("change", async (e) => {
                t.visible = e.target.checked;
                t._workVersion = (t._workVersion || 0) + 1;
                if (!t.visible) {
                    queuedColorUsage.delete(t);
                    releaseTemplateMemory(t);
                }
                await queueTemplateRender(t);
                if (t.visible) {
                    queueColorUsage(t);
                    autoAnalyzeTick();
                }
                storeSet();
            });
            card.querySelector(".rtpl-lock").addEventListener("click", async () => {
                t.locked = !t.locked;
                await queueTemplateRender(t);

                renderPanel(); updateOverlay(); storeSet();
                if (t.locked && !t.collapsed) {
                    const c = cardOf(t);
                    if (c) refreshAnalysis(t, c);
                }
            });

            card.querySelector(".rtpl-ar")?.addEventListener("click", (e) => {
                t.aspectLock = !t.aspectLock;
                e.target.textContent = t.aspectLock ? "Ratio" : "Free resize";
                storeSet();
            });
            card.querySelector(".rtpl-one")?.addEventListener("click", async () => {
                const safe = safeWorkingSize(t.naturalW, t.naturalH);
                t.w = safe.w; t.h = safe.h;
                if (safe.scaled) showToast(`1:1 is limited to ${safe.w}×${safe.h} for browser safety.`, "info");
                markGeometryChanged(t);
                await queueTemplateRender(t); updateOverlay(); renderPanel(); storeSet();
            });

            if (!t.locked) {
                const applyPos = async () => {
                    const ntx = clamp(parseInt(card.querySelector(".rtpl-tx").value) || 0, 0, TILE_COUNT - 1);
                    const nty = clamp(parseInt(card.querySelector(".rtpl-ty").value) || 0, 0, TILE_COUNT - 1);
                    const pixelIn = (sel) => { const v = parseInt(card.querySelector(sel).value); return clamp(Number.isFinite(v) ? v : PX_BASE, PX_BASE, PX_MAX); };
                    const npx = pixelIn(".rtpl-px"), npy = pixelIn(".rtpl-py");
                    t.gx = wrapHorizontal(ntx * TILE_SIZE + npx - PX_BASE);
                    t.gy = clamp(nty * TILE_SIZE + npy - PX_BASE, 0, WORLD_PIXELS - t.h);
                    markGeometryChanged(t);
                    await queueTemplateRender(t); updateOverlay(); storeSet();
                };
                for (const sel of [".rtpl-tx", ".rtpl-ty", ".rtpl-px", ".rtpl-py"]) {
                    card.querySelector(sel).addEventListener("change", applyPos);
                }
                card.querySelector(".rtpl-usepixel").addEventListener("click", async () => {
                    if (!lastPixel) { setStatus("Click a pixel on the map first, then use this.", "error"); return; }
                    t.gx = wrapHorizontal(lastPixel.gx);
                    t.gy = clamp(lastPixel.gy, 0, WORLD_PIXELS - t.h);
                    markGeometryChanged(t);
                    await queueTemplateRender(t); updateOverlay(); renderPanel(); storeSet();
                });
            }

            target.appendChild(card);
            if (!t.archived) {
                queueOverlayPreview(t, card.querySelector(".rtpl-thumb"));
                renderColorList(t, card);
            }
        }
        }
    }

    async function refreshAnalysis(t, card) {
        const box = card?.querySelector(".rtpl-colors");
        const totalsEl = box?.querySelector(".rtpl-totals");
        if (!templateCanBackgroundWork(t)) {
            if (totalsEl) totalsEl.textContent = "Show this template and move it into view to calculate progress.";
            return;
        }
        if (totalsEl) totalsEl.textContent = "Reading canvas…";
        try {
            await analyzeTemplate(t);
        } catch (e) {
            WARN("analysis failed", e);
            if (totalsEl) totalsEl.textContent = "Analysis failed (see console).";
            return;
        }
        await queueTemplateRender(t);
        if (card) renderColorList(t, card);
    }

    function markGeometryChanged(t) {
        t._analysis = null;
        t._workVersion = (t._workVersion || 0) + 1;
        queueColorUsage(t);
        if (errorMode && t.visible && t.w * t.h <= AUTO_MAX_PIXELS) {
            analyzeTemplate(t)
                .then(() => { queueTemplateRender(t); applyAnalysisToCard(t, cardOf(t)); })
                .catch(() => {});
        }
    }

    const AUTO_INTERVAL = 15_000;
    const AUTO_MAX_PIXELS = 6_000_000;
    let autoRunning = false;

    const cardOf = (t) => panelBody?.querySelector(`[data-card="${t.id}"]`) || null;
    function needsAnalysis(t) {
        if (!templateCanBackgroundWork(t) || t.w * t.h > AUTO_MAX_PIXELS) return false;
        if (performanceMode && !gEasyPaint && !errorMode) return false;
        if (errorMode || gEasyPaint) return true;
        const panelOpen = panel && !panel.classList.contains("rtpl-hidden");
        return !!(panelOpen && !t.collapsed);
    }

    let autoRunAgain = false;
    async function autoAnalyzeTick() {
        if (!map || document.hidden) return;
        // A request that lands during a run is honoured after it (audit
        // BUG-58): it used to be dropped.
        if (autoRunning) { autoRunAgain = true; return; }
        const actives = templates.filter(needsAnalysis);
        if (!actives.length) return;
        autoRunning = true;
        try {
            for (const t of actives) {
                try { await analyzeTemplate(t); } catch (e) { continue; }
                if (errorMode && t.visible) await queueTemplateRender(t);
                applyAnalysisToCard(t, cardOf(t));
            }
        } finally {
            autoRunning = false;
        }
        if (autoRunAgain) { autoRunAgain = false; await autoAnalyzeTick(); }
    }

    const totalsHtmlFor = (t) => {
        const tot = t._analysis?.totals;
        return tot
            ? `<span class="rtpl-tg">✅ ${tot.correct}</span><span class="rtpl-ty">🟨 ${tot.missing}</span><span class="rtpl-tr">🟥 ${tot.wrong}</span><span class="rtpl-tt">Σ ${tot.total}</span>`
            : `<span class="rtpl-muted">Comparing…</span>`;
    };

    // "Go to missing pixel" is only offered for near-finished colors (the
    // limit is the "📍 limit" setting): stepping through thousands of gaps
    // helps nobody.
    function setTeleportState(btn, pc, remaining, colorEnabled) {
        let title = "Go to the next missing pixel of this color (Shift+click: previous, Ctrl+click or Alt+click: first)";
        let enabled = false;
        if (!colorEnabled) title = "Enable the color first";
        else if (!pc) title = "Waiting for the next comparison";
        else if (remaining === 0) title = "Color complete — nothing missing";
        else if (remaining > gTeleportCap) title = `Unlocks when at most ${gTeleportCap} pixels are left (📍 limit in settings)`;
        else enabled = true;
        btn.disabled = !enabled;
        btn.title = title;
    }

    /**
     * Step through a color's missing pixels in reading order (top-left to
     * bottom-right). dir: 1 = next, -1 = previous, 0 = restart at the first.
     * The cursor lives on the template as the pixel index last visited, so a
     * fresh comparison (which drops pixels painted meanwhile) keeps the
     * position: "next" is simply the first gap after it.
     * Returns { gx, gy, at, count } or null.
     */
    function stepMissingForColor(t, colorIndex, dir) {
        const a = t._analysis;
        if (!a) return null;
        const { target, correct, gx, gy, w } = a;
        // remaining <= limit is enforced by the button state; the check here
        // only guards against a stale row acting on a fresher, larger analysis.
        const candidates = [];
        for (let p = 0; p < target.length; p++) {
            if (target[p] === colorIndex && !correct[p]) {
                if (candidates.length >= gTeleportCap) return null;
                candidates.push(p);
            }
        }
        if (!candidates.length) return null;
        const cursor = t._tpCursor && t._tpCursor.color === colorIndex ? t._tpCursor.p : null;
        let at = 0;
        if (dir === 0 || cursor == null) at = dir === -1 ? candidates.length - 1 : 0;
        else if (dir === 1) {
            at = candidates.findIndex((p) => p > cursor);
            if (at < 0) at = 0; // past the last one: wrap to the first
        } else {
            at = candidates.length - 1;
            while (at >= 0 && candidates[at] >= cursor) at--;
            if (at < 0) at = candidates.length - 1; // before the first one: wrap to the last
        }
        const p = candidates[at];
        t._tpCursor = { color: colorIndex, p };
        return { gx: gx + (p % w), gy: gy + Math.floor(p / w), at: at + 1, count: candidates.length };
    }

    function applyAnalysisToCard(t, card, keepPerColor = null) {
        const box = card?.querySelector(".rtpl-colors");
        if (!box || box.style.display === "none") return;
        // keepPerColor: the counts from just before a colour toggle, shown until the new analysis lands.
        const a = t._analysis || (keepPerColor ? { perColor: keepPerColor } : null);
        const totalsEl = box.querySelector(".rtpl-totals");
        if (totalsEl) totalsEl.innerHTML = totalsHtmlFor(t);
        for (const row of box.querySelectorAll(".rtpl-cl-row")) {
            const idx = Number(row.dataset.ci);
            const total = Number(row.dataset.total);
            const pc = a ? a.perColor.get(idx) : null;
            const remaining = pc ? (pc.total - pc.correct) : total;
            const cc = row.querySelector(".rtpl-cc");
            if (cc) cc.innerHTML = `${remaining}<span class="rtpl-muted">/${total}</span>`;
            const tp = row.querySelector(".rtpl-cl-tp");
            if (tp) setTeleportState(tp, pc, remaining, !!row.querySelector("input")?.checked);

            row.style.display = (gHideCompleted && pc && remaining === 0) ? "none" : "";
        }
    }

    function sortUsage(usage, a) {
        const arr = usage.slice();
        const remaining = (u) => { const pc = a?.perColor.get(u.index); return pc ? (pc.total - pc.correct) : u.count; };
        switch (gColorSort) {
            case "id": arr.sort((x, y) => x.index - y.index); break;
            case "name": arr.sort((x, y) => x.name.localeCompare(y.name)); break;
            case "countAsc": arr.sort((x, y) => x.count - y.count); break;
            case "missing": arr.sort((x, y) => remaining(y) - remaining(x) || y.count - x.count); break;
            case "missingAsc": arr.sort((x, y) => remaining(x) - remaining(y) || x.count - y.count); break;
            case "count": default: arr.sort((x, y) => y.count - x.count); break;
        }
        return arr;
    }

    async function renderColorList(t, card) {
        const box = card.querySelector(".rtpl-colors");
        if (!box) return;
        if (!t.locked) { box.innerHTML = ""; box.style.display = "none"; return; }
        box.style.display = "block";
        // Rebuilds must not lose the user's place in a long color list.
        const prevScroll = box.querySelector(".rtpl-cl-list")?.scrollTop || 0;

        box.innerHTML = `
            <div class="rtpl-totals">${totalsHtmlFor(t)}</div>
            <div class="rtpl-cl-head">Colors — left to place / total (uncheck to hide)</div>
            <div class="rtpl-cl-sortrow">Sort:
                <select class="rtpl-cl-sort">
                    <option value="count">Total (high→low)</option>
                    <option value="countAsc">Total (low→high)</option>
                    <option value="missing">Left to place (high→low)</option>
                    <option value="missingAsc">Left to place (low→high)</option>
                    <option value="id">Color ID</option>
                    <option value="name">Name</option>
                </select>
            </div>
            <div class="rtpl-cl-actions">
                <button class="rtpl-cl-all">Enable all</button>
                <button class="rtpl-cl-none">Disable all</button>
            </div>
            <div class="rtpl-cl-list">Analyzing…</div>`;

        const a = t._analysis;
        const canCalculate = templateCanBackgroundWork(t);
        const cachedUsage = t._usageFor === colorUsageSignature(t) ? t._usage : [];
        const usage = sortUsage(canCalculate ? await computeColorUsage(t) : cachedUsage || [], a);
        const disabled = new Set(t.disabled || []);
        const list = box.querySelector(".rtpl-cl-list");

        const sortSel = box.querySelector(".rtpl-cl-sort");
        sortSel.value = gColorSort;
        sortSel.addEventListener("change", (e) => {
            gColorSort = e.target.value; saveSettings();
            renderColorList(t, card);
        });

        if (!usage.length) { list.textContent = canCalculate ? "No opaque pixels." : "Show this template and move it into view to calculate colors."; return; }
        list.innerHTML = "";
        for (const u of usage) {
            const row = document.createElement("label");
            row.className = "rtpl-cl-row";
            row.dataset.ci = u.index;
            row.dataset.total = u.count;
            const rgb = `rgb(${u.rgb[0]},${u.rgb[1]},${u.rgb[2]})`;
            const pc = a?.perColor.get(u.index);
            const remaining = pc ? (pc.total - pc.correct) : u.count;
            if (gHideCompleted && pc && remaining === 0) row.style.display = "none";
            row.innerHTML = `
                <input type="checkbox" ${disabled.has(u.index) ? "" : "checked"}>
                <span class="rtpl-sw" style="background:${rgb}"></span>
                <span class="rtpl-cn">#${u.index} ${escapeHtml(u.name)}</span>
                <button type="button" class="rtpl-cl-tp">📍</button>
                <span class="rtpl-cc">${remaining}<span class="rtpl-muted">/${u.count}</span></span>`;

            const tpBtn = row.querySelector(".rtpl-cl-tp");
            setTeleportState(tpBtn, pc, remaining, !disabled.has(u.index));
            tpBtn.addEventListener("click", (e) => {
                // The row is a <label> — keep the click off the checkbox.
                e.preventDefault();
                e.stopPropagation();
                const dir = (e.ctrlKey || e.altKey || e.metaKey) ? 0 : e.shiftKey ? -1 : 1; // Alt/Cmd: macOS-friendly restart (Ctrl+click opens the context menu there)
                const spot = stepMissingForColor(t, u.index, dir);
                if (!spot) { setStatus("No missing pixel of that color found right now.", "error", 4000); return; }
                teleportToGp(spot.gx, spot.gy);
                setStatus(`Missing ${u.name} pixel ${spot.at} of ${spot.count} — Shift+click: previous, Ctrl+click or Alt+click: first`, "info", 3000);
            });

            row.querySelector("input").addEventListener("change", async (e) => {
                t.disabled = t.disabled || [];
                if (e.target.checked) t.disabled = t.disabled.filter((x) => x !== u.index);
                else if (!t.disabled.includes(u.index)) t.disabled.push(u.index);
                const keep = t._analysis?.perColor || null;
                t._analysis = null;
                await queueTemplateRender(t);
                storeSet();
                applyAnalysisToCard(t, card, keep);
                // Only this template changed (audit P33): analyse it alone.
                try { await analyzeTemplate(t); } catch (err) {  }
                applyAnalysisToCard(t, card);
            });
            list.appendChild(row);
        }

        const setAll = async (disableAll) => {
            t.disabled = disableAll ? usage.map((u) => u.index) : [];

            for (const cb of list.querySelectorAll(".rtpl-cl-row input")) cb.checked = !disableAll;
            const keep = t._analysis?.perColor || null;
            t._analysis = null;
            await queueTemplateRender(t);
            storeSet();
            applyAnalysisToCard(t, card, keep);
            autoAnalyzeTick();
        };
        box.querySelector(".rtpl-cl-all").addEventListener("click", () => setAll(false));
        box.querySelector(".rtpl-cl-none").addEventListener("click", () => setAll(true));

        list.scrollTop = prevScroll;
    }

    const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

    function setFloatingPosition(el, position) {
        el.style.left = `${Math.round(position.left)}px`;
        el.style.top = `${Math.round(position.top)}px`;
        el.style.right = "auto";
        el.style.bottom = "auto";
    }

    function floatingPosition(el) {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top };
    }

    function clampFloatingElement(el) {
        const r = el.getBoundingClientRect();
        const left = Math.min(Math.max(0, r.left), Math.max(0, window.innerWidth - r.width));
        const top = Math.min(Math.max(0, r.top), Math.max(0, window.innerHeight - r.height));
        setFloatingPosition(el, { left, top });
    }

    function makeDraggable(el, handle, onEnd = null) {
        let sx, sy, ox, oy, dragging = false;
        handle.style.cursor = "move";
        handle.style.touchAction = "none";
        handle.addEventListener("pointerdown", (e) => {
            if (e.target.closest("button")) return;
            dragging = true;
            const r = el.getBoundingClientRect();
            ox = r.left; oy = r.top; sx = e.clientX; sy = e.clientY;
            setFloatingPosition(el, { left: ox, top: oy });
            try { handle.setPointerCapture(e.pointerId); } catch (_) {}
        });
        handle.addEventListener("pointermove", (e) => {
            if (!dragging) return;
            e.preventDefault();
            setFloatingPosition(el, { left: ox + e.clientX - sx, top: oy + e.clientY - sy });
        });
        const end = () => {
            if (!dragging) return;
            dragging = false;
            onEnd?.();
        };
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
    }

    function makeFabDraggable() {
        let sx, sy, ox, oy, dragging = false, moved = false;
        fab.style.touchAction = "none";
        fab.addEventListener("pointerdown", (e) => {
            if (e.button !== 0 || (e.pointerType === "mouse" && !e.ctrlKey)) return;
            const r = fab.getBoundingClientRect();
            sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
            dragging = true; moved = false;
            setFloatingPosition(fab, { left: ox, top: oy });
            try { fab.setPointerCapture(e.pointerId); } catch (_) {}
        });
        fab.addEventListener("pointermove", (e) => {
            if (!dragging) return;
            const dx = e.clientX - sx, dy = e.clientY - sy;
            if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
            if (!moved) return;
            e.preventDefault();
            setFloatingPosition(fab, { left: ox + dx, top: oy + dy });
        });
        const end = () => {
            if (!dragging) return;
            dragging = false;
            if (!moved) return;
            clampFloatingElement(fab);
            fabPosition = floatingPosition(fab);
            fab.dataset.dragged = "1";
            saveSettings();
        };
        fab.addEventListener("pointerup", end);
        fab.addEventListener("pointercancel", end);
    }

    function clampPanelIntoView() {
        if (panel) clampFloatingElement(panel);
    }

    function clampFabIntoView() {
        if (fab) clampFloatingElement(fab);
    }
    function injectStyles() {
        const css = `
        .rtpl-fab{position:fixed;left:12px;bottom:12px;z-index:9998;width:44px;height:44px;border-radius:50%;
            border:none;background:#3a86ff;color:#fff;font-size:20px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3)}
        .rtpl-fab:hover{background:#2f6fe0}
        .rtpl-panel{position:fixed;left:12px;bottom:64px;z-index:9999;width:300px;max-height:75vh;overflow:auto;
            background:#1b1f24;color:#e6e6e6;border:1px solid #333;border-radius:10px;
            font:13px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.45)}
        .rtpl-panel.rtpl-hidden,.rtpl-panel.rtpl-offmap{display:none}
        .rtpl-head{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;
            background:#22272e;border-bottom:1px solid #333;font-weight:600;border-radius:10px 10px 0 0;position:sticky;top:0}
        .rtpl-head-actions{display:flex;align-items:center;gap:9px}.rtpl-help{width:19px;height:19px;padding:0;border:1px solid #526171;border-radius:50%;background:transparent;color:#cbd6e2;cursor:pointer;font-size:12px;line-height:17px}.rtpl-x{background:none;border:none;color:#aaa;cursor:pointer;font-size:14px}
        .rtpl-actions{padding:10px 12px 4px}
        .rtpl-add{width:100%;padding:8px;border:1px dashed #4a7bd6;background:#1f2630;color:#cfe0ff;border-radius:8px;cursor:pointer}
        .rtpl-add:hover{background:#243044}
        .rtpl-actions-row{display:flex;gap:8px}
        .rtpl-actions-row .rtpl-add{flex:1;width:auto;padding:8px 6px;white-space:nowrap}
        .rtpl-tp{display:flex;flex-direction:column;gap:8px}
        .rtpl-tp-input{width:100%;box-sizing:border-box;background:#161a1f;border:1px solid #2c333d;color:#fff;border-radius:8px;padding:7px 8px;font-size:12px}
        .rtpl-tp-input:focus{outline:none;border-color:#3a86ff}
        .rtpl-tp-btns{display:flex;gap:8px}
        .rtpl-tp-btns .rtpl-toggle{flex:1}
        .rtpl-account{display:flex;gap:12px;justify-content:space-around;padding:8px 12px;margin:0;background:#1a2028;border-bottom:1px solid #2c333d;font:12px ui-monospace,monospace;color:#dfe6ef}
        .rtpl-settings-head{display:flex;align-items:center;gap:6px;padding:6px 12px;cursor:pointer;user-select:none;color:#cdd3dc;font-weight:600}
        .rtpl-settings-caret{background:none;border:none;color:#9aa3b0;cursor:pointer;font-size:13px;padding:0}
        .rtpl-settings-collapsed .rtpl-globaltoggles{display:none}
        .rtpl-globaltoggles{display:flex;flex-direction:column;gap:4px;padding:6px 12px;color:#bbb}
        .rtpl-globaltoggles label{display:flex;gap:6px;align-items:center;cursor:pointer}
        .rtpl-info{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border:1px solid #708096;border-radius:50%;color:#b8c3d1;font-size:10px;font-weight:700;line-height:1;cursor:help}
        .rtpl-info:hover,.rtpl-info:focus{color:#fff;border-color:#fff;outline:none}
        .rtpl-g-cmrow{display:flex;gap:8px;align-items:center}
        .rtpl-g-panstep,.rtpl-g-tpcap{flex:0 0 auto;width:64px;background:#161a1f;border:1px solid #2c333d;color:#fff;border-radius:4px;padding:3px 5px}
        .rtpl-hint{padding:4px 12px 8px;color:#8a93a0;font-size:11px;line-height:1.4}

        .rtpl-list{padding:0 12px 12px;display:flex;flex-direction:column;gap:10px}        .rtpl-archive-head{margin:0 10px 8px;padding:7px 9px;border:1px solid #344150;border-radius:7px;background:#18212a;color:#d9e3ed;cursor:pointer;text-align:left;font-size:11px}
        .rtpl-archive-body{display:flex;flex-direction:column;gap:7px;padding:0 10px 10px}
        .rtpl-empty{color:#888;padding:8px 0}
        .rtpl-card{border:1px solid #2c333d;border-radius:8px;padding:8px;background:#20262e}
        .rtpl-card.rtpl-sel{border-color:#3a86ff;box-shadow:0 0 0 1px #3a86ff inset}
        .rtpl-row1{display:flex;gap:6px;align-items:center}
        .rtpl-caret{background:none;border:none;color:#9aa3b0;cursor:pointer;font-size:13px;padding:0 2px;flex:0 0 auto}
        .rtpl-drag{flex:0 0 auto;color:#6b7280;font-size:14px;line-height:1;cursor:grab;padding:0 2px;touch-action:none;user-select:none}
        .rtpl-drag:active{cursor:grabbing;color:#cfe0ff}
        .rtpl-card.rtpl-dragging{opacity:.65;outline:1px dashed #3a86ff}
        .rtpl-vischk{flex:0 0 auto;cursor:pointer;width:16px;height:16px}
        .rtpl-thumb{width:40px;height:40px;object-fit:contain;background:#0d1014 repeating-conic-gradient(#2a2f36 0 25%,transparent 0 50%) 0 0/10px 10px;border-radius:4px;flex:0 0 auto;image-rendering:pixelated}
        .rtpl-meta{flex:1;min-width:0}
        .rtpl-name{width:100%;background:#161a1f;border:1px solid #2c333d;color:#fff;border-radius:4px;padding:3px 5px}
        .rtpl-dim{color:#8a93a0;font-size:11px;margin-top:3px;font-family:ui-monospace,monospace;cursor:pointer}
        .rtpl-dim:hover{color:#cfe0ff}
        .rtpl-icon{background:none;border:none;cursor:pointer;font-size:15px;flex:0 0 auto;padding:0 2px}
        .rtpl-collapsed .rtpl-dim{display:none}
        .rtpl-collapsed .rtpl-collapsible{display:none}
        .rtpl-row2{margin-top:8px}
        .rtpl-op{display:flex;align-items:center;gap:8px;color:#bbb;font-size:12px}
        .rtpl-op input{flex:1}
        .rtpl-row3{display:flex;gap:6px;margin-top:6px}
        .rtpl-toggle{flex:1;padding:5px 4px;border:1px solid #2c333d;background:#161a1f;color:#ccc;border-radius:6px;cursor:pointer;font-size:11px;white-space:nowrap}
        .rtpl-toggle:hover{background:#222a33}
        .rtpl-toggle:disabled{opacity:.4;cursor:not-allowed}
        .rtpl-num{flex:1;display:flex;flex-direction:column;color:#8a93a0;font-size:10px;gap:2px}
        .rtpl-num input{background:#161a1f;border:1px solid #2c333d;color:#fff;border-radius:4px;padding:3px 4px;width:100%}
        .rtpl-drophint{position:fixed;inset:0;z-index:10050;display:flex;align-items:center;justify-content:center;
            background:rgba(58,134,255,.12);border:3px dashed #3a86ff;color:#fff;font:600 22px system-ui;pointer-events:none}
        .rtpl-toggle.rtpl-active{background:#3a86ff;color:#fff;border-color:#3a86ff}
        .rtpl-colors{display:none;margin-top:8px;border-top:1px solid #2c333d;padding-top:8px}
        .rtpl-cl-head{color:#8a93a0;font-size:11px;margin-bottom:6px}
        .rtpl-cl-sortrow{display:flex;gap:6px;align-items:center;margin-bottom:6px;color:#8a93a0;font-size:11px}
        .rtpl-cl-sort{flex:1;background:#161a1f;border:1px solid #2c333d;color:#fff;border-radius:6px;padding:3px 5px;font-size:11px}
        .rtpl-cl-actions{display:flex;gap:6px;margin-bottom:6px}
        .rtpl-cl-actions button{flex:1;padding:4px;border:1px solid #2c333d;background:#161a1f;color:#ccc;border-radius:6px;cursor:pointer;font-size:11px}
        .rtpl-cl-list{max-height:180px;overflow:auto;display:flex;flex-direction:column;gap:2px}
        .rtpl-cl-row{display:flex;align-items:center;gap:6px;font-size:11px;color:#ddd;cursor:pointer;padding:1px 0}
        .rtpl-sw{width:14px;height:14px;border-radius:3px;border:1px solid #0006;flex:0 0 auto}
        .rtpl-cn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .rtpl-cl-tp{flex:0 0 auto;background:none;border:1px solid #2c333d;border-radius:4px;color:#ccc;cursor:pointer;font-size:10px;line-height:1;padding:2px 4px}
        .rtpl-cl-tp:hover:not(:disabled){background:#222a33}
        .rtpl-cl-tp:disabled{opacity:.35;cursor:not-allowed}
        .rtpl-cc{color:#cdd3dc;font-family:ui-monospace,monospace;font-size:10px}
        .rtpl-muted{color:#8a93a0}
        .rtpl-totals{display:flex;gap:8px;flex-wrap:wrap;font-size:12px;font-family:ui-monospace,monospace;margin:2px 0 8px}
        .rtpl-tg{color:#37d67a}.rtpl-ty{color:#ffce4a}.rtpl-tr{color:#ff6b6b}.rtpl-tt{color:#aab2bd}
        .rtpl-dl{margin:0 12px 12px;border-top:1px solid #333;padding-top:10px}
        .rtpl-dl-head{font-weight:600;margin-bottom:6px;cursor:pointer;user-select:none}
        .rtpl-dl-caret{background:none;border:none;color:#9aa3b0;cursor:pointer;font-size:13px;padding:0}
        .rtpl-dl-collapsed .rtpl-dl-body{display:none}
        .rtpl-dlout{display:flex;gap:6px;align-items:center;color:#bbb;font-size:12px;margin-bottom:6px;cursor:pointer}
        .rtpl-dl-go{margin-top:8px}
        .rtpl-backup{display:flex;gap:6px;margin-top:4px}
        .rtpl-backup .rtpl-toggle{min-height:34px}

        .rtpl-tpl{border-top:1px solid #333;padding-top:4px}
        .rtpl-tpl-head{display:flex;align-items:center;gap:6px;padding:6px 12px;cursor:pointer;user-select:none;color:#cdd3dc;font-weight:600}
        .rtpl-tpl-caret{background:none;border:none;color:#9aa3b0;cursor:pointer;font-size:13px;padding:0}
        .rtpl-tpl-collapsed .rtpl-tpl-body{display:none}
        .rtpl-editor{position:fixed;inset:24px;z-index:10001;background:#14171c;border:1px solid #333;border-radius:12px;
            display:flex;flex-direction:column;color:#e6e6e6;font:13px system-ui,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.6)}
        .rtpl-editor.rtpl-hidden{display:none}
        .rtpl-editor:fullscreen{inset:0;border-radius:0}
        .rtpl-ed-head{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid #2c333d;background:#1b2026;border-radius:12px 12px 0 0}
        .rtpl-ed-title{font-weight:600}
        .rtpl-ed-headbtns{display:flex;gap:8px;align-items:center}
        .rtpl-ed-headbtns .rtpl-toggle{flex:0 0 auto}
        .rtpl-ed-zoomv{font:11px ui-monospace,monospace;color:#aab2bd;min-width:42px;text-align:center}
        .rtpl-ed-controls{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;padding:12px 16px;border-bottom:1px solid #2c333d}
        .rtpl-ed-ctl{display:flex;flex-direction:column;gap:4px;color:#aab2bd;font-size:11px}
        .rtpl-ed-ctl select,.rtpl-ed-ctl input{background:#161a1f;border:1px solid #2c333d;color:#fff;border-radius:6px;padding:4px 6px}
        .rtpl-ed-palbtn,.rtpl-ed-preset-save,.rtpl-ed-preset-del{align-self:flex-end;flex:0 0 auto}
        .rtpl-ed-preset-save,.rtpl-ed-preset-del{font-size:15px;padding:5px 11px;line-height:1.3}
        .rtpl-ed-palette{display:none;flex-direction:column;gap:8px;padding:10px 16px;border-bottom:1px solid #2c333d;background:#161a1f}
        .rtpl-ed-palette.rtpl-on{display:flex}
        .rtpl-ed-palhead{display:flex;gap:8px;align-items:center;color:#aab2bd;font-size:11px}
        .rtpl-ed-pal-search{flex:1;min-width:0;background:#0e1217;border:1px solid #2c333d;color:#fff;border-radius:6px;padding:4px 8px;font-size:11px}
        .rtpl-ed-palhead .rtpl-toggle{flex:0 0 auto;padding:3px 10px}
        .rtpl-ed-pal-count{flex:0 0 auto;color:#8a93a0;font-family:ui-monospace,monospace}
        .rtpl-ed-pal-grid{display:flex;flex-wrap:wrap;gap:5px;max-height:170px;overflow:auto}
        .rtpl-ed-palcell{display:flex;align-items:center;gap:6px;width:150px;font-size:11px;color:#8a93a0;cursor:pointer;background:#11161c;border:1px solid #2c333d;border-radius:6px;padding:4px 7px;text-align:left;opacity:.55;transition:opacity .08s,border-color .08s}
        .rtpl-ed-palcell:hover{border-color:#3a86ff}
        .rtpl-ed-palcell.rtpl-on{opacity:1;color:#e6e6e6;border-color:#3a7d4a;background:#16241a}
        .rtpl-ed-palcell .rtpl-sw{width:14px;height:14px;border-radius:3px;border:1px solid #0006;flex:0 0 auto}
        .rtpl-ed-palname{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .rtpl-ed-palchk{flex:0 0 auto;color:#37d67a;font-weight:700;visibility:hidden}
        .rtpl-ed-palcell.rtpl-on .rtpl-ed-palchk{visibility:visible}
        .rtpl-ed-resize{display:flex;gap:6px;align-items:flex-end}
        .rtpl-ed-transform{display:flex;gap:6px;align-items:flex-end;flex-wrap:wrap}
        .rtpl-ed-transform .rtpl-toggle{flex:0 0 auto;min-width:34px;font-size:16px}
        .rtpl-ed-resize .rtpl-ed-w,.rtpl-ed-resize .rtpl-ed-h{width:62px}
        .rtpl-ed-x{color:#8a93a0;padding-bottom:6px}
        .rtpl-ed-lockaspect{display:flex;gap:4px;align-items:center;color:#aab2bd;font-size:11px;padding-bottom:5px}
        .rtpl-ed-reset{align-self:flex-end;flex:0 0 auto}
        .rtpl-ed-view{align-self:flex-end;flex:0 0 auto}
        .rtpl-ed-apply{display:flex;gap:8px;margin-left:auto;align-items:flex-end}
        .rtpl-ed-apply .rtpl-add{width:auto;padding:8px 12px}
        .rtpl-ed-import{width:auto;padding:8px 12px}
        .rtpl-ed-stage{flex:1;display:flex;gap:12px;padding:12px 16px;overflow:auto;min-height:0;position:relative}
        .rtpl-ed-pane{flex:1;display:flex;flex-direction:column;min-width:0}        .rtpl-ed-label{position:absolute;top:8px;left:8px;z-index:3;margin:0;font-size:12px;background:rgba(0,0,0,.6);padding:2px 6px;border-radius:4px;color:#fff;pointer-events:none}
        .rtpl-ed-pane-after .rtpl-ed-label{left:auto;right:8px}
        .rtpl-ed-canwrap{flex:1;display:grid;place-items:center;background:#0d1014 repeating-conic-gradient(#1c2128 0 25%,transparent 0 50%) 0 0/16px 16px;border:1px solid #2c333d;border-radius:8px;overflow:auto;min-height:0;cursor:grab}
        .rtpl-ed-canwrap.rtpl-panning{cursor:grabbing}
        .rtpl-mode-slider .rtpl-ed-canwrap{cursor:default}
        .rtpl-ed-canwrap canvas{image-rendering:pixelated;display:block}
        .rtpl-ed-handle{display:none}
        .rtpl-ed-stage.rtpl-mode-slider{display:block}
        .rtpl-mode-slider .rtpl-ed-pane{position:absolute;inset:12px 16px}        .rtpl-mode-slider .rtpl-ed-pane-after{clip-path:inset(0 0 0 calc(var(--split) * 1%))}
        .rtpl-mode-slider .rtpl-ed-handle{display:flex;position:absolute;top:12px;bottom:12px;left:calc(16px + (100% - 32px) * var(--split) / 100);transform:translateX(-50%);width:2px;background:#fff;z-index:4;cursor:ew-resize;align-items:center;justify-content:center;touch-action:none}
        .rtpl-ed-knob{background:#fff;color:#000;border-radius:50%;width:30px;height:30px;display:flex;align-items:center;justify-content:center;font-size:14px;box-shadow:0 1px 5px rgba(0,0,0,.6)}
        .rtpl-ed-pane-before,.rtpl-ed-pane-after{position:relative}
        .rtpl-ed-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:0 16px;color:#8a93a0;cursor:pointer}
        .rtpl-ed-empty:hover{color:#cfe0ff}        .rtpl-ed-loading{position:absolute;inset:0;z-index:10;display:none;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:rgba(13,16,20,.45);pointer-events:none}
        .rtpl-ed-loading.rtpl-on{display:flex}
        .rtpl-toast{position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:min(420px,calc(100vw - 32px));padding:10px 13px;border:1px solid #3a86ff;border-radius:8px;background:#121820;color:#f4f7fb;font:13px system-ui,sans-serif;box-shadow:0 8px 28px #0008;opacity:0;transform:translateY(12px);pointer-events:none;transition:.18s}.rtpl-toast-on{opacity:1;transform:translateY(0)}.rtpl-toast-success{border-color:#4ecb71}.rtpl-toast-error{border-color:#ff5b5b;background:#32191b}.rtpl-toast-progress{border-color:#ffb300}
        .rtpl-ed-loading-msg{color:#ffd9a0;font:600 12px ui-monospace,monospace;letter-spacing:.5px}
        .rtpl-ed-loading-bar{position:relative;width:140px;height:4px;border-radius:3px;overflow:hidden;background:rgba(255,159,28,.2)}
        .rtpl-ed-loading-bar::before{content:"";position:absolute;top:0;left:0;height:100%;width:40%;background:#ff9f1c;border-radius:3px;will-change:transform;animation:rtpl-ind 1.1s linear infinite}
        @keyframes rtpl-ind{0%{transform:translateX(-110%)}100%{transform:translateX(360%)}}
        .rtpl-panel{width:344px;background:#10151b;border:1px solid #29333e;border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.48);font-size:13px;padding-bottom:12px;box-sizing:border-box}
        .rtpl-top{position:sticky;top:0;z-index:3}.rtpl-head{padding:13px 14px;background:#151c24;border-bottom:1px solid #29333e;border-radius:14px 14px 0 0;font-size:14px;letter-spacing:.1px;position:static;z-index:auto}.rtpl-account{position:static;z-index:auto}
        .rtpl-panel .rtpl-actions{padding:10px 12px 0}
        .rtpl-panel .rtpl-actions-row{gap:8px}
        .rtpl-panel .rtpl-actions-row .rtpl-add{min-height:36px;border-style:solid;border-radius:8px;font-weight:600}
        .rtpl-panel .rtpl-actions-row .rtpl-add:first-child{background:#3a86ff;border-color:#3a86ff;color:#fff}
        .rtpl-panel .rtpl-actions-row .rtpl-add:first-child:hover{background:#2975ed}
        .rtpl-panel .rtpl-actions-row .rtpl-add:last-child{background:#18212b;border-color:#354352;color:#d7e0ea}
        .rtpl-panel .rtpl-tp{padding-bottom:10px}
        .rtpl-panel .rtpl-tp-input{background:#0c1116;border-color:#2d3946;border-radius:8px;padding:9px}
        .rtpl-panel .rtpl-tp-btns .rtpl-toggle{padding:7px 8px}
        .rtpl-panel .rtpl-tpl,.rtpl-panel .rtpl-dl,.rtpl-panel .rtpl-settings{margin:10px 12px 0;padding:0;border:1px solid #29333e;border-radius:10px;background:#141b22;overflow:hidden}
        .rtpl-panel .rtpl-tpl{border-top:1px solid #29333e}
        .rtpl-panel .rtpl-tpl-head,.rtpl-panel .rtpl-dl-head,.rtpl-panel .rtpl-settings-head{min-height:38px;box-sizing:border-box;margin:0;padding:10px 11px;color:#eef3f8;font-size:12px;font-weight:650}
        .rtpl-panel .rtpl-dl{border-top:1px solid #29333e}
        .rtpl-panel .rtpl-dl-body,.rtpl-panel .rtpl-globaltoggles{padding:4px 11px 11px}
        .rtpl-panel .rtpl-globaltoggles{gap:7px;color:#c4ced9}
        .rtpl-panel .rtpl-globaltoggles label{min-height:22px}
        .rtpl-panel .rtpl-hint{padding:0 11px 9px;color:#8f9dac;font-size:11px}
        .rtpl-panel .rtpl-list{padding:0 10px 10px;gap:7px}
        .rtpl-panel .rtpl-card{padding:8px;border-color:#2c3742;border-radius:8px;background:#10161c}
        .rtpl-panel .rtpl-card.rtpl-sel{border-color:#4c93ff;box-shadow:0 0 0 1px rgba(76,147,255,.3) inset}
        .rtpl-panel .rtpl-thumb{width:36px;height:36px}
        .rtpl-panel .rtpl-name{background:transparent;border-color:transparent;padding:2px 3px;font-weight:600}
        .rtpl-panel .rtpl-name:focus{border-color:#4c93ff;background:#0c1116}
        .rtpl-panel .rtpl-row2{margin-top:6px}
        .rtpl-panel .rtpl-op{font-size:11px;color:#94a2b2}
        .rtpl-panel .rtpl-toggle,.rtpl-panel .rtpl-cl-actions button{background:#18212a;border-color:#344150;color:#d9e3ed;border-radius:7px}
        .rtpl-panel .rtpl-toggle:hover,.rtpl-panel .rtpl-cl-actions button:hover{background:#222d38}
        .rtpl-panel .rtpl-num input,.rtpl-panel .rtpl-g-panstep,.rtpl-panel .rtpl-g-tpcap,.rtpl-panel .rtpl-g-scale{background:#0c1116;border-color:#2d3946;border-radius:6px;color:#e7edf5}
        .rtpl-panel .rtpl-g-scale{min-width:0;flex:1;padding:4px 6px}

        .rtpl-panel .rtpl-info{border-color:#617388;color:#d1dbe6}
        @media (max-width:600px){
            .rtpl-fab{width:48px;height:48px;font-size:21px}
            .rtpl-panel{width:calc(100vw - 16px);max-width:calc(100vw - 16px);max-height:calc(100dvh - 16px);border-radius:12px;overscroll-behavior:contain}
            .rtpl-panel .rtpl-tpl,.rtpl-panel .rtpl-dl,.rtpl-panel .rtpl-settings{margin-left:8px;margin-right:8px}
            .rtpl-panel .rtpl-actions{padding-left:10px;padding-right:10px}
            .rtpl-panel .rtpl-actions-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
            .rtpl-panel .rtpl-actions-row .rtpl-add{min-width:0;min-height:42px;padding:6px 4px;white-space:normal;font-size:11px;line-height:1.15}
            .rtpl-panel .rtpl-tp-btns{gap:6px}
            .rtpl-panel .rtpl-g-cmrow{flex-wrap:wrap}
            .rtpl-editor{inset:8px;max-height:calc(100dvh - 16px);border-radius:10px}
            .rtpl-ed-head{padding:10px;gap:8px;align-items:flex-start;flex-wrap:wrap;border-radius:10px 10px 0 0}
            .rtpl-ed-title{width:100%;min-width:0}
            .rtpl-ed-headbtns{width:100%;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
            .rtpl-ed-headbtns .rtpl-toggle,.rtpl-ed-headbtns .rtpl-x{min-width:0;padding:6px 3px;font-size:11px}
            .rtpl-ed-zoomv{display:flex;align-items:center;justify-content:center;min-width:0;font-size:10px}
            .rtpl-ed-controls{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:10px;align-items:stretch;overflow:auto}
            .rtpl-ed-controls > *{min-width:0}
            .rtpl-ed-ctl select,.rtpl-ed-ctl input{width:100%;box-sizing:border-box}
            .rtpl-ed-import,.rtpl-ed-palbtn,.rtpl-ed-view{width:100%;min-height:36px}
            .rtpl-ed-preset-save,.rtpl-ed-preset-del{align-self:stretch;padding:5px}
            .rtpl-ed-transform{grid-column:1/-1;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
            .rtpl-ed-transform .rtpl-toggle{min-width:0;white-space:normal;line-height:1.15;padding:6px 4px}
            .rtpl-ed-resize{grid-column:1/-1;flex-wrap:wrap;gap:6px}
            .rtpl-ed-resize .rtpl-ed-ctl{flex:1 1 calc(50% - 3px)}
            .rtpl-ed-resize .rtpl-ed-w,.rtpl-ed-resize .rtpl-ed-h{width:100%}
            .rtpl-ed-resize .rtpl-ed-x{display:none}
            .rtpl-ed-lockaspect{flex:1 1 auto;padding-bottom:0}
            .rtpl-ed-reset{flex:1 1 auto}
            .rtpl-ed-view{grid-column:1/-1}
            .rtpl-ed-apply{grid-column:1/-1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-left:0}
            .rtpl-ed-apply .rtpl-add{width:100%;min-width:0;padding:7px 4px;white-space:normal;font-size:11px;line-height:1.15}
            .rtpl-ed-palette{padding:10px}
            .rtpl-ed-palhead{flex-wrap:wrap}
            .rtpl-ed-pal-search{order:1;flex-basis:100%}
            .rtpl-ed-pal-grid{max-height:140px}
            .rtpl-ed-palcell{width:calc(50% - 3px);min-width:0}
            .rtpl-ed-stage{gap:8px;padding:8px}
            .rtpl-ed-stage:not(.rtpl-mode-slider){flex-direction:column}
            .rtpl-mode-slider .rtpl-ed-pane{inset:8px}
            .rtpl-mode-slider .rtpl-ed-handle{top:8px;bottom:8px;left:calc(8px + (100% - 16px) * var(--split) / 100)}
            .rtpl-toast{right:8px;bottom:max(8px,env(safe-area-inset-bottom));max-width:calc(100vw - 16px)}
        }
        .rtpl-head-actions button:not(.rtpl-x){width:19px;height:19px;padding:0;border:1px solid #526171;border-radius:50%;background:transparent;color:#cbd6e2;cursor:pointer;font-size:12px;line-height:17px}
        .rtpl-head-actions .rtpl-active{border-color:#4c93ff;background:#234a7f;color:#fff}
        .rtpl-panel.rtpl-light,.rtpl-panel.rtpl-light *,.rtpl-editor.rtpl-light,.rtpl-editor.rtpl-light *{color:#000!important}
        .rtpl-panel.rtpl-light button,.rtpl-editor.rtpl-light button,.rtpl-panel.rtpl-light select,.rtpl-editor.rtpl-light select,.rtpl-panel.rtpl-light input,.rtpl-editor.rtpl-light input{background:#fff!important;color:#000!important;border-color:#aebdcb!important}
        .rtpl-panel.rtpl-light .rtpl-add,.rtpl-editor.rtpl-light .rtpl-add,.rtpl-panel.rtpl-light .rtpl-actions-row .rtpl-add:first-child,.rtpl-panel.rtpl-light .rtpl-actions-row .rtpl-add:last-child{background:#e8f2ff!important;color:#000!important;border-color:#88add5!important}
        .rtpl-panel.rtpl-light .rtpl-toggle.rtpl-active{background:#d9eaff!important;color:#000!important;border-color:#6d9fd4!important}
        .rtpl-panel.rtpl-light .rtpl-cl-sort,.rtpl-panel.rtpl-light .rtpl-cl-actions button{background:#fff!important;color:#000!important;border-color:#aebdcb!important}
        .rtpl-panel.rtpl-light .rtpl-cl-sortrow,.rtpl-panel.rtpl-light .rtpl-cl-head,.rtpl-panel.rtpl-light .rtpl-cl-row,.rtpl-panel.rtpl-light .rtpl-cc,.rtpl-panel.rtpl-light .rtpl-muted,.rtpl-panel.rtpl-light .rtpl-hint,.rtpl-panel.rtpl-light .rtpl-dim{color:#000!important}        .rtpl-fab.rtpl-light,.rtpl-toast.rtpl-light,.rtpl-share-dialog.rtpl-light,.rtpl-share-dialog.rtpl-light *,.rtpl-walk-root.rtpl-light,.rtpl-walk-root.rtpl-light *{color:#000!important}        .rtpl-fab.rtpl-light{background:#f8fbff;color:#1d4f91;border:1px solid #b8c7d9}
        .rtpl-toast.rtpl-light{background:#f8fbff;color:#172033;border-color:#c4d0dd}
        .rtpl-panel.rtpl-light,.rtpl-editor.rtpl-light{color-scheme:light;background:#f8fbff;color:#172033;border-color:#c4d0dd;box-shadow:0 12px 32px rgba(30,55,80,.18)}
        .rtpl-light .rtpl-top,.rtpl-light .rtpl-head,.rtpl-light .rtpl-account,.rtpl-light .rtpl-ed-head{background:#eef4fa;color:#172033;border-color:#c4d0dd}
        .rtpl-light .rtpl-actions,.rtpl-light .rtpl-tpl,.rtpl-light .rtpl-settings,.rtpl-light .rtpl-ed-controls,.rtpl-light .rtpl-ed-palette{background:#f8fbff;color:#172033;border-color:#d4dee8}
        .rtpl-light .rtpl-card,.rtpl-light .rtpl-toggle,.rtpl-light .rtpl-name,.rtpl-light .rtpl-num input,.rtpl-light .rtpl-tp-input,.rtpl-light .rtpl-g-cmrow select,.rtpl-light .rtpl-ed-ctl select,.rtpl-light .rtpl-ed-ctl input,.rtpl-light .rtpl-ed-pal-search,.rtpl-light .rtpl-ed-palcell{background:#fff;color:#172033;border-color:#c4d0dd}
        .rtpl-light .rtpl-add{background:#eef5ff;color:#174a89;border-color:#79a7df}
        .rtpl-light .rtpl-add:hover,.rtpl-light .rtpl-toggle:hover{background:#e1edf9}
        .rtpl-light .rtpl-muted,.rtpl-light .rtpl-hint,.rtpl-light .rtpl-dim,.rtpl-light .rtpl-ed-ctl,.rtpl-light .rtpl-ed-after-info,.rtpl-light .rtpl-ed-zoomv{color:#516477}
        .rtpl-light .rtpl-ed-stage,.rtpl-light .rtpl-ed-pane,.rtpl-light .rtpl-ed-canwrap{background:#e8eef5;border-color:#c4d0dd}
        .rtpl-light .rtpl-ed-palcell.rtpl-on{background:#e5f4e7;color:#173d22;border-color:#55a463}
        .rtpl-share-dialog.rtpl-light>div,.rtpl-walk-root.rtpl-light>div{background:#f8fbff!important;color:#172033!important;border-color:#c4d0dd!important}
        .rtpl-share-dialog.rtpl-light input,.rtpl-share-dialog.rtpl-light div[style*="background"]{background:#fff!important;color:#172033!important;border-color:#c4d0dd!important}        .rtpl-panel.rtpl-light .rtpl-card,.rtpl-panel.rtpl-light .rtpl-tpl,.rtpl-panel.rtpl-light .rtpl-dl,.rtpl-panel.rtpl-light .rtpl-settings{background:#fff!important;color:#000!important;border-color:#c4d0dd!important}
        .rtpl-panel.rtpl-light .rtpl-tpl-head,.rtpl-panel.rtpl-light .rtpl-dl-head,.rtpl-panel.rtpl-light .rtpl-settings-head{background:#eef4fa!important;color:#000!important;border-color:#c4d0dd!important}
        .rtpl-panel.rtpl-light .rtpl-dl-body,.rtpl-panel.rtpl-light .rtpl-globaltoggles{background:#fff!important;color:#000!important}        .rtpl-panel.rtpl-light .rtpl-actions-row .rtpl-add:first-child{background:#3a86ff!important;color:#fff!important;border-color:#2873df!important}        .rtpl-panel.rtpl-light .rtpl-card.rtpl-sel{background:#dcecff!important;border-color:#1769c2!important;box-shadow:0 0 0 2px #1769c2 inset,0 0 0 1px #8fc2ff!important}        .rtpl-panel.rtpl-light .rtpl-caret,.rtpl-panel.rtpl-light .rtpl-icon{background:transparent!important;border-color:transparent!important;color:#000!important}        .rtpl-panel.rtpl-light .rtpl-tpl-caret,.rtpl-panel.rtpl-light .rtpl-dl-caret,.rtpl-panel.rtpl-light .rtpl-settings-caret{background:transparent!important;border-color:transparent!important;color:#000!important}        `;
        const style = document.createElement("style");
        style.textContent = css;
        document.head.appendChild(style);
    }

    const grayIdx = [1, 2, 3, 32, 4, 5];
    const EDITOR_PRESETS = {
        full: { label: "Full game palette", get: () => PALETTE },
        free: { label: "Free colors", get: () => PALETTE.filter((c) => c.index < PAID_PALETTE_INDEX) },
        mine: { label: "My (unlocked) colors", get: () => PALETTE.filter((c) => isColorUnlocked(c.index)) },
        gray: { label: "Grayscale", get: () => PALETTE.filter((c) => grayIdx.includes(c.index)) },
        bw: { label: "Black & white", get: () => PALETTE.filter((c) => c.index === 1 || c.index === 5) },
        rgb: { label: "RGB + black/white", get: () => PALETTE.filter((c) => [7, 13, 19, 1, 5].includes(c.index)) },
        cmyk: { label: "CMYK + black/white", get: () => PALETTE.filter((c) => [20, 27, 10, 1, 5].includes(c.index)) }
    };

    const DIFFUSION = {
        floyd: { div: 16, k: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
        atkinson: { div: 8, k: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]] },
        jjn: { div: 48, k: [[1, 0, 7], [2, 0, 5], [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3], [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1]] },
        stucki: { div: 42, k: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2], [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1]] },
        burkes: { div: 32, k: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2]] },
        sierra: { div: 32, k: [[1, 0, 5], [2, 0, 3], [-2, 1, 2], [-1, 1, 4], [0, 1, 5], [1, 1, 4], [2, 1, 3], [-1, 2, 2], [0, 2, 3], [1, 2, 2]] },
        sierraLite: { div: 4, k: [[1, 0, 2], [-1, 1, 1], [0, 1, 1]] }
    };
    const BAYER4 = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
    const BAYER8 = [
        [0, 32, 8, 40, 2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26],
        [12, 44, 4, 36, 14, 46, 6, 38], [60, 28, 52, 20, 62, 30, 54, 22],
        [3, 35, 11, 43, 1, 33, 9, 41], [51, 19, 59, 27, 49, 17, 57, 25],
        [15, 47, 7, 39, 13, 45, 5, 37], [63, 31, 55, 23, 61, 29, 53, 21]
    ];
    const ALGORITHMS = [
        ["none", "None (nearest)"], ["floyd", "Floyd–Steinberg"], ["atkinson", "Atkinson"],
        ["jjn", "Jarvis–Judice–Ninke"], ["stucki", "Stucki"], ["burkes", "Burkes"],
        ["sierra", "Sierra"], ["sierraLite", "Sierra Lite"], ["bayer4", "Ordered 4×4"], ["bayer8", "Ordered 8×8"]
    ];

    function ditherTo(src, w, h, set, algo, strength, scaleAlgorithm) {
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        applyScaleAlgorithm(ctx, scaleAlgorithm);
        ctx.drawImage(src, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        const s = strength;

        if (algo === "bayer4" || algo === "bayer8") {
            const m = algo === "bayer4" ? BAYER4 : BAYER8;
            const n = algo === "bayer4" ? 4 : 8;
            const denom = n * n;
            const amount = 64 * s;
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const i = (y * w + x) * 4;
                    if (d[i + 3] <= 128) { d[i + 3] = 0; continue; }
                    const bias = (m[y % n][x % n] / denom - 0.5) * amount;
                    const c = closestInSet(d[i] + bias, d[i + 1] + bias, d[i + 2] + bias, set);
                    d[i] = c.rgb[0]; d[i + 1] = c.rgb[1]; d[i + 2] = c.rgb[2]; d[i + 3] = 255;
                }
            }
            ctx.putImageData(imgData, 0, 0);
            return cv;
        }

        const kernel = DIFFUSION[algo];
        if (!kernel) {
            for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3] <= 128) { d[i + 3] = 0; continue; }
                const c = closestInSet(d[i], d[i + 1], d[i + 2], set);
                d[i] = c.rgb[0]; d[i + 1] = c.rgb[1]; d[i + 2] = c.rgb[2]; d[i + 3] = 255;
            }
            ctx.putImageData(imgData, 0, 0);
            return cv;
        }

        // The kernel as flat typed arrays: no destructuring per pixel (audit P-35).
        const kx = Int8Array.from(kernel.k, (k) => k[0]), ky = Int8Array.from(kernel.k, (k) => k[1]);
        const kf = Float32Array.from(kernel.k, (k) => k[2] / kernel.div);
        const rf = new Float32Array(w * h), gf = new Float32Array(w * h), bf = new Float32Array(w * h);
        for (let p = 0; p < w * h; p++) { rf[p] = d[p * 4]; gf[p] = d[p * 4 + 1]; bf[p] = d[p * 4 + 2]; }
        for (let y = 0; y < h; y++) {
            const ltr = (y % 2) === 0;
            for (let k = 0; k < w; k++) {
                const x = ltr ? k : (w - 1 - k);
                const p = y * w + x, i = p * 4;
                if (d[i + 3] <= 128) { d[i + 3] = 0; continue; }
                const c = closestInSet(rf[p], gf[p], bf[p], set);
                const er = (rf[p] - c.rgb[0]) * s, eg = (gf[p] - c.rgb[1]) * s, eb = (bf[p] - c.rgb[2]) * s;
                d[i] = c.rgb[0]; d[i + 1] = c.rgb[1]; d[i + 2] = c.rgb[2]; d[i + 3] = 255;
                for (let j = 0; j < kf.length; j++) {
                    const nx = x + (ltr ? kx[j] : -kx[j]), ny = y + ky[j];
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                    const np = ny * w + nx;
                    if (d[np * 4 + 3] <= 128) continue;
                    const f = kf[j];
                    rf[np] += er * f; gf[np] += eg * f; bf[np] += eb * f;
                }
            }
        }
        ctx.putImageData(imgData, 0, 0);
        return cv;
    }

    let editor = null;
    let editorState = null;
    let editorRedrawTimer = null;
    let editorView = "side";
    let editorSplit = 50;

    const editorColorSet = new Set(PALETTE.map((c) => c.index));

    let userPresets = [];

    async function importEditorImage(file, pasted = false) {
        const name = (file?.name || "pasted image").replace(/\.[^.]+$/, "") || "image";
        try {
            const prepared = await prepareImageFile(file);
            await editorSetSource(prepared.dataUrl, name, null, prepared.img);
            const action = pasted ? "Pasted" : "Loaded";
            showToast(prepared.scaled ? `${action} “${name}” at ${prepared.img.naturalWidth}×${prepared.img.naturalHeight}.` : `${action} “${name}”.`, "success");
        } catch (err) {
            WARN(pasted ? "editor paste failed" : "editor import failed", err);
            showToast(importError(file, err), "error", 7000);
        }
    }

    function buildEditor() {
        editor = document.createElement("div");
        editor.className = "rtpl-editor rtpl-hidden";
        const algoOpts = ALGORITHMS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
        const scaleOpts = SCALE_ALGORITHMS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
        editor.innerHTML = `
            <div class="rtpl-ed-head">
                <span class="rtpl-ed-title">Image editor — dither to palette</span>
                <div class="rtpl-ed-headbtns">
                    <button class="rtpl-toggle rtpl-ed-zoomout" title="Zoom out">🔍−</button>
                    <span class="rtpl-ed-zoomv">100%</span>
                    <button class="rtpl-toggle rtpl-ed-zoomin" title="Zoom in">🔍+</button>
                    <button class="rtpl-toggle rtpl-ed-fit">Fit</button>
                    <button class="rtpl-toggle rtpl-ed-oneone">1:1</button>
                    <button class="rtpl-toggle rtpl-ed-full">⛶ Fullscreen</button>
                    <button class="rtpl-x rtpl-ed-close" title="Close">✕</button>
                </div>
            </div>
            <div class="rtpl-ed-controls">
                <button class="rtpl-add rtpl-ed-import">Import image…</button>
                <input type="file" accept="image/*,.ase,.aseprite" class="rtpl-ed-file" hidden>
                <div class="rtpl-ed-transform"><button class="rtpl-toggle rtpl-ed-rotate-l" title="Rotate left" aria-label="Rotate left">↶</button><button class="rtpl-toggle rtpl-ed-rotate-r" title="Rotate right" aria-label="Rotate right">↷</button><button class="rtpl-toggle rtpl-ed-flip-h" title="Flip horizontally" aria-label="Flip horizontally">⇄</button><button class="rtpl-toggle rtpl-ed-flip-v" title="Flip vertically" aria-label="Flip vertically">⇅</button></div>
                <label class="rtpl-ed-ctl">Preset
                    <select class="rtpl-ed-preset"></select>
                </label>
                <button class="rtpl-toggle rtpl-ed-preset-save" title="Save current colors as a new preset">💾</button>
                <button class="rtpl-toggle rtpl-ed-preset-del" title="Delete the selected saved preset" disabled>🗑️</button>
                <button class="rtpl-toggle rtpl-ed-palbtn" title="Pick exactly which colors the dither may use">Colors</button>
                <label class="rtpl-ed-ctl">Dither
                    <select class="rtpl-ed-algo">${algoOpts}</select>
                </label>
                <label class="rtpl-ed-ctl">Resize sampling
                    <select class="rtpl-ed-scale">${scaleOpts}</select>
                </label>
                <label class="rtpl-ed-ctl">Strength <span class="rtpl-ed-strv">100%</span>
                    <input type="range" class="rtpl-ed-str" min="0" max="100" value="100">
                </label>
                <div class="rtpl-ed-resize">
                    <label class="rtpl-ed-ctl">Width<input type="number" class="rtpl-ed-w" min="1" max="8192"></label>
                    <span class="rtpl-ed-x">×</span>
                    <label class="rtpl-ed-ctl">Height<input type="number" class="rtpl-ed-h" min="1" max="8192"></label>
                    <label class="rtpl-ed-lockaspect"><input type="checkbox" class="rtpl-ed-aspect" checked> Lock ratio</label>
                    <button class="rtpl-toggle rtpl-ed-reset">Reset</button>
                </div>
                <button class="rtpl-toggle rtpl-ed-view">⇆ Side by side</button>
                <div class="rtpl-ed-apply">
                    <button class="rtpl-add rtpl-ed-download">Download</button>
                    <button class="rtpl-add rtpl-ed-new">Add as new template</button>
                    <button class="rtpl-add rtpl-ed-replace" disabled>Replace source template</button>
                </div>
            </div>
            <div class="rtpl-ed-palette">
                <div class="rtpl-ed-palhead">
                    <input type="search" class="rtpl-ed-pal-search" placeholder="Search colors…">
                    <button class="rtpl-toggle rtpl-ed-pal-all">All</button>
                    <button class="rtpl-toggle rtpl-ed-pal-none">None</button>
                    <span class="rtpl-ed-pal-count"></span>
                </div>
                <div class="rtpl-ed-pal-grid"></div>
            </div>
            <div class="rtpl-ed-stage" style="--split:50">
                <div class="rtpl-ed-pane rtpl-ed-pane-before"><div class="rtpl-ed-label">Before</div><div class="rtpl-ed-canwrap"><canvas class="rtpl-ed-before"></canvas></div><div class="rtpl-ed-empty">Click here to import an image — or use Edit on a template.</div></div>
                <div class="rtpl-ed-pane rtpl-ed-pane-after"><div class="rtpl-ed-label">After (<span class="rtpl-ed-after-info">—</span>)</div><div class="rtpl-ed-canwrap"><canvas class="rtpl-ed-after"></canvas></div><div class="rtpl-ed-loading"><div class="rtpl-ed-loading-msg">Loading…</div><div class="rtpl-ed-loading-bar"></div></div></div>
                <div class="rtpl-ed-handle"><div class="rtpl-ed-knob">⇆</div></div>
            </div>
        `;
        document.body.appendChild(editor);
        applyTheme();

        editor.querySelector(".rtpl-ed-close").addEventListener("click", closeEditor);
        editor.querySelector(".rtpl-ed-full").addEventListener("click", () => {
            if (document.fullscreenElement) document.exitFullscreen?.();
            else editor.requestFullscreen?.();
        });
        const fileInput = editor.querySelector(".rtpl-ed-file");
        editor.querySelector(".rtpl-ed-import").addEventListener("click", () => fileInput.click());
        editor.querySelector(".rtpl-ed-rotate-l").addEventListener("click", () => editorTransform("rotate-left"));
        editor.querySelector(".rtpl-ed-rotate-r").addEventListener("click", () => editorTransform("rotate-right"));
        editor.querySelector(".rtpl-ed-flip-h").addEventListener("click", () => editorTransform("flip-horizontal"));
        editor.querySelector(".rtpl-ed-flip-v").addEventListener("click", () => editorTransform("flip-vertical"));

        editor.querySelector(".rtpl-ed-empty").addEventListener("click", () => { if (!editorState) fileInput.click(); });
        fileInput.addEventListener("change", async (e) => {
            const f = e.target.files[0];
            if (f) await importEditorImage(f);
            fileInput.value = "";
        });
        window.addEventListener("paste", (e) => {
            if (!editor || editor.classList.contains("rtpl-hidden")) return;
            const items = [...(e.clipboardData?.items || [])];
            const imageItem = items.find((item) => /^image\//.test(item.type));
            const file = imageItem?.getAsFile() || [...(e.clipboardData?.files || [])].find(isImageFile);
            if (!file) return;
            e.preventDefault();
            importEditorImage(file, true);
        });
        editor.querySelector(".rtpl-ed-preset").addEventListener("change", (e) => applyPresetValue(e.target.value));
        editor.querySelector(".rtpl-ed-preset-save").addEventListener("click", saveCurrentPreset);
        editor.querySelector(".rtpl-ed-preset-del").addEventListener("click", deleteCurrentPreset);
        editor.querySelector(".rtpl-ed-algo").addEventListener("change", scheduleEditorRedraw);
        const editorScale = editor.querySelector(".rtpl-ed-scale");
        editorScale.value = gEditorScaleAlgorithm;
        editorScale.addEventListener("change", () => {
            gEditorScaleAlgorithm = editorScale.value; saveSettings(); drawBefore(); scheduleEditorRedraw();
        });

        const palPanel = editor.querySelector(".rtpl-ed-palette");
        editor.querySelector(".rtpl-ed-palbtn").addEventListener("click", () => palPanel.classList.toggle("rtpl-on"));
        editor.querySelector(".rtpl-ed-pal-all").addEventListener("click", () => setEditorColors(PALETTE.map((c) => c.index)));
        editor.querySelector(".rtpl-ed-pal-none").addEventListener("click", () => setEditorColors([]));
        editor.querySelector(".rtpl-ed-pal-search").addEventListener("input", (e) => {
            const q = e.target.value.trim().toLowerCase();
            for (const cell of editor.querySelectorAll(".rtpl-ed-pal-grid .rtpl-ed-palcell")) {
                const hit = !q || cell.dataset.name.includes(q) || `#${cell.dataset.ci}`.includes(q);
                cell.style.display = hit ? "" : "none";
            }
        });
        populateEditorPalette();
        rebuildPresetSelect();
        updatePalCount();
        const str = editor.querySelector(".rtpl-ed-str");
        str.addEventListener("input", () => {
            editor.querySelector(".rtpl-ed-strv").textContent = `${str.value}%`;
            scheduleEditorRedraw();
        });
        editor.querySelector(".rtpl-ed-download").addEventListener("click", editorDownload);
        editor.querySelector(".rtpl-ed-new").addEventListener("click", () => editorApply(false));
        editor.querySelector(".rtpl-ed-replace").addEventListener("click", () => {
            if (confirm("Replace the source template with this edited image? This overwrites the original and can't be undone.")) editorApply(true);
        });

        editor.querySelector(".rtpl-ed-zoomin").addEventListener("click", () => zoomAtPoint(editorState && editorState.zoom * 1.25));
        editor.querySelector(".rtpl-ed-zoomout").addEventListener("click", () => zoomAtPoint(editorState && editorState.zoom / 1.25));
        editor.querySelector(".rtpl-ed-fit").addEventListener("click", fitEditor);
        editor.querySelector(".rtpl-ed-oneone").addEventListener("click", () => zoomAtPoint(1));
        const stage = editor.querySelector(".rtpl-ed-stage");
        stage.addEventListener("wheel", (e) => {
            if (!editorState) return;
            e.preventDefault();
            zoomAtPoint(editorState.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY);
        }, { passive: false });

        const wraps = [...editor.querySelectorAll(".rtpl-ed-canwrap")];
        let syncing = false;
        for (const w of wraps) {
            w.addEventListener("scroll", () => {
                if (syncing) return;
                syncing = true;
                for (const o of wraps) if (o !== w) { o.scrollTop = w.scrollTop; o.scrollLeft = w.scrollLeft; }
                syncing = false;
            });
            attachEditorPan(w);
        }

        const wIn = editor.querySelector(".rtpl-ed-w");
        const hIn = editor.querySelector(".rtpl-ed-h");
        const aspectCb = editor.querySelector(".rtpl-ed-aspect");
        const clampDim = (v) => Math.max(1, Math.min(MAX_WORK_DIM, Math.round(v || 1)));
        wIn.addEventListener("change", () => {
            if (!editorState) return;
            const w = clampDim(parseInt(wIn.value)), h = aspectCb.checked ? Math.round(w * editorState.natH / editorState.natW) : editorState.h;
            const safe = safeWorkingSize(w, h); editorState.w = safe.w; editorState.h = safe.h;
            if (safe.scaled) showToast(`Editor size limited to ${safe.w}×${safe.h} to protect browser memory.`, "info");
            syncResizeInputs(); drawBefore(); deferredRedraw();
        });
        hIn.addEventListener("change", () => {
            if (!editorState) return;
            const h = clampDim(parseInt(hIn.value)), w = aspectCb.checked ? Math.round(h * editorState.natW / editorState.natH) : editorState.w;
            const safe = safeWorkingSize(w, h); editorState.w = safe.w; editorState.h = safe.h;
            if (safe.scaled) showToast(`Editor size limited to ${safe.w}×${safe.h} to protect browser memory.`, "info");
            syncResizeInputs(); drawBefore(); deferredRedraw();
        });
        editor.querySelector(".rtpl-ed-reset").addEventListener("click", () => {
            if (!editorState) return;
            const safe = safeWorkingSize(editorState.natW, editorState.natH);
            editorState.w = safe.w; editorState.h = safe.h; syncResizeInputs(); drawBefore(); deferredRedraw();
        });

        editor.querySelector(".rtpl-ed-view").addEventListener("click", (e) => {
            editorView = editorView === "side" ? "slider" : "side";
            applyEditorView(e.target);
        });
        attachSliderDrag(editor.querySelector(".rtpl-ed-stage"), editor.querySelector(".rtpl-ed-handle"));
    }

    function syncResizeInputs() {
        if (!editor || !editorState) return;
        editor.querySelector(".rtpl-ed-w").value = editorState.w;
        editor.querySelector(".rtpl-ed-h").value = editorState.h;
    }

    function applyEditorView(btn) {
        const stage = editor.querySelector(".rtpl-ed-stage");
        const slider = editorView === "slider";
        stage.classList.toggle("rtpl-mode-slider", slider);
        const b = btn || editor.querySelector(".rtpl-ed-view");
        b.textContent = slider ? "▥ Slider" : "⇆ Side by side";
    }

    function attachEditorPan(wrap) {
        let panning = false, sx, sy, sl, st;
        wrap.addEventListener("pointerdown", (e) => {
            if (editorView !== "side" || e.button !== 0) return;
            panning = true;
            sx = e.clientX; sy = e.clientY; sl = wrap.scrollLeft; st = wrap.scrollTop;
            try { wrap.setPointerCapture(e.pointerId); } catch (_) {}
            wrap.classList.add("rtpl-panning");
            e.preventDefault();
        });
        wrap.addEventListener("pointermove", (e) => {
            if (!panning) return;
            wrap.scrollLeft = sl - (e.clientX - sx);
            wrap.scrollTop = st - (e.clientY - sy);
        });
        const end = () => { panning = false; wrap.classList.remove("rtpl-panning"); };
        wrap.addEventListener("pointerup", end);
        wrap.addEventListener("pointercancel", end);
    }

    function attachSliderDrag(stage, handle) {
        const setFromClient = (clientX) => {
            const r = stage.getBoundingClientRect();
            editorSplit = clamp(((clientX - r.left) / r.width) * 100, 0, 100);
            stage.style.setProperty("--split", `${editorSplit}`);
        };
        let dragging = false;
        const down = (e) => { if (editorView !== "slider") return; dragging = true; handle.setPointerCapture?.(e.pointerId); setFromClient(e.clientX); e.preventDefault(); };
        const move = (e) => { if (dragging) setFromClient(e.clientX); };
        const up = () => { dragging = false; };
        handle.addEventListener("pointerdown", down);

        stage.addEventListener("pointerdown", (e) => { if (editorView === "slider" && e.target !== handle && !handle.contains(e.target)) { dragging = true; setFromClient(e.clientX); } });
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    }

    async function editorTransform(type) {
        if (!editorState) return;
        const source = editorState.srcImg;
        const name = editorState.name;
        const templateId = editorState.templateId;
        const canvas = document.createElement("canvas");
        const turn = type === "rotate-left" || type === "rotate-right";
        canvas.width = turn ? source.naturalHeight : source.naturalWidth;
        canvas.height = turn ? source.naturalWidth : source.naturalHeight;
        showEditorLoading(true);
        showToast("Transforming image…", "progress", 0);
        try {
            const ctx = canvas.getContext("2d");
            if (type === "rotate-left") { ctx.translate(0, canvas.height); ctx.rotate(-Math.PI / 2); }
            if (type === "rotate-right") { ctx.translate(canvas.width, 0); ctx.rotate(Math.PI / 2); }
            if (type === "flip-horizontal") { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
            if (type === "flip-vertical") { ctx.translate(0, canvas.height); ctx.scale(1, -1); }
            ctx.drawImage(source, 0, 0);
            const dataUrl = canvas.toDataURL("image/png");
            const image = await loadImage(dataUrl, name || "image");
            await editorSetSource(dataUrl, name, templateId, image);
            showToast("Image transformed.", "success");
        } catch (e) {
            WARN("editor transform failed", e);
            showEditorLoading(false);
            showToast("Could not transform this image.", "error", 7000);
        }
    }

    /** The inputs of the dithered result: equal keys mean the preview can be reused. */
    function editorResultKey() {
        return [editor.querySelector(".rtpl-ed-algo").value, editor.querySelector(".rtpl-ed-str").value, [...editorColorSet].sort((a, b) => a - b).join(","), editorState.w, editorState.h, gEditorScaleAlgorithm].join("|");
    }
    function ensureEditorResult() {
        if (!editorState.result || editorState.resultKey !== editorResultKey()) redrawEditor();
        return editorState.result;
    }

    function editorDownload() {
        if (!editorState || !ensureEditorResult()) return;
        const a = document.createElement("a");
        a.href = editorState.result.toDataURL("image/png");
        a.download = `${editorState.name || "template"}_${editorState.w}x${editorState.h}.png`;
        a.click();
    }

    function openEditor() {
        if (!editor) buildEditor();
        editor.classList.remove("rtpl-hidden");

        // In the app the profile arrives through "openplace:me" (audit P-57).
        if (!EMBEDDED) fetchUserColors().then(() => { if (editorState) redrawEditor(); }).catch(() => {});
    }
    function closeEditor() {
        if (document.fullscreenElement) document.exitFullscreen?.();
        editor?.classList.add("rtpl-hidden");
    }

    async function editorSetSource(dataUrl, name, templateId, loadedImg = null) {
        if (!editor) buildEditor();
        showEditorLoading(true);
        const img = loadedImg || await loadImage(dataUrl, name || "image");
        const w = img.naturalWidth, h = img.naturalHeight, safe = safeWorkingSize(w, h);
        editorState = { srcImg: img, natW: w, natH: h, w: safe.w, h: safe.h, zoom: 1, name: name || "edited", templateId: templateId ?? null };
        if (safe.scaled) showToast(`Large source ${w}×${h}; editing at ${safe.w}×${safe.h}.`, "info", 5000);
        editor.querySelector(".rtpl-ed-empty").style.display = "none";
        editor.querySelector(".rtpl-ed-replace").disabled = (templateId == null);
        syncResizeInputs();
        applyEditorView();
        drawBefore();
        deferredRedraw();

        requestAnimationFrame(fitEditor);
    }

    function applyEditorZoom() {
        if (!editorState) return;
        editorState.zoom = clampZoom(editorState.zoom);
        const z = editorState.zoom;
        const w = Math.max(1, Math.round(editorState.w * z));
        const h = Math.max(1, Math.round(editorState.h * z));
        for (const sel of [".rtpl-ed-before", ".rtpl-ed-after"]) {
            const c = editor.querySelector(sel);
            c.style.width = `${w}px`; c.style.height = `${h}px`;
        }
        const zl = editor.querySelector(".rtpl-ed-zoomv");
        if (zl) zl.textContent = `${Math.round(z * 100)}%`;
    }

    const editorWrap = () => editor.querySelector(".rtpl-ed-pane-after .rtpl-ed-canwrap");

    function wrapAtPoint(clientX, clientY) {
        if (clientX != null) {
            for (const w of editor.querySelectorAll(".rtpl-ed-canwrap")) {
                const r = w.getBoundingClientRect();
                if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return w;
            }
        }
        return editorWrap();
    }

    function computeFitZoom() {
        if (!editorState) return null;
        const wrap = editorWrap();
        const aw = wrap ? wrap.clientWidth : 0, ah = wrap ? wrap.clientHeight : 0;
        if (aw < 4 || ah < 4) return null;
        return Math.min(aw / editorState.w, ah / editorState.h) * 0.98;
    }

    function clampZoom(z) {
        const fit = computeFitZoom();
        const min = fit != null ? fit : 0.05;
        return Math.max(min, Math.min(64, z));
    }

    let fitEditorRetries = 0;
    function fitEditor() {
        if (!editorState) { fitEditorRetries = 0; return; }
        const fit = computeFitZoom();
        if (fit == null) {
            // A hidden editor never measures: stop after a few seconds (audit BUG-58).
            if (fitEditorRetries++ < 300) requestAnimationFrame(fitEditor);
            else fitEditorRetries = 0;
            return;
        }
        fitEditorRetries = 0;
        editorState.zoom = fit;
        applyEditorZoom();
    }

    function zoomAtPoint(targetZoom, clientX, clientY) {
        if (!editorState || !targetZoom) return;
        const ref = wrapAtPoint(clientX, clientY);
        const z1 = clampZoom(targetZoom);
        if (!ref) { editorState.zoom = z1; applyEditorZoom(); return; }
        const rect = ref.getBoundingClientRect();
        const vw = ref.clientWidth, vh = ref.clientHeight;
        let cx = clientX != null ? clientX - rect.left : vw / 2;
        let cy = clientY != null ? clientY - rect.top : vh / 2;
        cx = clamp(cx, 0, vw); cy = clamp(cy, 0, vh);

        const z0 = editorState.zoom;
        const cw0 = editorState.w * z0, ch0 = editorState.h * z0;
        const offX0 = cw0 < vw ? (vw - cw0) / 2 : -ref.scrollLeft;
        const offY0 = ch0 < vh ? (vh - ch0) / 2 : -ref.scrollTop;
        const fracX = cw0 > 0 ? (cx - offX0) / cw0 : 0.5;
        const fracY = ch0 > 0 ? (cy - offY0) / ch0 : 0.5;

        editorState.zoom = z1;
        applyEditorZoom();

        const cw1 = editorState.w * z1, ch1 = editorState.h * z1;
        if (cw1 > vw) ref.scrollLeft = clamp(fracX * cw1 - cx, 0, cw1 - vw);
        if (ch1 > vh) ref.scrollTop = clamp(fracY * ch1 - cy, 0, ch1 - vh);
    }

    function drawBefore() {
        if (!editorState) return;
        const bc = editor.querySelector(".rtpl-ed-before");
        bc.width = editorState.w; bc.height = editorState.h;
        const ctx = bc.getContext("2d");
        applyScaleAlgorithm(ctx, gEditorScaleAlgorithm);
        ctx.clearRect(0, 0, bc.width, bc.height);
        ctx.drawImage(editorState.srcImg, 0, 0, editorState.w, editorState.h);
        applyEditorZoom();
    }

    function scheduleEditorRedraw() {
        clearTimeout(editorRedrawTimer);
        editorRedrawTimer = setTimeout(deferredRedraw, 120);
    }

    function showEditorLoading(on) {
        const el = editor && editor.querySelector(".rtpl-ed-loading");
        if (el) el.classList.toggle("rtpl-on", !!on);
    }

    function deferredRedraw() {
        if (!editorState) return;
        showEditorLoading(true);
        requestAnimationFrame(() => requestAnimationFrame(() => {
            try { redrawEditor(); } finally { showEditorLoading(false); }
        }));
    }

    function populateEditorPalette() {
        const grid = editor.querySelector(".rtpl-ed-pal-grid");
        grid.innerHTML = "";
        for (const c of PALETTE) {
            const cell = document.createElement("button");
            cell.type = "button";
            cell.className = "rtpl-ed-palcell" + (editorColorSet.has(c.index) ? " rtpl-on" : "");
            cell.dataset.ci = c.index;
            cell.dataset.name = c.name.toLowerCase();
            const rgb = `rgb(${c.rgb[0]},${c.rgb[1]},${c.rgb[2]})`;
            cell.innerHTML = `<span class="rtpl-sw" style="background:${rgb}"></span>` +
                `<span class="rtpl-ed-palname">#${c.index} ${escapeHtml(c.name)}</span>` +
                `<span class="rtpl-ed-palchk">✓</span>`;
            cell.addEventListener("click", () => {
                if (editorColorSet.has(c.index)) editorColorSet.delete(c.index); else editorColorSet.add(c.index);
                cell.classList.toggle("rtpl-on", editorColorSet.has(c.index));
                updatePalCount(); updatePresetSelection(); deferredRedraw();
            });
            grid.appendChild(cell);
        }
    }
    function syncPaletteChecks() {
        if (!editor) return;
        for (const cell of editor.querySelectorAll(".rtpl-ed-pal-grid .rtpl-ed-palcell")) {
            cell.classList.toggle("rtpl-on", editorColorSet.has(Number(cell.dataset.ci)));
        }
    }
    function updatePalCount() {
        if (!editor) return;
        const btn = editor.querySelector(".rtpl-ed-palbtn");
        if (btn) btn.textContent = `Colors (${editorColorSet.size})`;
        const el = editor.querySelector(".rtpl-ed-pal-count");
        if (el) el.textContent = `${editorColorSet.size} / ${PALETTE.length} enabled`;
    }
    function setEditorColors(indices) {
        editorColorSet.clear();
        for (const i of indices) editorColorSet.add(i);
        syncPaletteChecks(); updatePalCount(); updatePresetSelection(); deferredRedraw();
    }

    const setKeyOf = (indices) => [...indices].map(Number).sort((a, b) => a - b).join(",");
    function presetOptionsHtml() {
        let h = Object.entries(EDITOR_PRESETS).map(([k, p]) => `<option value="b:${k}">${escapeHtml(p.label)}</option>`).join("");
        if (userPresets.length) {
            h += `<optgroup label="Saved">` +
                userPresets.map((p, i) => `<option value="u:${i}">★ ${escapeHtml(p.name)}</option>`).join("") +
                `</optgroup>`;
        }
        h += `<option value="custom">Custom…</option>`;
        return h;
    }
    function rebuildPresetSelect() {
        const sel = editor && editor.querySelector(".rtpl-ed-preset");
        if (!sel) return;
        sel.innerHTML = presetOptionsHtml();
        updatePresetSelection();
    }

    function matchPresetValue() {
        const cur = setKeyOf([...editorColorSet]);
        for (const [k, p] of Object.entries(EDITOR_PRESETS)) {
            if (setKeyOf(p.get().map((c) => c.index)) === cur) return `b:${k}`;
        }
        for (let i = 0; i < userPresets.length; i++) {
            if (setKeyOf(userPresets[i].colors) === cur) return `u:${i}`;
        }
        return "custom";
    }
    function updatePresetSelection() {
        const sel = editor && editor.querySelector(".rtpl-ed-preset");
        if (!sel) return;
        const v = matchPresetValue();
        sel.value = v;
        const delBtn = editor.querySelector(".rtpl-ed-preset-del");
        if (delBtn) delBtn.disabled = !v.startsWith("u:");
    }
    function applyPresetValue(v) {
        if (v === "custom") { updatePresetSelection(); return; }
        if (v.startsWith("b:")) { const p = EDITOR_PRESETS[v.slice(2)]; if (p) setEditorColors(p.get().map((c) => c.index)); }
        else if (v.startsWith("u:")) { const p = userPresets[Number(v.slice(2))]; if (p) setEditorColors(p.colors); }
    }
    function saveCurrentPreset() {
        const colors = [...editorColorSet];
        const key = setKeyOf(colors);
        const builtIn = Object.entries(EDITOR_PRESETS).find(([, p]) => setKeyOf(p.get().map((c) => c.index)) === key);
        if (builtIn) {
            showToast(`This is already the built-in “${builtIn[1].label}” preset.`, "info");
            return;
        }
        const duplicate = userPresets.find((p) => setKeyOf(p.colors) === key);
        if (duplicate) {
            showToast(`These colors are already saved as “${duplicate.name}”.`, "info");
            return;
        }
        const name = (prompt("Save these colors as a preset — name:") || "").trim();
        if (!name) return;
        const existing = userPresets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
        if (existing >= 0) {
            if (!confirm(`Replace “${userPresets[existing].name}” with these colors?`)) return;
            userPresets[existing] = { name, colors };
        } else userPresets.push({ name, colors });
        saveUserPresets();
        rebuildPresetSelect();
    }
    function deleteCurrentPreset() {
        const v = matchPresetValue();
        if (!v.startsWith("u:")) return;
        const i = Number(v.slice(2));
        if (!confirm(`Delete saved preset "${userPresets[i].name}"?`)) return;
        userPresets.splice(i, 1);
        saveUserPresets();
        rebuildPresetSelect();
    }

    function redrawEditor() {
        if (!editorState) return;
        const set = PALETTE.filter((c) => editorColorSet.has(c.index));
        const algo = editor.querySelector(".rtpl-ed-algo").value;
        const strength = Number(editor.querySelector(".rtpl-ed-str").value) / 100;
        if (!set.length) { editor.querySelector(".rtpl-ed-after-info").textContent = "no colors"; return; }
        const out = ditherTo(editorState.srcImg, editorState.w, editorState.h, set, algo, strength, gEditorScaleAlgorithm);
        editorState.result = out;
        editorState.resultKey = editorResultKey();
        const ac = editor.querySelector(".rtpl-ed-after");
        ac.width = editorState.w; ac.height = editorState.h;
        ac.getContext("2d").drawImage(out, 0, 0);
        editor.querySelector(".rtpl-ed-after-info").textContent = `${editorState.w}×${editorState.h}, ${set.length} colors`;
        applyEditorZoom();
    }

    async function editorApply(replace) {
        if (!editorState || !ensureEditorResult()) return;
        const dataUrl = editorState.result.toDataURL("image/png");
        if (replace && editorState.templateId != null) {
            const t = getTpl(editorState.templateId);
            if (t) {
                const img = await loadImage(dataUrl);

                t.dataUrl = dataUrl;
                t.naturalW = img.naturalWidth; t.naturalH = img.naturalHeight;
                t.w = t.naturalW; t.h = t.naturalH;
                t.gx = wrapHorizontal(t.gx);
                t.gy = clamp(t.gy, 0, WORLD_PIXELS - t.h);
                resetTemplateCaches(t);
                t._imgEl = img; t._imgPromise = null;
                await queueTemplateRender(t);
                renderPanel(); updateOverlay(); storeSet();
            }
        } else {
            const placement = lastPixel ? [gpxToLng(lastPixel.gx), gpyToLat(lastPixel.gy)] : null;
            await addTemplateFromDataUrl(dataUrl, `${editorState.name} (dithered)`, placement);
        }
        closeEditor();
    }

    function waitForMap() {
        return new Promise((res) => {
            const check = () => {
                const m = pageWin.map || pageWin.globalThis?.map;
                if (m && typeof m.addSource === "function") { res(m); return true; }
                return false;
            };
            if (check()) return;
            const iv = setInterval(() => { if (check()) clearInterval(iv); }, 250);
        });
    }

    // MapLibre refuses addSource/addLayer only while the style OBJECT is
    // still loading ("Style is not done loading" — style._loaded false,
    // i.e. a fresh page or a theme's style swap). isStyleLoaded() is far
    // stricter: it also waits for every TILE of every source, which right
    // after a pan/zoom or behind slow satellite fetches can take
    // arbitrarily long — imports looked stuck on "Decoding…" behind it.
    function styleAcceptsLayers(m) {
        try { const s = m && m.style; return !!s && s._loaded !== false; } catch (_) { return true; }
    }

    function whenStyleReady(m) {
        return new Promise((res) => {
            if (styleAcceptsLayers(m)) return res();
            let iv = 0;
            const done = () => { m.off("styledata", done); m.off("idle", done); m.off("load", done); clearInterval(iv); res(); };
            m.on("load", done);
            m.on("idle", done);
            m.on("styledata", done);
            iv = setInterval(() => { if (styleAcceptsLayers(m)) done(); }, 100);
        });
    }

    let deferredLayerRenderToken = 0;
    const deferLayerRender = (fn) => {
        if (typeof requestIdleCallback === "function") requestIdleCallback(fn, { timeout: 250 });
        else setTimeout(fn, 40);
    };

    async function reAddAllLayers() {
        if (!map) return;
        const token = ++deferredLayerRenderToken;
        const deferred = [];
        for (const t of templates) {
            t._tiles = new Map();
            t._dotTiles = new Map();
            t._inViewport = false;
            // Newer version: in-flight renders of the previous pass abort.
            t._renderVersion = (t._renderVersion || 0) + 1;
            if (!templateInViewport(t)) continue;
            if (largeDotTemplate(t)) deferred.push(t);
            else {
                await queueTemplateRender(t);
                if (token !== deferredLayerRenderToken) return; // a newer pass took over
            }
        }
        if (!deferred.length) return;
        let index = 0;
        const renderNext = async () => {
            if (!map || token !== deferredLayerRenderToken) return;
            const t = deferred[index++];
            showToast(`Loading large template ${index} of ${deferred.length}…`, "progress", 0);
            try { await queueTemplateRender(t); } catch (e) { WARN("large template render failed", e); }
            if (index < deferred.length) deferLayerRender(renderNext);
            else showToast("Large templates loaded.", "success", 3000);
        };
        deferLayerRender(renderNext);
    }

    // One re-add per burst: a page setStyle() plus the style.load it fires
    // (or the rebuild it triggers) must not start two passes.
    let reAddAllLayersTimer = 0;
    function scheduleReAddAllLayers() {
        clearTimeout(reAddAllLayersTimer);
        reAddAllLayersTimer = setTimeout(() => {
            reAddAllLayersTimer = 0;
            if (map) reAddAllLayers().then(updateOverlay).catch((e) => WARN("re-adding layers failed", e));
        }, 0);
    }

    // ---- The page's style swaps ----------------------------------------
    // openplace's setUpMapLayers() calls map.setStyle(style, { diff: true,
    // transformStyle }) on every style.load and on theme/satellite changes,
    // and its transformStyle copies EVERY previous source into the next
    // style. MapLibre's diff (Style.setState) deep-clones that next style;
    // our canvas sources serialize with the live <canvas> element, cloning
    // walks the DOM graph until "Maximum call stack size exceeded", MapLibre
    // rebuilds the style from scratch, the rebuild fires style.load, the page
    // calls setStyle again… an endless rebuild loop (the page's
    // "getStyle() is undefined" TypeError and our "Style is not done loading"
    // on every turn, and a map that never stops reloading). So take our
    // sources and layers off the map before the page's setStyle runs, and
    // put them back once it is done.
    const guardedSetStyleMaps = new WeakSet();
    function guardHostSetStyle(m) {
        if (!m || typeof m.setStyle !== "function" || guardedSetStyleMaps.has(m)) return;
        guardedSetStyleMaps.add(m);
        const original = m.setStyle;
        m.setStyle = function (...args) {
            // setStyle(null) is how map.remove() tears the map down: nothing to lift or re-add.
            if (args[0] == null) return original.apply(this, args);
            if (map === m && styleAcceptsLayers(m)) {
                for (const t of templates) { try { removeFilledTiles(t); removeDotLayer(t); } catch (e) { WARN("detaching layers failed", e); } }
            }
            try { return original.apply(this, args); }
            finally { if (map === m) scheduleReAddAllLayers(); }
        };
    }
    async function init() {

        await loadSettings();
        userPresets = await loadUserPresets();
        templates = await loadTemplates();
        if (templates.length) {
            nextId = templates.reduce((max, t) => Math.max(max, t.id), 0) + 1;
            selectedId = (templates.find((t) => !t.archived) || templates[0]).id;
        }

        buildUI();
        attachDropHandlers();
        attachPaletteSelectionTracking();
        renderPanel();
        templates.forEach(queueColorUsage);
        setStatus("Waiting for map…", "progress", 0);

        const first = await waitForMap();
        announceUpdate();
        // Embedded in the openplace frontend the host's own onboarding covers
        // templates — never auto-open the walkthrough on top of it (it stays
        // reachable via the panel's "?" button).
        if (!EMBEDDED) showWalkthrough();

        attachKeyboardPan();
        fetchUserColors();
        if (EMBEDDED) {
            // The app owns the profile: it hands over every /me it loads
            // (audit P13 — no 10 s poll, no account bar, no DOM mirror here).
            pageWin.addEventListener("openplace:me", (e) => applyMe(e.detail));
            // The app rebuilds its map after navigating away and back; follow
            // the new instance (audit BUG-55).
            pageWin.addEventListener("openplace:map", (e) => {
                const next = e.detail;
                if (next && next !== map) void bindMap(next);
                else if (!next) { map = null; setOffMap(true); }
            });
        } else {
            watchLiveChargeStatus();
            setInterval(fetchUserColors, 10_000);
            setInterval(updateAccountBar, 1000);
        }

        setInterval(() => { autoAnalyzeTick(); releaseIdleTemplates(); }, AUTO_INTERVAL);

        await bindMap(first);
    }

    let mapBindingToken = 0;
    /** Attach the overlay to a MapLibre instance (initial map, or the app's next one). */
    async function bindMap(m) {
        const token = ++mapBindingToken;
        map = m;
        // The app's own style swaps fire style.load, which re-adds the layers;
        // the guard only serves the legacy page's setStyle loop (audit OV-8).
        if (!EMBEDDED) guardHostSetStyle(m);
        LOG("map found, waiting for style…");
        await whenStyleReady(m);
        if (token !== mapBindingToken) return;
        LOG("map ready");
        setStatus("");
        setOffMap(false);

        buildOverlay();
        attachPickHandler();
        for (const t of templates) { t._tiles = new Map(); t._dotTiles = new Map(); t._inViewport = false; }
        await reAddAllLayers();
        for (const t of templates) if (templateCanBackgroundWork(t)) queueColorUsage(t);
        updateOverlay();
        autoAnalyzeTick();

        let zoomDebounce = null, viewportRenderTimer = null, viewportWorkTimer = null, viewportWorkVersion = 0;
        map.on("zoom", () => {
            clearTimeout(zoomDebounce);
            zoomDebounce = setTimeout(refreshTemplateModes, 120);
        });
        map.on("movestart", () => {
            viewportWorkVersion++;
            clearTimeout(viewportRenderTimer);
            clearTimeout(viewportWorkTimer);
        });
        map.on("moveend", () => {
            const version = viewportWorkVersion;
            clearTimeout(viewportRenderTimer);
            clearTimeout(viewportWorkTimer);
            viewportRenderTimer = setTimeout(() => {
                if (version !== viewportWorkVersion || map !== m || m.isMoving?.()) return; // the app may have dropped this map
                refreshViewportTemplateRenders();
                for (const t of templates) if (t._mode === "dots" && templateInViewport(t)) queueTemplateRender(t);
            }, 120);
            viewportWorkTimer = setTimeout(() => {
                if (version !== viewportWorkVersion || map !== m || m.isMoving?.()) return; // the app may have dropped this map
                for (const t of templates) if (templateCanBackgroundWork(t)) queueColorUsage(t);
                autoAnalyzeTick();
            }, 450);
        });

        map.on("style.load", () => { if (map === m) scheduleReAddAllLayers(); });
    }

    // Test hook (audit T-34): with window.__OPENPLACE_TEMPLATE_TEST__ = true
    // set before the file loads, the pure helpers are exposed and the script
    // stops here — no UI, no fetch hook, no listeners, no timers.
    if (TEST_MODE) {
        pageWin.__OPENPLACE_TEMPLATE_TEST_API__ = Object.freeze({
            version: SCRIPT_VERSION, embedded: EMBEDDED, TILE_SIZE, TILE_COUNT, WORLD_PIXELS, MAX_WORK_DIM, MAX_WORK_PIXELS, PALETTE,
            gpToTilePixel, parseCoords, coordString, lngToGpx, latToGpy, gpxToLng, gpyToLat,
            wrapHorizontal, unwrapHorizontalNear, safeWorkingSize, clamp, closestInSet, escapeHtml, cleanText,
            normalizeTemplateRecord, normalizeTemplateList, sanitizeSettings, sanitizePresets,
            encodeSharePayload, readShareCode, shareCodeFromText, normalizeSharePayload, shareIdentityOf,
            decodeAseprite, inflateZlib, stepMissingForColor, filterPaintBody,
            /** Replace the template list (for filterPaintBody). */
            setTemplates(list) { templates = list; },
            /** Render the cards of `list` into a detached .rtpl-panel host and return the host. */
            renderCards(list) {
                templates = list;
                const host = document.createElement("div");
                host.className = "rtpl-panel";
                panelBody = document.createElement("div");
                panelBody.className = "rtpl-list";
                host.appendChild(panelBody);
                renderPanel();
                return host;
            }
        });
        return;
    }

    const start = () => {
        if (standDownOnSpa()) return;
        setupPaintFilter(); // no-op when the document-start hook is in place
        init().catch((e) => WARN("init error", e));
    };
    if (document.readyState === "loading") {
        // Userscript at document-start: wrap fetch before the page keeps a
        // reference to it. standDownOnSpa() takes the hook out again.
        setupPaintFilter();
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
})();
