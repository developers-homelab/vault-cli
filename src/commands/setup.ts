import { t } from '../i18n/index.js';
import { installBundledVault } from '../vault-binary/installer.js';
import { PINNED_VAULT_VERSION } from '../vault-binary/manifest.js';
import { writeLine, type CliRuntime } from './context.js';

export interface SetupCommandOptions {
  force?: boolean;
  archive?: string;
}

export async function runSetupCommand(
  runtime: CliRuntime,
  options: SetupCommandOptions = {},
): Promise<void> {
  writeLine(
    runtime.stderr,
    t(runtime.language, 'setupStarting', { version: PINNED_VAULT_VERSION }),
  );

  const result = await installBundledVault({
    force: options.force ?? false,
    ...(options.archive ? { archivePath: options.archive } : {}),
    ...(runtime.vendorDir ? { vendorDir: runtime.vendorDir } : {}),
    env: runtime.env,
    onProgress: (msg) => {
      writeLine(runtime.stderr, `[vault-cli] ${msg}`);
    },
  });

  if (result.status === 'already-installed') {
    writeLine(
      runtime.stdout,
      t(runtime.language, 'setupAlreadyInstalled', {
        version: result.version,
        path: result.binaryPath,
      }),
    );
    return;
  }

  writeLine(
    runtime.stdout,
    t(runtime.language, 'setupSuccess', {
      version: result.version,
      path: result.binaryPath,
    }),
  );
}
