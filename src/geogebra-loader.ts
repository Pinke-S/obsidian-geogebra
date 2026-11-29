import {
	App,
	FileSystemAdapter,
	Notice,
	Platform,
	Plugin,
	TFile,
	normalizePath,
	requestUrl,
} from "obsidian";
import type { GeoGebraPluginSettings } from "./settings";
import { stripWikiTarget } from "./settings";
import { t } from "./i18n";

/**
 * Embedding strategy:
 * - Excalidraw / Web Viewer: desktop external pages use Electron <webview>
 * - drawio: local 127.0.0.1 for CSP isolation (we use file:// runtime HTML instead)
 *
 * Sizing (evidence-based, not guessed):
 * 1. Electron webview docs require `display:inline-flex` with explicit width/height.
 *    https://www.electronjs.org/docs/latest/api/webview-tag
 * 2. GeoGebra Apps API: `ggbApplet.setSize(w, h)` from the container box.
 *    https://geogebra.github.io/docs/reference/en/GeoGebra_Apps_API/
 */

export interface AppletOptions {
	settings: GeoGebraPluginSettings;
	height?: number;
	width?: number | string;
	appName?: GeoGebraPluginSettings["appName"];
	showToolBar?: boolean;
	showAlgebraInput?: boolean;
	showAlgebraView?: "auto" | "show" | "hide";
	showMenuBar?: boolean;
	allowStyleBar?: boolean;
	ggbBase64?: string;
	materialId?: string;
	fillContainer?: boolean;
	minX?: number;
	maxX?: number;
	minY?: number;
	maxY?: number;
	/** Local vault file to overwrite when the user clicks Save. */
	saveFile?: TFile;
	/** Cached PNG data URL used behind the webview and during PDF/print export. */
	initialSnapshot?: string;
	/** Called whenever a fresh PNG data URL snapshot is captured from the applet. */
	onSnapshot?: (dataUrl: string) => void;
}

export interface MountContext {
	plugin: Plugin;
}

export interface MountedApplet {
	el: HTMLElement;
	revoke: () => void;
	/** Export current construction as base64 .ggb (local applet only). */
	getBase64: () => Promise<string>;
	/** Write current construction back to saveFile, if available. */
	save: () => Promise<void>;
	/** Capture a PNG data URL of the current construction, if ready. */
	captureSnapshot: () => Promise<string | null>;
	canSave: boolean;
}

interface ElectronWebview extends HTMLElement {
	src: string;
	executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
}

export function resolveGgbFile(
	app: App,
	raw: string,
	sourcePath: string
): TFile {
	const name = stripWikiTarget(raw).replace(/\\/g, "/").replace(/^\.\//, "");
	if (!name) {
		throw new Error(t("loader.resolveGgbFile.NoFile"));
	}

	const fromLink = app.metadataCache.getFirstLinkpathDest(name, sourcePath);
	if (fromLink instanceof TFile) return fromLink;

	const byPath = app.vault.getAbstractFileByPath(normalizePath(name));
	if (byPath instanceof TFile) return byPath;

	// Prefer an explicit vault path over scanning the whole vault.
	throw new Error(t("loader.resolveGgbFile.FileNotFound", { raw }));
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
	const cleaned = b64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
	const binary = atob(cleaned);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes.buffer;
}

export function resolvedHeight(
	options: Pick<AppletOptions, "height" | "settings">
): number {
	return options.height ?? options.settings.height;
}

export function resolvedWidth(
	options: Pick<AppletOptions, "width" | "settings">
): number | "100%" {
	const raw = options.width ?? options.settings.width;
	if (raw === "100%" || raw === undefined || raw === null || raw === "") {
		return "100%";
	}
	if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
		return raw;
	}
	const asNum = Number(raw);
	if (Number.isFinite(asNum) && asNum > 0) {
		return asNum;
	}
	return "100%";
}

