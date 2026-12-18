import { t } from '../../i18n/index.js';
import { CliUserError, writeLine, type CliRuntime } from '../context.js';

export async function runConfigUse(runtime: CliRuntime, alias: string): Promise<void> {
  const { result } = await runtime.store.updateConfig((config) => {
    if (!Object.hasOwn(config.instances, alias)) {
      throw new CliUserError('errInstanceNotFound', { alias });
    }
    config.currentInstance = alias;
    return config.instances[alias]!.url;
  });

  writeLine(runtime.stdout, t(runtime.language, 'configUseSuccess', { alias, url: result }));
}
