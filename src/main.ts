import {
	Editor,
	MarkdownFileInfo,
	MarkdownPostProcessorContext,
	MarkdownView,
	Notice,
	Plugin,
	TFile,
	normalizePath,
} from "obsidian";
import { GeoGebraRenderChild } from "./geogebra-renderer";
import { SnapshotCache } from "./geogebra-snapshot";
import { GEOGEBRA_VIEW_TYPE, GeoGebraView } from "./geogebra-view";
import {
	DEFAULT_SETTINGS,
	parseEmbedElementAttrs,
	type GeoGebraPluginSettings,
	parseGeoGebraBlock,
} from "./settings";
import { GeoGebraSettingTab } from "./settings-tab";
import { isSupportedLanguage, setLanguage, t } from "./i18n";

interface EmbedRegistry {
	registerExtension: (
		ext: string,
		creator: (
			ctx: { containerEl: HTMLElement; sourcePath?: string },
			file: TFile,
			subpath?: string
		) => GeoGebraRenderChild
	) => void;
	unregisterExtension?: (ext: string) => void;
	isExtensionRegistered?: (ext: string) => boolean;
}

interface DragManager {
	draggable?: {
		type?: string;
		file?: TFile;
		files?: TFile[];
	} | null;
}

/** Open applet that can remount after settings change (no Obsidian reload). */
export interface LiveGeoGebraApplet {
	remount: () => void | Promise<void>;
}

export default class GeoGebraPlugin extends Plugin {
	settings: GeoGebraPluginSettings = DEFAULT_SETTINGS;
	readonly snapshots = new SnapshotCache(this);
	/** Open GeoGebra views / embeds that should remount when settings change. */
	private readonly liveApplets = new Set<LiveGeoGebraApplet>();
	private refreshLiveTimer: number | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerView(
			GEOGEBRA_VIEW_TYPE,
			(leaf) => new GeoGebraView(leaf, this)
		);
		this.registerExtensions(["ggb"], GEOGEBRA_VIEW_TYPE);

		this.registerMarkdownCodeBlockProcessor(
			"geogebra",
			(source, el, ctx) => this.mountCodeBlock(source, el, ctx)
		);
		this.registerMarkdownCodeBlockProcessor("ggb", (source, el, ctx) =>
			this.mountCodeBlock(source, el, ctx)
		);

		this.registerWikiEmbed();
		this.registerReadingFallback();

		this.registerEvent(
			this.app.workspace.on("editor-drop", (evt, editor, info) => {
				if (evt.defaultPrevented) return;
				if (!this.eventHasGgb(evt)) return;
				evt.preventDefault();
				if (this.settings.preferWikiEmbed) {
					void this.insertWikiEmbedsFromEvent(evt, editor, info);
					return;
				}
				void this.insertCodeBlocksFromEvent(evt, editor, info);
			})
		);
		this.registerEvent(
			this.app.workspace.on("editor-paste", (evt, editor, info) => {
				if (evt.defaultPrevented) return;
				if (!this.eventHasGgb(evt)) return;
				evt.preventDefault();
				if (this.settings.preferWikiEmbed) {
					void this.insertWikiEmbedsFromEvent(evt, editor, info);
					return;
				}
				void this.insertCodeBlocksFromEvent(evt, editor, info);
			})
		);

		this.addCommand({
			id: "insert-code-block",
			name: t("main.command.InsertCodeBlock"),
			editorCallback: (editor) => {
				const snippet = [
					"```ggb",
					t("main.command.CodeBlockSamplePath"),
					"```",
					"",
				].join("\n");
				editor.replaceSelection(snippet);
			},
		});

