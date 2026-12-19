import {
  formatLoginSummary,
  normalizeVaultNamespace,
  normalizeVaultUrl,
  validateAlias,
  type InstanceConfig,
} from '../../config/schema.js';
import { t } from '../../i18n/index.js';
import {
  CliUserError,
  buildMergedLoginConfig,
  writeLine,
  type CliRuntime,
  type LoginCliFlags,
} from '../context.js';

export interface AddCommandOptions extends LoginCliFlags {
  url: string;
  namespace?: string;
}

export async function runConfigAdd(
  runtime: CliRuntime,
  alias: string,
  options: AddCommandOptions,
): Promise<void> {
  validateAlias(alias, runtime.vaultCommands);
  const canonicalUrl = normalizeVaultUrl(options.url);
  const canonicalNamespace = normalizeVaultNamespace(options.namespace);
  const loginConfig = buildMergedLoginConfig(undefined, options);

  await runtime.store.updateConfig((config) => {
    if (Object.hasOwn(config.instances, alias)) {
      throw new CliUserError('errInstanceAlreadyExists', { alias });
    }
    const entry: InstanceConfig = { url: canonicalUrl };
    if (canonicalNamespace) {
      entry.namespace = canonicalNamespace;
    }
    if (loginConfig) {
      entry.login = loginConfig;
    }
    config.instances[alias] = entry;
  });

  writeLine(
    runtime.stdout,
    t(runtime.language, 'configAddSuccess', { alias, url: canonicalUrl }),
  );
  if (canonicalNamespace) {
    writeLine(
      runtime.stdout,
      t(runtime.language, 'configAddNamespace', { namespace: canonicalNamespace }),
    );
  }
  if (loginConfig) {
    writeLine(
      runtime.stdout,
      t(runtime.language, 'configAddLogin', { login: formatLoginSummary(loginConfig) }),
    );
  }
  writeLine(runtime.stdout, t(runtime.language, 'configAddDefaultHint', { alias }));
}
