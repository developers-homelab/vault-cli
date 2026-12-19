import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFileLock } from '../config/lock.js';
import { resolveConfigPaths } from '../config/paths.js';
import { ensureSecureDirectory } from '../config/permissions.js';
import { atomicWriteFile } from '../config/store.js';

export class HelperConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HelperConfigError';
  }
}

export function escapeHclString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function escapeCmdDoubleQuoted(value: string): string {
  if (/["\r\n\0]/.test(value)) {
    throw new HelperConfigError('Launcher path contains forbidden control or quote characters');
  }
  return value.replace(/%/g, '%%');
}

export function escapePosixSingleQuoted(value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new HelperConfigError('Launcher path contains forbidden control characters');
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function resolveDefaultHelperScriptPath(): string {
  const currentFile = fileURLToPath(import.meta.url);
  return path.join(path.dirname(currentFile), 'token-helper-bin.js');
}

export interface EnsureVaultHelperOptions {
  configDir?: string;
  nodeExecPath?: string;
  helperScriptPath?: string;
  platform?: NodeJS.Platform;
}

export interface VaultHelperFiles {
  vaultHclPath: string;
  launcherPath: string;
  helperScriptPath: string;
}

export async function ensureVaultHelperFiles(
  options: EnsureVaultHelperOptions = {},
): Promise<VaultHelperFiles> {
  const platform = options.platform ?? process.platform;
  const paths = resolveConfigPaths(options.configDir, platform);
  const nodeExecPath = path.resolve(options.nodeExecPath ?? process.execPath);
  const helperScriptPath = path.resolve(
    options.helperScriptPath ?? resolveDefaultHelperScriptPath(),
  );

  if (!path.isAbsolute(nodeExecPath) || !path.isAbsolute(helperScriptPath)) {
    throw new HelperConfigError('Node executable and token helper script paths must be absolute');
  }

  try {
    const stat = await fs.stat(helperScriptPath);
    if (!stat.isFile()) {
      throw new Error('not a regular file');
    }
  } catch (err) {
    throw new HelperConfigError(
      `Token helper script missing at "${helperScriptPath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const launcherContent =
    platform === 'win32'
      ? `@echo off\r\n"${escapeCmdDoubleQuoted(nodeExecPath)}" "${escapeCmdDoubleQuoted(helperScriptPath)}" %*\r\nexit /b %ERRORLEVEL%\r\n`
      : `#!/bin/sh\nexec ${escapePosixSingleQuoted(nodeExecPath)} ${escapePosixSingleQuoted(helperScriptPath)} "$@"\n`;

  const hclContent = `token_helper = "${escapeHclString(paths.tokenHelperLauncherFile)}"\n`;

  await ensureSecureDirectory(paths.configDir, platform);
  await withFileLock(paths.lockDir, async () => {
    await atomicWriteFile(paths.tokenHelperLauncherFile, launcherContent, {
      executable: true,
      platform,
      securePermissions: true,
    });
    await atomicWriteFile(paths.vaultHclFile, hclContent, {
      executable: false,
      platform,
      securePermissions: true,
    });
  });

  // Self-check generated artifacts before permitting Vault execution.
  try {
    const launcherMode = platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK;
    await fs.access(paths.tokenHelperLauncherFile, launcherMode);
    const actualHcl = await fs.readFile(paths.vaultHclFile, 'utf8');
    if (!actualHcl.includes('token_helper =')) {
      throw new Error('vault.hcl missing token_helper directive');
    }
  } catch (err) {
    throw new HelperConfigError(
      `Token helper self-check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return {
    vaultHclPath: paths.vaultHclFile,
    launcherPath: paths.tokenHelperLauncherFile,
    helperScriptPath,
  };
}