		this.addSettingTab(new GeoGebraSettingTab(this.app, this));
		this.register(() => {
			if (this.refreshLiveTimer != null) {
				window.clearTimeout(this.refreshLiveTimer);
				this.refreshLiveTimer = null;
			}
			this.liveApplets.clear();
			this.snapshots.clearMemory();
		});
	}

	/** Register an open applet; returns unregister for Component.register(). */
	registerLiveApplet(applet: LiveGeoGebraApplet): () => void {
		this.liveApplets.add(applet);
		return () => {
			this.liveApplets.delete(applet);
		};
	}

	async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Partial<GeoGebraPluginSettings>;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
		if (
			this.settings.showAlgebraView !== "auto" &&
			this.settings.showAlgebraView !== "show" &&
			this.settings.showAlgebraView !== "hide"
		) {
			this.settings.showAlgebraView = DEFAULT_SETTINGS.showAlgebraView;
		}
		if (typeof this.settings.allowStyleBar !== "boolean") {
			this.settings.allowStyleBar = DEFAULT_SETTINGS.allowStyleBar;
		}
		if (typeof this.settings.showSaveButton !== "boolean") {
			this.settings.showSaveButton = DEFAULT_SETTINGS.showSaveButton;
		}
		if (!isSupportedLanguage(this.settings.shownLanguage)) {
			this.settings.shownLanguage = DEFAULT_SETTINGS.shownLanguage;
		}
		setLanguage(this.settings.shownLanguage);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.scheduleRefreshLiveApplets();
	}

	/** After settings mutate outside saveSettings (e.g. declarative setControlValue). */
	notifySettingsChanged(): void {
		this.scheduleRefreshLiveApplets();
	}

	private scheduleRefreshLiveApplets(): void {
		if (this.refreshLiveTimer != null) {
			window.clearTimeout(this.refreshLiveTimer);
		}
		this.refreshLiveTimer = window.setTimeout(() => {
			this.refreshLiveTimer = null;
			void this.refreshLiveApplets();
		}, 150);
	}

	private async refreshLiveApplets(): Promise<void> {
		const targets = [...this.liveApplets];
		await Promise.all(
			targets.map(async (applet) => {
				try {
					await applet.remount();
				} catch (error) {
					console.error(t("main.refreshLiveApplets.RemountFailed"), error);
				}
			})
		);
	}

	private mountCodeBlock(
		source: string,
		el: HTMLElement,
		ctx: MarkdownPostProcessorContext
	): void {
		const config = parseGeoGebraBlock(source);
		ctx.addChild(new GeoGebraRenderChild(el, this, ctx.sourcePath, config));
	}

	private registerWikiEmbed(): void {
		const embedRegistry = (
			this.app as unknown as { embedRegistry?: EmbedRegistry }
		).embedRegistry;
		if (!embedRegistry?.registerExtension) return;

		try {
			if (embedRegistry.isExtensionRegistered?.("ggb")) {
				embedRegistry.unregisterExtension?.("ggb");
			}
		} catch {
			// Older Obsidian builds may not expose isExtensionRegistered.
		}

		try {
			embedRegistry.unregisterExtension?.("ggb");
		} catch {
			// Already unregistered.
		}

		embedRegistry.registerExtension("ggb", (ctx, file) => {
			const fromEl = parseEmbedElementAttrs(ctx.containerEl);
			return new GeoGebraRenderChild(
				ctx.containerEl,
				this,
				ctx.sourcePath ?? file.path,
				{ file: file.path, ...fromEl },
				file
			);
		});

		this.register(() => {
			try {
				embedRegistry.unregisterExtension?.("ggb");
			} catch {
				// ignore
			}
		});
	}

	private registerReadingFallback(): void {
		this.registerMarkdownPostProcessor((el, ctx) => {
			const embeds = el.querySelectorAll("span.internal-embed");
			for (const span of Array.from(embeds)) {
				if (!span.instanceOf(HTMLElement)) continue;
				if (
					span.querySelector(
						".geogebra-webview, .geogebra-status, .geogebra-print-snapshot"
					)
				) {
					continue;
				}

				const rawSrc = span.getAttribute("src") ?? "";
				const src = rawSrc.split("|")[0].trim();
				if (!src.toLowerCase().endsWith(".ggb")) continue;

				const file = this.app.metadataCache.getFirstLinkpathDest(
					src,
					ctx.sourcePath
				);
				if (!(file instanceof TFile)) continue;

				const fromEl = parseEmbedElementAttrs(span);
				ctx.addChild(
					new GeoGebraRenderChild(
						span,
						this,
						ctx.sourcePath,
						{ file: file.path, ...fromEl },
						file
					)
				);
			}
		});
	}

	private eventHasGgb(evt: DragEvent | ClipboardEvent): boolean {
		if (this.externalGgbFiles(evt).length > 0) return true;
		if (this.vaultGgbFiles(evt).length > 0) return true;
		if (evt instanceof DragEvent) {
			return this.extractInternalGgbPaths(evt).length > 0;
		}
		return false;
	}

	private async collectGgbPathsFromEvent(
		evt: DragEvent | ClipboardEvent,
		sourcePath: string
	): Promise<string[]> {
		const paths: string[] = [];

		if (evt instanceof DragEvent) {
			paths.push(...this.extractInternalGgbPaths(evt));
		}
		for (const file of this.vaultGgbFiles(evt)) {
			paths.push(file.path);
		}
		for (const file of this.externalGgbFiles(evt)) {
			try {
				paths.push(await this.importGgbFile(file, sourcePath));
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				new Notice(t("main.collectGgbPathsFromEvent.ImportFailed", { message }));
			}
		}

		return [...new Set(paths)];
	}

	private linktextForPath(path: string, sourcePath: string): string {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (file instanceof TFile) {
			return this.app.metadataCache.fileToLinktext(file, sourcePath);
		}
		return path;
	}

	private async insertWikiEmbedsFromEvent(
		evt: DragEvent | ClipboardEvent,
		editor: Editor,
		info: MarkdownView | MarkdownFileInfo
	): Promise<void> {
		const sourcePath =
			info instanceof MarkdownView
				? (info.file?.path ?? "")
				: ((info as MarkdownFileInfo).file?.path ?? "");
		const paths = await this.collectGgbPathsFromEvent(evt, sourcePath);
		if (paths.length === 0) {
			new Notice(t("main.insertWikiEmbedsFromEvent.NoFiles"));
			return;
		}

		const snippet = paths
			.map((path) => `![[${this.linktextForPath(path, sourcePath)}]]`)
			.join("\n");
		editor.replaceSelection(snippet.endsWith("\n") ? snippet : `${snippet}\n`);
	}

	private async insertCodeBlocksFromEvent(
		evt: DragEvent | ClipboardEvent,
		editor: Editor,
		info: MarkdownView | MarkdownFileInfo
	): Promise<void> {
		const sourcePath =
			info instanceof MarkdownView
				? (info.file?.path ?? "")
				: ((info as MarkdownFileInfo).file?.path ?? "");
		const paths = await this.collectGgbPathsFromEvent(evt, sourcePath);

		for (const path of paths) {
			editor.replaceSelection(["```ggb", path, "```", ""].join("\n"));
		}
	}

	private externalGgbFiles(evt: DragEvent | ClipboardEvent): File[] {
		const list =
			evt instanceof DragEvent
				? evt.dataTransfer?.files
				: evt.clipboardData?.files;
		if (!list) return [];
		return Array.from(list).filter((file) =>
			file.name.toLowerCase().endsWith(".ggb")
		);
	}

	private vaultGgbFiles(_evt: DragEvent | ClipboardEvent): TFile[] {
		const draggable = (this.app as unknown as { dragManager?: DragManager })
			.dragManager?.draggable;
		if (!draggable) return [];

		const files: TFile[] = [];
		if (draggable.file instanceof TFile) files.push(draggable.file);
		if (Array.isArray(draggable.files)) {
			for (const file of draggable.files) {
				if (file instanceof TFile) files.push(file);
			}
		}
		return files.filter((file) => file.extension.toLowerCase() === "ggb");
	}

	private extractInternalGgbPaths(evt: DragEvent): string[] {
		const dt = evt.dataTransfer;
		if (!dt) return [];

		const candidates: string[] = [];
		for (const type of ["text/plain", "Text", "text/uri-list"]) {
			const raw = dt.getData(type);
			if (raw) candidates.push(raw);
		}

		const paths: string[] = [];
		for (const raw of candidates) {
			for (const line of raw.split(/\r?\n/)) {
				const trimmed = line.trim();
				if (!trimmed) continue;

				const wiki = trimmed.match(/!?\[\[([^\]]+)\]\]/);
				const path = (wiki?.[1] ?? trimmed)
					.split("|")[0]
					.split("#")[0]
					.trim();
				if (!path.toLowerCase().endsWith(".ggb")) continue;

				const file =
					this.app.vault.getAbstractFileByPath(normalizePath(path)) ??
					this.app.metadataCache.getFirstLinkpathDest(path, "");
				if (file instanceof TFile) paths.push(file.path);
			}
		}

		return [...new Set(paths)];
	}

	private async importGgbFile(
		file: File,
		_sourcePath: string
	): Promise<string> {
		const folder = await this.ensureAttachmentFolder();
		const uniqueName = await this.uniqueFileName(folder, file.name);
		const vaultPath = normalizePath(`${folder}/${uniqueName}`);
		const buffer = await file.arrayBuffer();
		await this.app.vault.createBinary(vaultPath, buffer);
		return vaultPath;
	}

	private async ensureAttachmentFolder(): Promise<string> {
		const configured = this.settings.attachmentFolder.trim() || "GeoGebra";
		const folder = normalizePath(configured);
		if (!this.app.vault.getAbstractFileByPath(folder)) {
			await this.app.vault.createFolder(folder);
		}
		return folder;
	}

	private async uniqueFileName(
		folder: string,
		originalName: string
	): Promise<string> {
		const safe = originalName.replace(/[\\/]/g, "-");
		let candidate = safe;
		let i = 1;
		while (this.app.vault.getAbstractFileByPath(`${folder}/${candidate}`)) {
			const dot = safe.lastIndexOf(".");
			const base = dot === -1 ? safe : safe.slice(0, dot);
			const ext = dot === -1 ? "" : safe.slice(dot);
			candidate = `${base}-${i}${ext}`;
			i += 1;
		}
		return candidate;
	}
}
