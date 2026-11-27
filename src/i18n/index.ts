import en from "./en.json";
import da from "./da.json";
import zh from "./zh.json";

export type SupportedLanguages = "en" | "da" | "zh";

const translations = {
	en,
	da,
	zh,
} satisfies Record<SupportedLanguages, typeof en>;

let currentLanguage: SupportedLanguages = "en";

export function isSupportedLanguage(value: unknown): value is SupportedLanguages {
	return typeof value === "string" && value in translations;
}

export function setLanguage(language: SupportedLanguages) {
	if (isSupportedLanguage(language)) {
		currentLanguage = language;
	}
}

/** Every text key, taken from `da.json`, so a missing or misspelt key fails in `tsc`. */
export type TextKey = keyof typeof en;

/** `K` without `_one`, or `never` if `K` does not end in `_one`. */
type WithoutOne<K> = K extends `${infer B}_one` ? B : never;

/** The keys that have a `_one` and an `_other` form, without the suffix. */
export type PluralKey = WithoutOne<TextKey>;

export type TextParams = Record<string, string | number>;

const texts: Record<TextKey, string> = en;

/**
 * Looks up a text shown in the app. Another language is added as a JSON file
 * with the same keys as `da.json`.
 *
 * @param key - The text's key in `da.json`, e.g. `"note.save"`. A key built
 * from a type, e.g. `` `journalField.${field}` ``, is checked for every value
 * of the type.
 * @param params - Values for the `{name}` placeholders in the text.
 * @returns The text with the placeholders filled in.
 */
export function t(key: TextKey, params: TextParams = {}): string {
	return translations[currentLanguage][key].replace(
		/\{(\w+)\}/g,
		(match, name: string) =>
			name in params ? String(params[name]) : match,
	);
}

/**
 * Looks up a text that depends on a count, e.g. `1 notering` or `3 noteringer`.
 *
 * @param key - The key without `_one` or `_other`, e.g. `"combined.count"`.
 * @param count - The count, also put into the text as `{count}`.
 * @param params - Values for the other placeholders in the text.
 * @returns The `_one` text when `count` is 1, otherwise the `_other` text.
 */
export function tn(
	key: PluralKey,
	count: number,
	params: TextParams = {},
): string {
	const form = count === 1 ? "one" : "other";
	return t(`${key}_${form}`, { ...params, count });
}
