import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as yauzl from 'yauzl';
import { atomicWriteFile } from '../config/store.js';
import {
  DEFAULT_VAULT_DOWNLOAD_BASE_URL,
  PINNED_VAULT_VERSION,
  resolveVaultArtifact,
  resolveVendorPaths,
  type VaultArtifactSpec,
} from './manifest.js';

export type VaultInstallerErrorCode =
  | 'UNSUPPORTED_PLATFORM'
  | 'ARCHIVE_NOT_FOUND'
  | 'INVALID_MIRROR_URL'
  | 'DOWNLOAD_FAILED'
  | 'CHECKSUM_MISMATCH'
  | 'EXTRACTION_FAILED';

export class VaultInstallerError extends Error {
  readonly code: VaultInstallerErrorCode;
  readonly details?: Record<string, string | number> | undefined;

  constructor(
    code: VaultInstallerErrorCode,
    message: string,
    details?: Record<string, string | number>,
  ) {
    super(message);
    this.name = 'VaultInstallerError';
    this.code = code;
    this.details = details;
  }
}

export interface InstalledVaultMetadata {
  version: string;
  platformKey: string;
  archiveName: string;
  archiveSha256: string;
  binarySha256: string;
  binaryPath: string;
  installedAt: string;
}

export interface InstallVaultOptions {
  force?: boolean;
  archivePath?: string;
  mirrorBaseUrl?: string;
  vendorDir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  artifactsOverride?: Readonly<Record<string, VaultArtifactSpec>>;
  allowInsecureLocalhostForTest?: boolean;
  onProgress?: (message: string) => void;
}

export interface InstallVaultResult {
  status: 'installed' | 'already-installed';
  version: string;
  binaryPath: string;
  archiveSha256: string;
  binarySha256: string;
}

const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024; // 1 GiB safety cap

export async function computeFileSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex').toLowerCase();
}