/**
 * Resolve final box size.
 * Image-like: `![[file|200]]` sets width only → height defaults to the same
 * value (square), not the plugin default height (e.g. 640).
 */
export function resolveEmbedBox(
	config: Pick<AppletOptions, "width" | "height" | "settings">
): { width: number | "100%"; height: number } {
	const rawW = config.width;
	const rawH = config.height;
	const hasExplicitWidth =
		rawW !== undefined &&
		rawW !== null &&
		rawW !== "" &&
		rawW !== "100%";
	const hasExplicitHeight =
		rawH !== undefined && Number(rawH) > 0 && Number.isFinite(Number(rawH));

	let width: number | "100%";
	if (hasExplicitWidth) {
		const n = typeof rawW === "number" ? rawW : Number(rawW);
		width = Number.isFinite(n) && n > 0 ? n : "100%";
	} else {
		width = resolvedWidth({
			width: rawW,
			settings: config.settings,
		});
	}

	let height: number;
	if (hasExplicitHeight) {
		height = Number(rawH);
	} else if (typeof width === "number") {
		height = width;
	} else {
		height = config.settings.height;
	}

	return { width, height };
}

/** Prefer an explicit height attribute only (do not treat width/alt as height). */
export function parseHeightHint(el: HTMLElement, fallback: number): number {
	const attr = el.getAttribute("height");
	if (!attr) return fallback;
	const match = attr.match(/(\d{2,4})/);
	if (!match) return fallback;
	const value = Number(match[1]);
	return Number.isFinite(value) && value > 80 ? value : fallback;
}

export function applyEmbedBoxSize(
	container: HTMLElement,
	width: number | "100%",
	height: number,
	fillContainer = false
): void {
	if (fillContainer) {
		container.addClass("geogebra-embed-fill");
		container.removeClass("geogebra-embed-fixed");
		container.removeClass("geogebra-embed-sized");
		container.setCssProps({
			"--geogebra-height": "100%",
			"--geogebra-width": "100%",
		});
		return;
	}

	container.addClass("geogebra-embed-fixed");
	container.removeClass("geogebra-embed-fill");
	const sized = typeof width === "number";
	container.toggleClass("geogebra-embed-sized", sized);
	container.setCssProps({
		"--geogebra-height": `${height}px`,
		"--geogebra-width": sized ? `${width}px` : "100%",
	});
}

