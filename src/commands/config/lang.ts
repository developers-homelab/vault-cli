import { isSupportedLanguage, t } from '../../i18n/index.js';
import { CliUserError, writeLine, type CliRuntime } from '../context.js';

export async function runConfigLang(runtime: CliRuntime, lang: string): Promise<void> {
  if (!isSupportedLanguage(lang)) {
    throw new CliUserError('errInvalidLanguage', { lang });
  }

  await runtime.store.updateConfig((config) => {
    config.language = lang;
  });

  writeLine(runtime.stdout, t(lang, 'configLangSuccess', { lang }));
}