export function timingSafeHexEquals(actualHex: string, expectedHex: string): boolean {
  const normalizedActual = actualHex.trim().toLowerCase();
  const normalizedExpected = expectedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedActual) || !/^[0-9a-f]{64}$/.test(normalizedExpected)) {
    return false;
  }
  const a = Buffer.from(normalizedActual, 'hex');
  const b = Buffer.from(normalizedExpected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function validateMirrorBaseUrl(
  rawMirror: string,
  allowInsecureLocalhostForTest: boolean,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawMirror.trim());
  } catch {
    throw new VaultInstallerError('INVALID_MIRROR_URL', `Invalid mirror URL: ${rawMirror}`, {
      url: rawMirror,
    });
  }
  const isLocalhostHttp =
    allowInsecureLocalhostForTest &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocalhostHttp) {
    throw new VaultInstallerError(
      'INVALID_MIRROR_URL',
      `VAULT_CLI_DOWNLOAD_MIRROR must use HTTPS: ${rawMirror}`,
      { url: rawMirror },
    );
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    throw new VaultInstallerError(
      'INVALID_MIRROR_URL',
      `Invalid mirror URL (credentials/query/fragment forbidden): ${rawMirror}`,
      { url: rawMirror },
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

function isSafeArchiveFileName(fileName: string): boolean {
  if (!fileName || fileName.includes('\0') || fileName.startsWith('/') || fileName.startsWith('\\')) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(fileName)) {
    return false;
  }
  if (yauzl.validateFileName(fileName) !== null) {
    return false;
  }
  const parts = fileName.split(/[\\/]/);
  return !parts.some((p) => p === '..');
}

function isSymlinkEntry(entry: yauzl.Entry): boolean {
  const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
  return unixMode === 0o120000;
}

export async function extractVaultArchive(
  zipPath: string,
  extractDir: string,
  expectedBinaryName: string,
): Promise<{ binaryPath: string; licensePath?: string }> {
  await fs.mkdir(extractDir, { recursive: true, mode: 0o755 });

  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, validateEntrySizes: true }, (openErr, zipfile) => {
      if (openErr || !zipfile) {
        reject(
          new VaultInstallerError(
            'EXTRACTION_FAILED',
            `Unable to open archive: ${openErr?.message ?? 'unknown error'}`,
            { reason: openErr?.message ?? 'unable to open archive' },
          ),
        );
        return;
      }

      let totalBytes = 0;
      let extractedBinaryPath: string | undefined;
      let extractedLicensePath: string | undefined;
      let finished = false;

      const fail = (reason: string): void => {
        if (finished) {
          return;
        }
        finished = true;
        try {
          zipfile.close();
        } catch {
          // ignore close errors
        }
        reject(new VaultInstallerError('EXTRACTION_FAILED', reason, { reason }));
      };

      zipfile.on('error', (err: Error) => {
        fail(err.message);
      });

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (finished) {
          return;
        }
        if (!isSafeArchiveFileName(entry.fileName)) {
          fail(`Unsafe archive entry path "${entry.fileName}"`);
          return;
        }
        if (isSymlinkEntry(entry)) {
          fail(`Archive contains disallowed symlink entry "${entry.fileName}"`);
          return;
        }
        if (/\/$/.test(entry.fileName)) {
          zipfile.readEntry();
          return;
        }

        const baseName = path.posix.basename(entry.fileName.replace(/\\/g, '/'));
        const isTargetBinary = entry.fileName === expectedBinaryName || baseName === expectedBinaryName;
        const isLicense = baseName.toUpperCase() === 'LICENSE.TXT';

        if (!isTargetBinary && !isLicense) {
          zipfile.readEntry();
          return;
        }

        totalBytes += entry.uncompressedSize;
        if (totalBytes > MAX_EXTRACTED_BYTES) {
          fail('Archive exceeds maximum extracted size limit');
          return;
        }

        const destFileName = isTargetBinary ? expectedBinaryName : 'LICENSE.txt';
        const destPath = path.join(extractDir, destFileName);

        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            fail(streamErr?.message ?? `Failed to read "${entry.fileName}" from archive`);
            return;
          }
          const writeStream = createWriteStream(destPath, {
            mode: isTargetBinary ? 0o755 : 0o644,
          });
          pipeline(readStream, writeStream)
            .then(() => {
              if (isTargetBinary) {
                extractedBinaryPath = destPath;
              } else if (isLicense) {
                extractedLicensePath = destPath;
              }
              zipfile.readEntry();
            })
            .catch((pipeErr: unknown) => {
              const msg = pipeErr instanceof Error ? pipeErr.message : String(pipeErr);
              fail(msg);
            });
        });
      });

      zipfile.on('end', () => {
        if (finished) {
          return;
        }
        finished = true;
        if (!extractedBinaryPath) {
          reject(
            new VaultInstallerError(
              'EXTRACTION_FAILED',
              `Expected binary "${expectedBinaryName}" was not found inside archive`,
              { reason: `missing "${expectedBinaryName}" in archive` },
            ),
          );
          return;
        }
        resolve(
          extractedLicensePath
            ? { binaryPath: extractedBinaryPath, licensePath: extractedLicensePath }
            : { binaryPath: extractedBinaryPath },
        );
      });

      zipfile.readEntry();
    });
  });
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new VaultInstallerError(
      'DOWNLOAD_FAILED',
      `Failed to download ${url}: HTTP ${response.status} ${response.statusText}`,
      { url, status: response.status },
    );
  }
  const nodeReadable = Readable.fromWeb(
    response.body as unknown as import('node:stream/web').ReadableStream,
  );
  const outStream = createWriteStream(destPath, { mode: 0o644 });
  await pipeline(nodeReadable, outStream);
}