export async function mountGeoGebraApplet(
	container: HTMLElement,
	options: AppletOptions,
	ctx: MountContext
): Promise<MountedApplet> {
	if (!Platform.isDesktopApp) {
		throw new Error(t("loader.mountGeoGebraApplet.UnsupportedPlatform"));
	}

	const adapter = ctx.plugin.app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) {
		throw new Error(t("loader.mountGeoGebraApplet.RemoteVault"));
	}

	const height = resolveEmbedBox(options).height;
	const width = resolveEmbedBox(options).width;

	container.empty();
	container.addClass("geogebra-embed");
	applyEmbedBoxSize(container, width, height, Boolean(options.fillContainer));

	const canSave = Boolean(options.saveFile && options.settings.showSaveButton);
	/** Host chrome owns Reset when Save is shown, so hide GeoGebra's corner reset icon. */
	const hostOwnsReset = canSave;
	const effectiveOptions: AppletOptions = hostOwnsReset
		? {
			...options,
			settings: { ...options.settings, showResetIcon: false },
		}
		: options;

	const status = container.createDiv({ cls: "geogebra-status geogebra-status-overlay" });
	status.setText(t("loader.mountGeoGebraApplet.Loading"));

	const stage = container.createDiv({ cls: "geogebra-stage" });

	const snapshotImg = stage.createEl("img", {
		cls: "geogebra-print-snapshot",
		attr: { alt: "" },
	});

	const webview = createWebviewElement();
	if (!webview) {
		throw new Error(t("loader.mountGeoGebraApplet.NoWebview"));
	}

	webview.addClass("geogebra-webview");
	webview.setAttribute("allowpopups", "");
	webview.setAttribute(
		"webpreferences",
		"autoplayPolicy=document-user-activation-required"
	);
	stage.appendChild(webview);

	await new Promise<void>((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			resolve();
		};
		// Hidden/off-screen export containers may throttle rAF; don't block mount.
		window.setTimeout(finish, 50);
		window.requestAnimationFrame(() =>
			window.requestAnimationFrame(finish)
		);
	});

	const measure = (): { w: number; h: number } => {
		const box = stage;
		const measuredW = Math.floor(
			box.clientWidth || box.getBoundingClientRect().width
		);
		const measuredH = Math.floor(
			box.clientHeight || box.getBoundingClientRect().height
		);
		const fallbackW = typeof width === "number" ? width : 700;
		const minW = typeof width === "number" ? 80 : 320;
		const w =
			measuredW > 0
				? Math.max(measuredW, minW)
				: Math.max(fallbackW, 80);
		const h = Math.max(measuredH > 0 ? measuredH : height, 120);
		return { w, h };
	};

	/**
	 * Electron webview-tag docs: use display:inline-flex + explicit px size.
	 * Never use display:block — guest content then fails to fill the host box.
	 */
	const applyWebviewBox = (w: number, h: number) => {
		webview.setCssProps({
			"--geogebra-webview-width": `${w}px`,
			"--geogebra-webview-height": `${h}px`,
		});
	};

	let { w: boxW, h: boxH } = measure();
	applyWebviewBox(boxW, boxH);

	const cleanups: Array<() => void> = [];
	let revoked = false;
	let webviewReady = false;
	let snapshotInFlight: Promise<string | null> | null = null;
	let lastSnapshotAt = 0;

	const applySnapshot = (dataUrl: string) => {
		if (!dataUrl || revoked || !snapshotImg.isConnected) return;
		snapshotImg.src = dataUrl;
		container.addClass("geogebra-has-snapshot");
	};
	if (options.initialSnapshot) {
		applySnapshot(options.initialSnapshot);
	}

	const clearStatus = () => {
		if (status.isConnected) status.remove();
	};

	const syncSize = () => {
		if (revoked || !webview.isConnected) return;
		const { w, h } = measure();
		boxW = w;
		boxH = h;

		applyWebviewBox(w, h);
		if (!webviewReady || w < 2 || h < 2) return;
		// GeoGebra Apps API setSize — official way to change applet pixel size.
		void webview
			.executeJavaScript(
				`(function(){
  var w=${w}, h=${h};
  try {
    if (window.ggbApplet && typeof window.ggbApplet.setSize === "function") {
      window.ggbApplet.setSize(w, h);
    }
  } catch (e) {}
  try { window.dispatchEvent(new Event("resize")); } catch (e) {}
  return {w:w,h:h,iw:window.innerWidth,ih:window.innerHeight};
})()`,
				false
			)
			.catch(() => undefined);
	};

	const captureSnapshot = async (): Promise<string | null> => {
		if (revoked || !webview.isConnected) return null;
		if (snapshotInFlight) return snapshotInFlight;

		snapshotInFlight = (async () => {
			try {
				const raw = await webview.executeJavaScript(
					`(function () {
  return new Promise(function (resolve) {
    var deadline = Date.now() + 15000;
    function finish(val) {
      if (typeof val === "string" && val.length > 0) {
        resolve(val.indexOf("data:") === 0 ? val : "data:image/png;base64," + val);
      } else {
        resolve(null);
      }
    }
    function grab(api) {
      try {
        if (typeof api.getPNGBase64 === "function") {
          var png = api.getPNGBase64(2, false);
          if (typeof png === "string" && png.length > 0) {
            finish(png);
            return;
          }
        }
      } catch (e) {}
      try {
        if (typeof api.getScreenshotBase64 === "function") {
          api.getScreenshotBase64(function (b64) { finish(b64); });
          return;
        }
      } catch (e) {}
      resolve(null);
    }
    function poll() {
      var hasHostReadyAttr = document.getElementById("ggb-host") !== null;
      var settled = !hasHostReadyAttr || document.documentElement.getAttribute("data-ggb-ready") === "1";
      var api = window.ggbApplet;
      if (api && settled && (typeof api.getPNGBase64 === "function" || typeof api.getScreenshotBase64 === "function")) {
        // Remote material iframes don't set data-ggb-ready; give them a short settle beat.
        if (!hasHostReadyAttr) {
          window.setTimeout(function () { grab(window.ggbApplet || api); }, 400);
        } else {
          grab(api);
        }
        return;
      }
      if (Date.now() >= deadline) {
        resolve(null);
        return;
      }
      window.setTimeout(poll, 150);
    }
    poll();
  });
})()`,
					false
				);
				if (typeof raw === "string" && raw.startsWith("data:image/")) {
					lastSnapshotAt = Date.now();
					applySnapshot(raw);
					options.onSnapshot?.(raw);
					return raw;
				}
				return null;
			} catch {
				return null;
			} finally {
				snapshotInFlight = null;
			}
		})();

		return snapshotInFlight;
	};

	const markReady = () => {
		webviewReady = true;
		clearStatus();
		syncSize();
		window.setTimeout(() => syncSize(), 300);
		window.setTimeout(() => syncSize(), 1000);
		void captureSnapshot();
	};

	const onWebviewBlur = () => {
		if (!webviewReady || Date.now() - lastSnapshotAt < 500) return;
		void captureSnapshot();
	};
	webview.addEventListener("blur", onWebviewBlur);
	cleanups.push(() => webview.removeEventListener("blur", onWebviewBlur));

	const onBeforePrint = () => {
		if (!webviewReady) return;
		void captureSnapshot();
	};
	window.addEventListener("beforeprint", onBeforePrint);
	cleanups.push(() => window.removeEventListener("beforeprint", onBeforePrint));

	const ro = new ResizeObserver(() => syncSize());
	ro.observe(stage);
	cleanups.push(() => ro.disconnect());

	const getBase64 = async (): Promise<string> => {
		if (revoked || !webview.isConnected) {
			throw new Error(t("loader.getBase64.Unmounted"));
		}
		const result = await webview.executeJavaScript(
			`(function () {
  return new Promise(function (resolve, reject) {
    try {
      var api = window.ggbApplet;
      if (!api || typeof api.getBase64 !== "function") {
        reject(new Error(${JSON.stringify(t("loader.getBase64.ApiNotReady"))}));
        return;
      }
      var done = false;
      var finish = function (value) {
        if (done) return;
        done = true;
        if (typeof value === "string" && value.length > 0) resolve(value);
        else reject(new Error(${JSON.stringify(t("loader.getBase64.EmptyResult"))}));
      };
      try {
        api.getBase64(function (b64) { finish(b64); });
      } catch (err) {
        try {
          finish(api.getBase64());
        } catch (err2) {
          reject(err2);
        }
      }
      window.setTimeout(function () {
        if (!done) reject(new Error(${JSON.stringify(t("loader.getBase64.Timeout"))}));
      }, 20000);
    } catch (e) {
      reject(e);
    }
  });
})()`,
			true
		);
		if (typeof result !== "string" || !result) {
			throw new Error(t("loader.getBase64.ExportFailed"));
		}
		return result;
	};

	const reset = async (): Promise<void> => {
		if (revoked || !webview.isConnected) {
			throw new Error(t("loader.reset.Unmounted"));
		}
		await webview.executeJavaScript(
			`(function () {
  var api = window.ggbApplet;
  if (!api || typeof api.reset !== "function") {
    throw new Error(${JSON.stringify(t("loader.reset.ApiNotReady"))});
  }
  api.reset();
  return true;
})()`,
			true
		);
		void captureSnapshot();
	};

	const save = async (): Promise<void> => {
		const file = options.saveFile;
		if (!file) {
			throw new Error(t("loader.save.NoLocalFile"));
		}
		const b64 = await getBase64();
		const buffer = base64ToArrayBuffer(b64);
		await ctx.plugin.app.vault.modifyBinary(file, buffer);
		await captureSnapshot();
	};

	const attachSideActions = () => {
		if (!canSave) return;
		/** Vertical stack under GeoGebra's style-bar toggle (graphics top-right). */
		const actions = container.createDiv({ cls: "geogebra-side-actions" });
		actions.setAttr("title", t("loader.sideActions.GroupTitle"));

		const resetBtn = actions.createEl("button", {
			cls: "geogebra-action-btn",
			text: t("loader.sideActions.Reset"),
			attr: {
				type: "button",
				title: t("loader.sideActions.ResetTitle"),
			},
		});
		const saveBtn = actions.createEl("button", {
			cls: "geogebra-action-btn",
			text: t("loader.sideActions.Save"),
			attr: {
				type: "button",
				title: t("loader.sideActions.SaveTitle", {
					path: options.saveFile?.path ?? ".ggb",
				}),
			},
		});

		let busy = false;
		const run = (
			btn: HTMLButtonElement,
			label: string,
			busyText: string,
			work: () => Promise<void>,
			okText: string,
			okNotice: string,
			failNotice: (message: string) => string
		) => {
			btn.addEventListener("click", (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				if (busy) return;
				busy = true;
				resetBtn.disabled = true;
				saveBtn.disabled = true;
				btn.setText(busyText);
				void (async () => {
					try {
						await work();
						new Notice(okNotice);
						btn.setText(okText);
						window.setTimeout(() => {
							if (btn.isConnected) btn.setText(label);
						}, 1200);
					} catch (error) {
						const message =
							error instanceof Error ? error.message : String(error);
						new Notice(failNotice(message));
						btn.setText(label);
					} finally {
						busy = false;
						if (resetBtn.isConnected) resetBtn.disabled = false;
						if (saveBtn.isConnected) saveBtn.disabled = false;
					}
				})();
			});
		};

		run(
			resetBtn,
			t("loader.sideActions.Reset"),
			t("loader.sideActions.Resetting"),
			reset,
			t("loader.sideActions.ResetDone"),
			t("loader.sideActions.ResetNotice", {
				name: options.saveFile?.name ?? "",
			}),
			(message) => t("loader.sideActions.ResetFailed", { message })
		);
		run(
			saveBtn,
			t("loader.sideActions.Save"),
			t("loader.sideActions.Saving"),
			save,
			t("loader.sideActions.Saved"),
			t("loader.sideActions.SaveNotice", {
				name: options.saveFile?.name ?? "",
			}),
			(message) => t("loader.sideActions.SaveFailed", { message })
		);
	};

	const finishMount = (): MountedApplet => {
		attachSideActions();
		return {
			el: webview,
			getBase64,
			save,
			captureSnapshot,
			canSave,
			revoke: () => {
				revoked = true;
				runCleanups(cleanups);
				webview.remove();
			},
		};
	};

	if (effectiveOptions.materialId && !effectiveOptions.ggbBase64) {
		webview.src = buildMaterialEmbedUrl(
			effectiveOptions.materialId,
			boxW,
			boxH,
			effectiveOptions
		);
		wireWebviewReady(webview, markReady, cleanups, () => revoked);
		return finishMount();
	}

	const html = buildAppletHtml(effectiveOptions, boxW, boxH);
	const runtime = await writeRuntimeHtml(ctx.plugin, adapter, html);
	cleanups.push(runtime.cleanup);

	webview.src = runtime.fileUrl;
	wireWebviewReady(webview, markReady, cleanups, () => revoked);

	const safety = window.setTimeout(() => markReady(), 8000);
	cleanups.push(() => window.clearTimeout(safety));

	return finishMount();
}

