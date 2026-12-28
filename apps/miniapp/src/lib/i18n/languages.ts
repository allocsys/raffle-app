// Language registry. To add a language: see ./README.md.
import { en } from "./en";
import { fa } from "./fa";
import type { Language, LanguagePack } from "./types";

export const LANGUAGES: Record<Language, LanguagePack> = { en, fa };
export const LANGUAGE_LIST: LanguagePack[] = Object.values(LANGUAGES);

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && Object.hasOwn(LANGUAGES, value);
}
