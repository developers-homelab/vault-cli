import { t } from '../../i18n/index.js';
import { CliUserError, writeLine, type CliRuntime } from '../context.js';

export async function runConfigCurrent(runtime: CliRuntime): Promise<void> {
  const config = await runtime.store.readConfig();
  const envAlias = runtime.env.VAULT_CLI_INSTANCE?.trim();

  if (envAlias) {
    const inst = Object.hasOwn(config.instances, envAlias)
      ? config.instances[envAlias]
      : undefined;
    if (!inst) {
      throw new CliUserError('errEnvInstanceNotFound', { alias: envAlias });
    }
    writeLine(
      runtime.stdout,
      t(runtime.language, 'configCurrentEnv', { alias: envAlias, url: inst.url }),
    );
    return;
  }

  if (config.currentInstance && Object.hasOwn(config.instances, config.currentInstance)) {
    const inst = config.instances[config.currentInstance]!;
    writeLine(
      runtime.stdout,
      t(runtime.language, 'configCurrentConfig', {
        alias: config.currentInstance,
        url: inst.url,
      }),
    );
    return;
  }

  writeLine(runtime.stdout, t(runtime.language, 'configCurrentNone'));
}
