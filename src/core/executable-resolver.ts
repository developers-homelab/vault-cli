import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PINNED_VAULT_VERSION,
  resolveVaultArtifact,
  resolveVendorPaths,
} from '../vault-binary/manifest.js';

export type ExecutableErrorCode = 'VAULT_BINARY_NOT_INSTALLED' | 'VAULT_BINARY_INVALID';

export class ExecutableResolutionError extends Error {
  readonly code: ExecutableErrorCode;
  readonly details: Record<string, string>;

  constructor(
    code: ExecutableErrorCode,
    message: string,
    details: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ExecutableResolutionError';
    this.code = code;
    this.details = details;
  }
}

export interface ResolveExecutableOptions {
  env?: NodeJS.ProcessEnv;
  vendorDir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  selfEntryPaths?: readonly string[];
}

const DISALLOWED_SCRIPT_EXTENSIONS = new Set(['.cmd', '.bat', '.ps1', '.vbs', '.js', '.mjs', '.cjs']);

async function getSelfRealpaths(extraPaths: readonly string[] = []): Promise<Set<string>> {
  const selfRealpaths = new Set<string>();
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '..', 'index.js'),
    ...extraPaths.map((p) => path.resolve(p)),
  ];
  for (const candidate of candidates) {
    try {
      selfRealpaths.add(await fs.realpath(candidate));
    } catch {
      // Ignore missing candidates.
    }
  }
  return selfRealpaths;
}

async function validateExecutableFile(
  candidatePath: string,
  platform: NodeJS.Platform,
  selfRealpaths: ReadonlySet<string>,
): Promise<string> {
  if (!path.isAbsolute(candidatePath)) {
    throw new ExecutableResolutionError(
      'VAULT_BINARY_INVALID',
      `Executable path "${candidatePath}" must be absolute`,
      { path: candidatePath, reason: 'path is not absolute' },
    );
  }

  const ext = path.extname(candidatePath).toLowerCase();
  if (DISALLOWED_SCRIPT_EXTENSIONS.has(ext)) {
    throw new ExecutableResolutionError(
      'VAULT_BINARY_INVALID',
      `Shell/script wrapper "${candidatePath}" is not permitted as Vault executable`,
      { path: candidatePath, reason: `disallowed extension "${ext}"` },
    );
  }

  let stat;
  try {
    stat = await fs.stat(candidatePath);
  } catch {
    throw new ExecutableResolutionError(
      'VAULT_BINARY_INVALID',
      `Vault executable does not exist at "${candidatePath}"`,
      { path: candidatePath, reason: 'file does not exist' },
    );
  }

  if (!stat.isFile()) {
    throw new ExecutableResolutionError(
      'VAULT_BINARY_INVALID',
      `Vault executable path "${candidatePath}" is not a regular file`,
      { path: candidatePath, reason: 'not a regular file' },
    );
  }

  if (platform !== 'win32') {
    try {
      await fs.access(candidatePath, (await import('node:fs')).constants.X_OK);
    } catch {
      throw new ExecutableResolutionError(
        'VAULT_BINARY_INVALID',
        `Vault executable "${candidatePath}" is not executable`,
        { path: candidatePath, reason: 'missing executable permission' },
      );
    }
  }

  const realTarget = await fs.realpath(candidatePath);
  if (selfRealpaths.has(realTarget)) {
    throw new ExecutableResolutionError(
      'VAULT_BINARY_INVALID',
      `Vault executable "${candidatePath}" resolves to vault-cli itself (recursion prevented)`,
      { path: candidatePath, reason: 'resolves to vault-cli itself' },
    );
  }

  return realTarget;
}

export async function resolveVaultExecutable(
  options: ResolveExecutableOptions = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const selfRealpaths = await getSelfRealpaths(options.selfEntryPaths);

  const explicitBin = env.VAULT_CLI_VAULT_BIN?.trim();
  if (explicitBin) {
    return validateExecutableFile(explicitBin, platform, selfRealpaths);
  }

  const artifact = resolveVaultArtifact(platform, arch);
  const vendorPaths = resolveVendorPaths(options.vendorDir);
  const expectedFileName = artifact?.binaryName ?? (platform === 'win32' ? 'vault.exe' : 'vault');
  const bundledPath = path.join(vendorPaths.binDir, expectedFileName);

  try {
    await fs.stat(bundledPath);
  } catch {
    throw new ExecutableResolutionError(
      'VAULT_BINARY_NOT_INSTALLED',
      `Bundled Vault CLI v${PINNED_VAULT_VERSION} is not installed at "${bundledPath}"`,
      { path: bundledPath, version: PINNED_VAULT_VERSION },
    );
  }

  return validateExecutableFile(bundledPath, platform, selfRealpaths);
}

export async function probeBundledVaultVersion(
  options: ResolveExecutableOptions = {},
): Promise<{ status: 'ok'; versionText: string; executablePath: string } | { status: 'not-installed'; path: string } | { status: 'error'; reason: string }> {
  let executablePath: string;
  try {
    executablePath = await resolveVaultExecutable(options);
  } catch (err) {
    if (err instanceof ExecutableResolutionError && err.code === 'VAULT_BINARY_NOT_INSTALLED') {
      return { status: 'not-installed', path: err.details.path ?? '' };
    }
    return {
      status: 'error',
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  const probeEnv: NodeJS.ProcessEnv = {};
  const baseEnv = options.env ?? process.env;
  for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TMPDIR', 'TMP', 'TEMP']) {
    const val = baseEnv[key];
    if (val !== undefined) {
      probeEnv[key] = val;
    }
  }

  try {
    const versionText = await new Promise<string>((resolve, reject) => {
      execFile(
        executablePath,
        ['version'],
        { shell: false, timeout: 5000, windowsHide: true, env: probeEnv },
        (err, stdout, stderr) => {
          if (err) {
            reject(new Error(stderr.trim() || err.message));
            return;
          }
          resolve(stdout.trim());
        },
      );
    });
    return { status: 'ok', versionText, executablePath };
  } catch (err) {
    return {
      status: 'error',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
