import * as os from 'node:os';
import * as path from 'node:path';

export interface ConfigPaths {
  configDir: string;
  configFile: string;
  vaultHclFile: string;
  tokenHelperLauncherFile: string;
  lockDir: string;
}

export function resolveConfigPaths(
  configDirOverride?: string,
  platform: NodeJS.Platform = process.platform,
): ConfigPaths {
  const configDir = configDirOverride
    ? path.resolve(configDirOverride)
    : path.join(os.homedir(), '.vault-cli');

  const launcherName = platform === 'win32' ? 'token-helper.cmd' : 'token-helper';

  return {
    configDir,
    configFile: path.join(configDir, 'config.json'),
    vaultHclFile: path.join(configDir, 'vault.hcl'),
    tokenHelperLauncherFile: path.join(configDir, launcherName),
    lockDir: path.join(configDir, '.locks', 'config.lock'),
  };
}