/** @deprecated use mountGeoGebraApplet */
export const mountGeoGebraIframe = mountGeoGebraApplet;

function createWebviewElement(): ElectronWebview | null {
	// Electron <webview>; cast because createEl typings only list standard HTML tags.
	const el = createEl("webview" as keyof HTMLElementTagNameMap) as unknown as ElectronWebview;
	if (el.tagName.toUpperCase() !== "WEBVIEW") {
		return null;
	}
	return el;
}

function wireWebviewReady(
	webview: ElectronWebview,
	onReady: () => void,
	cleanups: Array<() => void>,
	isRevoked: () => boolean
): void {
	let signaled = false;
	const markReady = () => {
		if (isRevoked() || signaled) return;
		signaled = true;
		onReady();
	};

	const onDomReady = () => {
		markReady();
	};
	webview.addEventListener("dom-ready", onDomReady);
	webview.addEventListener("did-finish-load", onDomReady);
	cleanups.push(() => {
		webview.removeEventListener("dom-ready", onDomReady);
		webview.removeEventListener("did-finish-load", onDomReady);
	});
}

function runCleanups(cleanups: Array<() => void>): void {
	for (const fn of cleanups.splice(0)) {
		try {
			fn();
		} catch {
			// ignore
		}
	}
}

async function writeRuntimeHtml(
	plugin: Plugin,
	adapter: FileSystemAdapter,
	html: string
): Promise<{ fileUrl: string; cleanup: () => void }> {
	const pluginDirName = plugin.manifest.dir;
	if (!pluginDirName) {
		throw new Error(t("loader.writeRuntimeHtml.NoPluginDir"));
	}

	const runtimeDir = normalizePath(`${pluginDirName}/.runtime`);
	try {
		await adapter.mkdir(runtimeDir);
	} catch {
		// Directory may already exist.
	}

	const fileName = `ggb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`;
	const relativePath = normalizePath(`${runtimeDir}/${fileName}`);
	await adapter.write(relativePath, html);

	try {
		const listed = await adapter.list(runtimeDir);
		const stale = listed.files
			.filter((name) => {
				const base = name.split("/").pop() ?? name;
				return base.startsWith("ggb-") && base.endsWith(".html");
			})
			.sort()
			.reverse()
			.slice(20);
		for (const path of stale) {
			try {
				await adapter.remove(path);
			} catch {
				// ignore
			}
		}
	} catch {
		// ignore pruning failures
	}

	const absolutePath = adapter.getFullPath(relativePath);
	return {
		fileUrl: pathToFileUrl(absolutePath),
		cleanup: () => {
			// Delay removal slightly so cloned print/export views do not hit a missing file.
			window.setTimeout(() => {
				void adapter.remove(relativePath).catch(() => undefined);
			}, 5000);
		},
	};
}

