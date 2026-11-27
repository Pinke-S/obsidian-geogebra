import {
	App,
	PluginSettingTab,
	Setting,
	requireApiVersion,
	type SettingDefinitionItem,
} from "obsidian";
import type GeoGebraPlugin from "./main";
import { DEFAULT_SETTINGS, type GeoGebraPluginSettings } from "./settings";
import { setLanguage, SupportedLanguages, t } from "./i18n";

function getAppNameOptions(): Record<GeoGebraPluginSettings["appName"], string> {
	return {
		classic: t("settings.appName.classic"),
		graphing: t("settings.appName.graphing"),
		geometry: t("settings.appName.geometry"),
		"3d": t("settings.appName.3d"),
		suite: t("settings.appName.suite"),
	};
}

function getAlgebraViewOptions(): Record<
	GeoGebraPluginSettings["showAlgebraView"],
	string
> {
	return {
		auto: t("settings.algebraView.auto"),
		show: t("settings.algebraView.show"),
		hide: t("settings.algebraView.hide"),
	};
}

function getLanguageOptions(): Record<
	GeoGebraPluginSettings["shownLanguage"],
	string
> {
	return {
		en: t("settings.shownLanguage.en"),
		da: t("settings.shownLanguage.da"),
		zh: t("settings.shownLanguage.zh"),
	};
}

export class GeoGebraSettingTab extends PluginSettingTab {
	plugin: GeoGebraPlugin;