async function readExistingMetadata(metadataFile: string): Promise<InstalledVaultMetadata | undefined> {
  try {
    const raw = await fs.readFile(metadataFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<InstalledVaultMetadata>;
    if (
      typeof parsed.version === 'string' &&
      typeof parsed.binarySha256 === 'string' &&
      typeof parsed.archiveSha256 === 'string' &&
      typeof parsed.binaryPath === 'string' &&
      typeof parsed.platformKey === 'string'
    ) {
      return parsed as InstalledVaultMetadata;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function moveReplacing(srcPath: string, destPath: string, executable: boolean, platform: NodeJS.Platform): Promise<void> {
  await fs.mkdir(path.dirname(destPath), { recursive: true, mode: 0o755 });
  try {
    await fs.rename(srcPath, destPath);
    if (platform !== 'win32') {
      await fs.chmod(destPath, executable ? 0o755 : 0o644);
    }
  } catch {
    const data = await fs.readFile(srcPath);
    await atomicWriteFile(destPath, data, {
      executable,
      platform,
      securePermissions: false,
    });
    await fs.rm(srcPath, { force: true }).catch(() => undefined);
  }
}

export async function installBundledVault(
  options: InstallVaultOptions = {},
): Promise<InstallVaultResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const artifact = options.artifactsOverride
    ? options.artifactsOverride[`${platform}-${arch}`]
    : resolveVaultArtifact(platform, arch);

  if (!artifact) {
    throw new VaultInstallerError(
      'UNSUPPORTED_PLATFORM',
      `Unsupported platform/architecture for bundled Vault CLI: ${platform}/${arch}`,
      { platform, arch },
    );
  }

  const vendorPaths = resolveVendorPaths(options.vendorDir);
  const targetBinaryPath = path.join(vendorPaths.binDir, artifact.binaryName);

  if (!options.force) {
    const existing = await readExistingMetadata(vendorPaths.metadataFile);
    if (
      existing &&
      existing.version === PINNED_VAULT_VERSION &&
      existing.platformKey === artifact.platformKey &&
      existing.archiveSha256 === artifact.archiveSha256
    ) {
      try {
        await fs.access(targetBinaryPath);
        const actualBinaryHash = await computeFileSha256(targetBinaryPath);
        if (timingSafeHexEquals(actualBinaryHash, existing.binarySha256)) {
          return {
            status: 'already-installed',
            version: PINNED_VAULT_VERSION,
            binaryPath: targetBinaryPath,
            archiveSha256: existing.archiveSha256,
            binarySha256: existing.binarySha256,
          };
        }
      } catch {
        // Reinstall if binary missing or corrupted.
      }
    }
  }

  await fs.mkdir(vendorPaths.binDir, { recursive: true, mode: 0o755 });
  await fs.mkdir(vendorPaths.tmpDir, { recursive: true, mode: 0o755 });

  const workDir = await fs.mkdtemp(path.join(vendorPaths.tmpDir, 'install-'));
  try {
    const rawArchiveOverride = options.archivePath ?? env.VAULT_CLI_VAULT_ARCHIVE?.trim();
    let archiveToVerifyPath: string;

    if (rawArchiveOverride) {
      const resolvedArchive = path.resolve(rawArchiveOverride);
      try {
        const stat = await fs.stat(resolvedArchive);
        if (!stat.isFile()) {
          throw new Error('not a regular file');
        }
      } catch {
        throw new VaultInstallerError(
          'ARCHIVE_NOT_FOUND',
          `Offline Vault archive not found: ${resolvedArchive}`,
          { path: resolvedArchive },
        );
      }
      options.onProgress?.(`Verifying local archive ${resolvedArchive}...`);
      archiveToVerifyPath = resolvedArchive;
    } else {
      const rawMirror = options.mirrorBaseUrl ?? env.VAULT_CLI_DOWNLOAD_MIRROR?.trim();
      const baseUrl = rawMirror
        ? validateMirrorBaseUrl(rawMirror, options.allowInsecureLocalhostForTest ?? false)
        : DEFAULT_VAULT_DOWNLOAD_BASE_URL;
      const downloadUrl = `${baseUrl}/${PINNED_VAULT_VERSION}/${artifact.archiveName}`;
      archiveToVerifyPath = path.join(workDir, artifact.archiveName);
      options.onProgress?.(`Downloading ${downloadUrl}...`);
      await downloadFile(downloadUrl, archiveToVerifyPath);
    }

    const actualArchiveSha = await computeFileSha256(archiveToVerifyPath);
    if (!timingSafeHexEquals(actualArchiveSha, artifact.archiveSha256)) {
      throw new VaultInstallerError(
        'CHECKSUM_MISMATCH',
        `SHA-256 verification failed for ${artifact.archiveName}: expected ${artifact.archiveSha256}, got ${actualArchiveSha}`,
        {
          file: artifact.archiveName,
          expected: artifact.archiveSha256,
          actual: actualArchiveSha,
        },
      );
    }

    const extractDir = path.join(workDir, 'extracted');
    options.onProgress?.(`Extracting ${artifact.binaryName}...`);
    const extracted = await extractVaultArchive(
      archiveToVerifyPath,
      extractDir,
      artifact.binaryName,
    );

    const binarySha256 = await computeFileSha256(extracted.binaryPath);
    await moveReplacing(extracted.binaryPath, targetBinaryPath, true, platform);
    if (extracted.licensePath) {
      await moveReplacing(extracted.licensePath, vendorPaths.licenseFile, false, platform);
    }

    const metadata: InstalledVaultMetadata = {
      version: PINNED_VAULT_VERSION,
      platformKey: artifact.platformKey,
      archiveName: artifact.archiveName,
      archiveSha256: actualArchiveSha,
      binarySha256,
      binaryPath: targetBinaryPath,
      installedAt: new Date().toISOString(),
    };

    await atomicWriteFile(vendorPaths.metadataFile, `${JSON.stringify(metadata, null, 2)}\n`, {
      executable: false,
      platform,
      securePermissions: false,
    });

    return {
      status: 'installed',
      version: PINNED_VAULT_VERSION,
      binaryPath: targetBinaryPath,
      archiveSha256: actualArchiveSha,
      binarySha256,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
