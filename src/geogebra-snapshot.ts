import { FileSystemAdapter, Plugin, TFile, normalizePath } from "obsidian";
import { arrayBufferToBase64, base64ToArrayBuffer } from "./geogebra-loader";
import type { GeoGebraPluginSettings, ParsedGeoGebraBlock } from "./settings";

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const MAX_CACHED_FILES = 120;

export interface SnapshotKeyInput {
	file?: TFile | null;
	materialId?: string;
	width: number | "100%";
	height: number;
	config: ParsedGeoGebraBlock;
	settings: GeoGebraPluginSettings;
}

/** Build a stable cache key covering source identity, mtime, and visual config. */
export function buildSnapshotKey(input: SnapshotKeyInput): string | null {
	const { file, materialId, width, height, config, settings } = input;
	if (!file && !materialId) return null;

	const payload = JSON.stringify({
		file: file
			? { path: file.path, mtime: file.stat.mtime, size: file.stat.size }
			: null,
		materialId: materialId ?? null,
		width,
		height,
		appName: config.appName ?? settings.appName,
		showToolBar: config.showToolBar ?? settings.showToolBar,
		showAlgebraInput: config.showAlgebraInput ?? settings.showAlgebraInput,
		showAlgebraView: config.showAlgebraView ?? settings.showAlgebraView,
		showMenuBar: config.showMenuBar ?? settings.showMenuBar,
		allowStyleBar: config.allowStyleBar ?? settings.allowStyleBar,
		minX: config.minX ?? null,
		maxX: config.maxX ?? null,
		minY: config.minY ?? null,
		maxY: config.maxY ?? null,
		language: settings.shownLanguage,
	});

	return hashString(payload);
}

function hashString(input: string): string {
	// Dual 32-bit FNV-1a hashes to keep filenames short and collision-resistant.
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b9;
	for (let i = 0; i < input.length; i++) {
		const c = input.charCodeAt(i);
		h1 ^= c;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= c + i;
		h2 = Math.imul(h2, 0x85ebca6b);
	}
	return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/** Stores GeoGebra PNG snapshots in memory and under `<pluginDir>/.snapshots/`. */
export class SnapshotCache {
	private readonly plugin: Plugin;
	private readonly memory = new Map<string, string>();
	private readonly inFlightReads = new Map<string, Promise<string | null>>();

	constructor(plugin: Plugin) {
		this.plugin = plugin;
	}

	getSync(key: string): string | undefined {
		return this.memory.get(key);
	}

	async get(key: string): Promise<string | null> {
		const cached = this.memory.get(key);
		if (cached) return cached;

		const existingRead = this.inFlightReads.get(key);
		if (existingRead) return existingRead;

		const readPromise = this.readFromDisk(key).finally(() => {
			this.inFlightReads.delete(key);
		});
		this.inFlightReads.set(key, readPromise);
		return readPromise;
	}

	async set(key: string, dataUrl: string): Promise<void> {
		if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) return;
		this.memory.set(key, dataUrl);
		await this.writeToDisk(key, dataUrl);
	}

	clearMemory(): void {
		this.memory.clear();
		this.inFlightReads.clear();
	}

	private getAdapter(): FileSystemAdapter | null {
		const adapter = this.plugin.app.vault.adapter;
		return adapter instanceof FileSystemAdapter ? adapter : null;
	}

	private snapshotDir(): string | null {
		const dir = this.plugin.manifest.dir;
		return dir ? normalizePath(`${dir}/.snapshots`) : null;
	}

	private snapshotPath(key: string): string | null {
		const dir = this.snapshotDir();
		return dir ? normalizePath(`${dir}/${key}.png`) : null;
	}

	private async readFromDisk(key: string): Promise<string | null> {
		const adapter = this.getAdapter();
		const path = this.snapshotPath(key);
		if (!adapter || !path) return null;

		try {
			if (!(await adapter.exists(path))) return null;
			const buf = await adapter.readBinary(path);
			if (!buf.byteLength) return null;
			const dataUrl = `${PNG_DATA_URL_PREFIX}${arrayBufferToBase64(buf)}`;
			this.memory.set(key, dataUrl);
			return dataUrl;
		} catch {
			return null;
		}
	}

	private async writeToDisk(key: string, dataUrl: string): Promise<void> {
		const adapter = this.getAdapter();
		const dir = this.snapshotDir();
		const path = this.snapshotPath(key);
		if (!adapter || !dir || !path) return;

		try {
			await adapter.mkdir(dir);
		} catch {
			// Directory may already exist.
		}

		try {
			const buf = base64ToArrayBuffer(dataUrl);
			await adapter.writeBinary(path, buf);
			await this.pruneOldSnapshots(adapter, dir);
		} catch {
			// Snapshot persistence is best-effort; memory cache still works.
		}
	}

	private async pruneOldSnapshots(
		adapter: FileSystemAdapter,
		dir: string
	): Promise<void> {
		try {
			const listed = await adapter.list(dir);
			const pngFiles = listed.files.filter((f) => f.endsWith(".png"));
			if (pngFiles.length <= MAX_CACHED_FILES) return;

			const withStat = await Promise.all(
				pngFiles.map(async (filePath) => ({
					filePath,
					mtime: (await adapter.stat(filePath))?.mtime ?? 0,
				}))
			);
			withStat.sort((a, b) => b.mtime - a.mtime);
			for (const entry of withStat.slice(MAX_CACHED_FILES)) {
				await adapter.remove(entry.filePath).catch(() => undefined);
			}
		} catch {
			// Ignore pruning errors.
		}
	}
}