	constructor(app: App, plugin: GeoGebraPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** Obsidian 1.13+: searchable declarative settings (skips display when non-empty). */
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: t("settings.height.Name"),
				desc: t("settings.height.Desc"),
				control: {
					type: "number",
					key: "height",
					min: 1,
					placeholder: "500",
					defaultValue: DEFAULT_SETTINGS.height,
				},
			},
			{
				name: t("settings.appName.Name"),
				desc: t("settings.appName.Desc"),
				control: {
					type: "dropdown",
					key: "appName",
					options: getAppNameOptions(),
					defaultValue: DEFAULT_SETTINGS.appName,
				},
			},
			{
				name: t("settings.showToolBar.Name"),
				control: { type: "toggle", key: "showToolBar" },
			},
			{
				name: t("settings.showAlgebraInput.Name"),
				desc: t("settings.showAlgebraInput.Desc"),
				control: { type: "toggle", key: "showAlgebraInput" },
			},
			{
				name: t("settings.showAlgebraView.Name"),
				desc: t("settings.showAlgebraView.Desc"),
				control: {
					type: "dropdown",
					key: "showAlgebraView",
					options: getAlgebraViewOptions(),
					defaultValue: DEFAULT_SETTINGS.showAlgebraView,
				},
			},
			{
				name: t("settings.showMenuBar.Name"),
				desc: t("settings.showMenuBar.Desc"),
				control: { type: "toggle", key: "showMenuBar" },
			},
			{
				name: t("settings.allowStyleBar.Name"),
				desc: t("settings.allowStyleBar.Desc"),
				control: { type: "toggle", key: "allowStyleBar" },
			},
			{
				name: t("settings.enableRightClick.Name"),
				desc: t("settings.enableRightClick.Desc"),
				control: { type: "toggle", key: "enableRightClick" },
			},
			{
				name: t("settings.enableShiftDragZoom.Name"),
				control: { type: "toggle", key: "enableShiftDragZoom" },
			},
			{
				name: t("settings.showResetIcon.Name"),
				control: { type: "toggle", key: "showResetIcon" },
			},
			{
				name: t("settings.showSaveButton.Name"),
				desc: t("settings.showSaveButton.Desc"),
				control: { type: "toggle", key: "showSaveButton" },
			},
			{
				name: t("settings.attachmentFolder.Name"),
				desc: t("settings.attachmentFolder.Desc"),
				control: {
					type: "text",
					key: "attachmentFolder",
					placeholder: DEFAULT_SETTINGS.attachmentFolder,
					defaultValue: DEFAULT_SETTINGS.attachmentFolder,
				},
			},
			{
				name: t("settings.preferWikiEmbed.Name"),
				desc: t("settings.preferWikiEmbed.Desc"),
				control: { type: "toggle", key: "preferWikiEmbed" },
			},
			{
				name: t("settings.deployScriptUrl.Name"),
				desc: t("settings.deployScriptUrl.Desc"),
				control: {
					type: "text",
					key: "deployScriptUrl",
					placeholder: DEFAULT_SETTINGS.deployScriptUrl,
					defaultValue: DEFAULT_SETTINGS.deployScriptUrl,
				},
			},
			{
				name: t("settings.shownLanguage.Name"),
				desc: t("settings.shownLanguage.Desc"),
				control: {
					type: "dropdown",
					key: "shownLanguage",
					options: getLanguageOptions(),
					defaultValue: DEFAULT_SETTINGS.shownLanguage,
				},
			},
		];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if (key === "attachmentFolder") {
			this.plugin.settings.attachmentFolder =
				String(value ?? "").trim() || DEFAULT_SETTINGS.attachmentFolder;
			await this.plugin.saveSettings();
			return;
		}
		if (key === "deployScriptUrl") {
			this.plugin.settings.deployScriptUrl =
				String(value ?? "").trim() || DEFAULT_SETTINGS.deployScriptUrl;
			await this.plugin.saveSettings();
			return;
		}
		if (key === "shownLanguage" && typeof value === "string") {
			setLanguage(value as SupportedLanguages);
		}
		if (requireApiVersion("1.13.0")) {
			await super.setControlValue(key, value);
			// Core may only saveData; remount open applets without plugin reload.
			this.plugin.notifySettingsChanged();
		}
	}

	/** Fallback for Obsidian before 1.13.0 */
	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName(t("settings.height.Name"))
			.setDesc(t("settings.height.Desc"))
			.addText((text) =>
				text
					.setPlaceholder("500")
					.setValue(String(this.plugin.settings.height))
					.onChange(async (value) => {
						const n = Number(value);
						if (Number.isFinite(n) && n > 0) {
							this.plugin.settings.height = n;
							await this.plugin.saveSettings();
						}
					})
			);

		new Setting(containerEl)
			.setName(t("settings.appName.Name"))
			.setDesc(t("settings.appName.Desc"))
			.addDropdown((dropdown) => {
				dropdown.addOptions(getAppNameOptions());
				dropdown.setValue(this.plugin.settings.appName);
				dropdown.onChange(async (value) => {
					this.plugin.settings.appName =
						value as GeoGebraPluginSettings["appName"];
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(t("settings.showToolBar.Name"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showToolBar)
					.onChange(async (value) => {
						this.plugin.settings.showToolBar = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.showAlgebraInput.Name"))
			.setDesc(t("settings.showAlgebraInput.Desc"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showAlgebraInput)
					.onChange(async (value) => {
						this.plugin.settings.showAlgebraInput = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.showAlgebraView.Name"))
			.setDesc(t("settings.showAlgebraView.Desc"))
			.addDropdown((dropdown) => {
				dropdown.addOptions(getAlgebraViewOptions());
				dropdown.setValue(this.plugin.settings.showAlgebraView ?? "auto");
				dropdown.onChange(async (value) => {
					this.plugin.settings.showAlgebraView =
						value as GeoGebraPluginSettings["showAlgebraView"];
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(t("settings.showMenuBar.Name"))
			.setDesc(t("settings.showMenuBar.Desc"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showMenuBar)
					.onChange(async (value) => {
						this.plugin.settings.showMenuBar = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.allowStyleBar.Name"))
			.setDesc(t("settings.allowStyleBar.Desc"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.allowStyleBar)
					.onChange(async (value) => {
						this.plugin.settings.allowStyleBar = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.enableRightClick.Name"))
			.setDesc(t("settings.enableRightClick.Desc"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.enableRightClick)
					.onChange(async (value) => {
						this.plugin.settings.enableRightClick = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.enableShiftDragZoom.Name"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.enableShiftDragZoom)
					.onChange(async (value) => {
						this.plugin.settings.enableShiftDragZoom = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.showResetIcon.Name"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showResetIcon)
					.onChange(async (value) => {
						this.plugin.settings.showResetIcon = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.showSaveButton.Name"))
			.setDesc(t("settings.showSaveButton.Desc"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showSaveButton)
					.onChange(async (value) => {
						this.plugin.settings.showSaveButton = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.attachmentFolder.Name"))
			.setDesc(t("settings.attachmentFolder.Desc"))
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.attachmentFolder)
					.setValue(this.plugin.settings.attachmentFolder)
					.onChange(async (value) => {
						this.plugin.settings.attachmentFolder =
							value.trim() || DEFAULT_SETTINGS.attachmentFolder;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.preferWikiEmbed.Name"))
			.setDesc(t("settings.preferWikiEmbed.Desc"))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.preferWikiEmbed)
					.onChange(async (value) => {
						this.plugin.settings.preferWikiEmbed = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.deployScriptUrl.Name"))
			.setDesc(t("settings.deployScriptUrl.Desc"))
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.deployScriptUrl)
					.setValue(this.plugin.settings.deployScriptUrl)
					.onChange(async (value) => {
						this.plugin.settings.deployScriptUrl =
							value.trim() || DEFAULT_SETTINGS.deployScriptUrl;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("settings.shownLanguage.Name"))
			.setDesc(t("settings.shownLanguage.Desc"))
			.addDropdown((dropdown) => {
				dropdown.addOptions(getLanguageOptions());
				dropdown.setValue(this.plugin.settings.shownLanguage ?? "en");
				dropdown.onChange(async (value) => {
					this.plugin.settings.shownLanguage =
						value as GeoGebraPluginSettings["shownLanguage"];
					setLanguage(value as SupportedLanguages);
					await this.plugin.saveSettings();
				});
			});
	}
}