/** Build a file:// URL without importing Node's url module. */
function pathToFileUrl(absolutePath: string): string {
	const normalized = absolutePath.replace(/\\/g, "/");
	const prefixed = /^[A-Za-z]:\//.test(normalized)
		? `/${normalized}`
		: normalized.startsWith("/")
			? normalized
			: `/${normalized}`;
	return `file://${encodeURI(prefixed).replace(/#/g, "%23")}`;
}

function buildMaterialEmbedUrl(
	materialId: string,
	width: number,
	height: number,
	options: AppletOptions
): string {
	const { settings } = options;
	const ai = (options.showAlgebraInput ?? settings.showAlgebraInput)
		? "true"
		: "false";
	const stb = (options.showToolBar ?? settings.showToolBar) ? "true" : "false";
	const smb = (options.showMenuBar ?? settings.showMenuBar) ? "true" : "false";
	return (
		`https://www.geogebra.org/material/iframe/id/${encodeURIComponent(materialId)}` +
		`/width/${width}/height/${height}/border/888888` +
		`/rc/${settings.enableRightClick}/ai/${ai}/sdz/${settings.enableShiftDragZoom}` +
		`/smb/${smb}/stb/${stb}/stbh/false/ld/false/sri/${settings.showResetIcon}`
	);
}

