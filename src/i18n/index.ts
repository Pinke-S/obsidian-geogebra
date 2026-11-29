import en from "./en.json";
import da from "./da.json";
import zh from "./zh.json";

export type SupportedLanguages = "en" | "da" | "zh";

const localeCatalog = {
	en,
	da,
	zh,
} satisfies Record<SupportedLanguages, typeof en>;

let activeLanguage: SupportedLanguages = "en";

export type TextKey = keyof typeof en;

/** Base keys that define both `<key>_one` and `<key>_other` entries. */
export type PluralKey = {
	[K in TextKey]: K extends `${infer Base}_one`
		? `${Base}_other` extends TextKey
			? Base
			: never
		: never;
}[TextKey];

export type TextParams = Record<string, string | number>;

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

export function isSupportedLanguage(
	value: unknown
): value is SupportedLanguages {
	return typeof value === "string" && Object.prototype.hasOwnProperty.call(localeCatalog, value);
}

export function setLanguage(language: SupportedLanguages): void {
	if (isSupportedLanguage(language)) {
		activeLanguage = language;
	}
}

function interpolate(template: string, params?: TextParams): string {
	if (!params) return template;
	return template.replace(PLACEHOLDER_RE, (token, name: string) => {
		if (Object.prototype.hasOwnProperty.call(params, name)) {
			return String(params[name]);
		}
		return token;
	});
}

/** Resolve a localized message and substitute `{param}` placeholders. */
export function t(key: TextKey, params?: TextParams): string {
	const dict = localeCatalog[activeLanguage];
	const raw = dict[key] ?? localeCatalog.en[key];
	return interpolate(raw, params);
}

/** Resolve a count-dependent message (`_one` / `_other`) with `{count}` filled in. */
export function tn(
	key: PluralKey,
	count: number,
	params?: TextParams
): string {
	let form: "one" | "other" = count === 1 ? "one" : "other";
	try {
		const rule = new Intl.PluralRules(activeLanguage).select(count);
		form = rule === "one" ? "one" : "other";
	} catch {
		// Fallback when Intl.PluralRules rejects the locale tag.
	}
	const resolvedKey = `${key}_${form}` as TextKey;
	return t(resolvedKey, { ...params, count });
}
