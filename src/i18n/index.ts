import { en } from './en.js';
import { ja } from './ja.js';
import { zhTW } from './zh-TW.js';
import type { MessageCatalog, MessageKey, SupportedLanguage } from './types.js';

export { SUPPORTED_LANGUAGES, type MessageCatalog, type MessageKey, type SupportedLanguage } from './types.js';

const CATALOGS: Record<SupportedLanguage, MessageCatalog> = {
  en,
  'zh-TW': zhTW,
  ja,
};

export function isSupportedLanguage(value: string): value is SupportedLanguage {
  return value === 'en' || value === 'zh-TW' || value === 'ja';
}

export function normalizeLocaleTag(raw: string | undefined): SupportedLanguage | undefined {
  if (!raw) {
    return undefined;
  }
  const normalized = raw.trim().replace(/_/g, '-').toLowerCase();
  const baseTag = normalized.split('.')[0] ?? normalized;
  if (
    baseTag === 'zh-tw' ||
    baseTag.startsWith('zh-hant') ||
    baseTag === 'zh-hk' ||
    baseTag === 'zh-mo'
  ) {
    return 'zh-TW';
  }
  if (baseTag === 'ja' || baseTag.startsWith('ja-')) {
    return 'ja';
  }
  if (baseTag === 'en' || baseTag.startsWith('en-')) {
    return 'en';
  }
  return undefined;
}

export function detectSystemLocale(
  env: NodeJS.ProcessEnv = process.env,
  intlLocale?: string,
): SupportedLanguage {
  const candidates = [env.LC_ALL, env.LC_MESSAGES, env.LANG];
  for (const candidate of candidates) {
    const matched = normalizeLocaleTag(candidate);
    if (matched) {
      return matched;
    }
  }
  const runtimeLocale = intlLocale ?? Intl.DateTimeFormat().resolvedOptions().locale;
  return normalizeLocaleTag(runtimeLocale) ?? 'en';
}

export interface ResolveLanguageOptions {
  cliLang?: SupportedLanguage | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  configLanguage?: SupportedLanguage | undefined;
  systemLocale?: string | undefined;
}

/**
 * Precedence: --lang > VAULT_CLI_LANG > config.language > system locale > en
 */
export function resolveLanguage(options: ResolveLanguageOptions = {}): {
  language: SupportedLanguage;
  invalidEnvLang?: string;
} {
  if (options.cliLang) {
    return { language: options.cliLang };
  }
  const env = options.env ?? process.env;
  const rawEnvLang = env.VAULT_CLI_LANG?.trim();
  let invalidEnvLang: string | undefined;
  if (rawEnvLang) {
    if (isSupportedLanguage(rawEnvLang)) {
      return { language: rawEnvLang };
    }
    const mapped = normalizeLocaleTag(rawEnvLang);
    if (mapped) {
      return { language: mapped };
    }
    invalidEnvLang = rawEnvLang;
  }
  if (options.configLanguage) {
    return invalidEnvLang
      ? { language: options.configLanguage, invalidEnvLang }
      : { language: options.configLanguage };
  }
  const detected = detectSystemLocale(env, options.systemLocale);
  return invalidEnvLang ? { language: detected, invalidEnvLang } : { language: detected };
}

export function t(
  language: SupportedLanguage,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const template = CATALOGS[language][key];
  if (!params) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.hasOwn(params, name)) {
      return String(params[name]);
    }
    return match;
  });
}