/**
 * Guest page: fixed design size at inject, then setSize from host + local
 * ResizeObserver on #ggb-host (GeoGebra Apps API pattern).
 */
function buildAppletHtml(
	options: AppletOptions,
	width: number,
	height: number
): string {
	const { settings } = options;
	const showAlgebraView =
		options.showAlgebraView ?? settings.showAlgebraView;
	const allowStyleBar = options.allowStyleBar ?? settings.allowStyleBar;

	const params: Record<string, unknown> = {
		appName: options.appName ?? settings.appName,
		width,
		height,
		showToolBar: options.showToolBar ?? settings.showToolBar,
		showAlgebraInput: options.showAlgebraInput ?? settings.showAlgebraInput,
		showMenuBar: options.showMenuBar ?? settings.showMenuBar,
		allowStyleBar,
		enableRightClick: settings.enableRightClick,
		enableShiftDragZoom: settings.enableShiftDragZoom,
		enableLabelDrags: true,
		showResetIcon: settings.showResetIcon,
		errorDialogsActive: true,
		language: t("Applet.language"),
		preventFocus: false,
		autoHeight: false,
	};

	if (options.ggbBase64) {
		params.ggbBase64 = options.ggbBase64;
	}
	if (options.materialId) {
		params.material_id = options.materialId;
	}

	const scriptUrl = JSON.stringify(settings.deployScriptUrl);
	const paramsJson = JSON.stringify(params);
	const algebraViewJson = JSON.stringify(showAlgebraView);
	const enableRightClickJson = JSON.stringify(!!settings.enableRightClick);
	const fallbackW = JSON.stringify(width);
	const fallbackH = JSON.stringify(height);
	const hasCoordBounds =
		typeof options.minX === "number" ||
		typeof options.maxX === "number" ||
		typeof options.minY === "number" ||
		typeof options.maxY === "number";
	const coordBoundsJson = JSON.stringify(
		hasCoordBounds
			? {
					minX:
						typeof options.minX === "number" && Number.isFinite(options.minX)
							? options.minX
							: null,
					maxX:
						typeof options.maxX === "number" && Number.isFinite(options.maxX)
							? options.maxX
							: null,
					minY:
						typeof options.minY === "number" && Number.isFinite(options.minY)
							? options.minY
							: null,
					maxY:
						typeof options.maxY === "number" && Number.isFinite(options.maxY)
							? options.maxY
							: null,
				}
			: null
	);

	return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>GeoGebra</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #fff;
  }
  #ggb-host, #ggb {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
  }
