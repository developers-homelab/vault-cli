import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { withFileLock } from './lock.js';
import { resolveConfigPaths, type ConfigPaths } from './paths.js';
import { ensureSecureDirectory, ensureSecureFile } from './permissions.js';
import {
  createEmptyConfig,
  parseConfig,
  serializeConfig,
  type VaultCliConfig,
} from './schema.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RETRYABLE_RENAME_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY']);

export interface AtomicWriteOptions {
  executable?: boolean;
  platform?: NodeJS.Platform;
  securePermissions?: boolean;
}

export async function atomicWriteFile(
  targetFile: string,
  content: string | Buffer,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const dir = path.dirname(targetFile);
  const platform = options.platform ?? process.platform;
  const securePermissions = options.securePermissions ?? true;

  if (securePermissions) {
    await ensureSecureDirectory(dir, platform);
  } else {
    await fs.mkdir(dir, { recursive: true, mode: 0o755 });
  }

  const uniqueSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
  const tempFile = path.join(dir, `.${path.basename(targetFile)}.${uniqueSuffix}.tmp`);
  const fileMode = options.executable ? 0o700 : 0o600;

  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(tempFile, 'w', fileMode);
    await handle.writeFile(content, typeof content === 'string' ? { encoding: 'utf8' } : undefined);
    await handle.sync();
    await handle.close();
    handle = undefined;

    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await fs.rename(tempFile, targetFile);
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code && RETRYABLE_RENAME_ERRORS.has(code) && attempt < 9) {
          const delayMs = 20 + attempt * 15 + Math.floor(Math.random() * 20);
          await sleep(delayMs);
          continue;
        }
        throw err;
      }
    }

    if (securePermissions) {
      await ensureSecureFile(targetFile, options.executable ?? false, platform);
    } else if (platform !== 'win32') {
      await fs.chmod(targetFile, options.executable ? 0o755 : 0o644);
    }
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    await fs.rm(tempFile, { force: true }).catch(() => undefined);
    throw err;
  }
}

export class ConfigStore {
  readonly paths: ConfigPaths;

  constructor(configDirOverride?: string) {
    this.paths = resolveConfigPaths(configDirOverride);
  }

  async readConfig(): Promise<VaultCliConfig> {
    try {
      const raw = await fs.readFile(this.paths.configFile, 'utf8');
      return parseConfig(raw, this.paths.configFile);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return createEmptyConfig();
      }
      throw err;
    }
  }

  async updateConfig<T>(
    mutator: (config: VaultCliConfig) => Promise<T> | T,
  ): Promise<{ config: VaultCliConfig; result: T }> {
    await ensureSecureDirectory(this.paths.configDir);
    return withFileLock(this.paths.lockDir, async () => {
      const config = await this.readConfig();
      const result = await mutator(config);
      const serialized = serializeConfig(config);
      // Re-parse before writing to guarantee invariant integrity.
      const validated = parseConfig(serialized, this.paths.configFile);
      await atomicWriteFile(this.paths.configFile, serialized, {
        executable: false,
        securePermissions: true,
      });
      return { config: validated, result };
    });
  }
}