</style>
<script src=${scriptUrl}></script>
</head>
<body>
<div id="ggb-host">
  <div id="ggb"></div>
</div>
<script>
(function () {
  function fail(msg) {
    document.body.textContent = msg;
    document.body.style.padding = "16px";
    document.body.style.fontFamily = "sans-serif";
    document.body.style.color = "#b00020";
  }
  function hostSize() {
    var host = document.getElementById("ggb-host");
    var w = host ? host.clientWidth : 0;
    var h = host ? host.clientHeight : 0;
    return {
      w: Math.max(Math.floor(w || window.innerWidth || ${fallbackW}), 100),
      h: Math.max(Math.floor(h || window.innerHeight || ${fallbackH}), 100)
    };
  }
  function applySize(api) {
    var s = hostSize();
    try {
      if (api && typeof api.setSize === "function") api.setSize(s.w, s.h);
      else if (window.ggbApplet && typeof window.ggbApplet.setSize === "function") {
        window.ggbApplet.setSize(s.w, s.h);
      }
    } catch (e) {}
  }
  function applyUi(api) {
    if (!api) return;
    try {
      if (typeof api.enableRightClick === "function") {
        api.enableRightClick(${enableRightClickJson});
      }
    } catch (e) {}
    var algebraView = ${algebraViewJson};
    if (algebraView === "show" || algebraView === "hide") {
      try {
        if (typeof api.setPerspective === "function") {
          api.setPerspective(algebraView === "show" ? "+A" : "-A");
        } else if (typeof api.evalCommand === "function") {
          api.evalCommand(algebraView === "show" ? 'SetPerspective("+A")' : 'SetPerspective("-A")');
        }
      } catch (e) {}
    }
  }
  var coordBounds = ${coordBoundsJson};
  function resolveBounds(api) {
    if (!coordBounds) return null;
    var xMin = coordBounds.minX;
    var xMax = coordBounds.maxX;
    var yMin = coordBounds.minY;
    var yMax = coordBounds.maxY;
    if (xMin == null || xMax == null || yMin == null || yMax == null) {
      var props = null;
      try {
        if (api && typeof api.getViewProperties === "function") {
          var raw = api.getViewProperties(1);
          props = typeof raw === "string" ? JSON.parse(raw) : raw;
        }
      } catch (e) {}
      var curXMin = props && typeof props.xMin === "number" ? props.xMin : -5;
      var curYMin = props && typeof props.yMin === "number" ? props.yMin : -5;
      var curXMax = props && typeof props.xMin === "number" && typeof props.width === "number" && typeof props.invXscale === "number"
        ? props.xMin + props.width * props.invXscale
        : 5;
      var curYMax = props && typeof props.yMin === "number" && typeof props.height === "number" && typeof props.invYscale === "number"
        ? props.yMin + props.height * props.invYscale
        : 5;
      if (xMin == null) xMin = curXMin;
      if (xMax == null) xMax = curXMax;
      if (yMin == null) yMin = curYMin;
      if (yMax == null) yMax = curYMax;
    }
    if (!(xMin < xMax && yMin < yMax)) return null;
    return [xMin, xMax, yMin, yMax];
  }
  function applyCoordSystem(api) {
    if (!api || typeof api.setCoordSystem !== "function") return;
    var bounds = resolveBounds(api);
    if (!bounds) return;
    try {
      api.setCoordSystem(bounds[0], bounds[1], bounds[2], bounds[3]);
    } catch (e) {}
  }
  try {
    var params = ${paramsJson};
    var initial = hostSize();
    params.width = Math.max(initial.w, ${fallbackW});
    params.height = Math.max(initial.h, ${fallbackH});
    params.appletOnLoad = function (api) {
      applyUi(api);
      applySize(api);
      applyCoordSystem(api);
      window.setTimeout(function () { applyUi(api); applySize(api); applyCoordSystem(api); }, 0);
      window.setTimeout(function () {
        applyUi(api);
        applySize(api);
        applyCoordSystem(api);
        document.documentElement.setAttribute("data-ggb-ready", "1");
      }, 250);
    };
    if (typeof GGBApplet !== "function") {
      fail(${JSON.stringify(t("loader.buildAppletHtml.EngineLoadFailed"))});
      return;
    }
    var applet = new GGBApplet(params, true);
    applet.inject("ggb");
    window.addEventListener("resize", function () { applySize(window.ggbApplet); });
    if (typeof ResizeObserver === "function") {
      var ro = new ResizeObserver(function () { applySize(window.ggbApplet); });
      var host = document.getElementById("ggb-host");
      if (host) ro.observe(host);
    }
  } catch (err) {
    fail(String(err && err.message ? err.message : err));
  }
})();
</script>
</body>
</html>`;
}

export function isDesktopVault(app: App): boolean {
	return Platform.isDesktopApp && app.vault.adapter instanceof FileSystemAdapter;
}

export async function probeDeployScript(url: string): Promise<boolean> {
	try {
		await requestUrl({ url });
		return true;
	} catch {
		return false;
	}
}
