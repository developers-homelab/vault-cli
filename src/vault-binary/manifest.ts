import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINNED_VAULT_VERSION = '2.2.2' as const;
export const DEFAULT_VAULT_DOWNLOAD_BASE_URL = 'https://releases.hashicorp.com/vault' as const;

export interface VaultArtifactSpec {
  readonly platformKey: string;
  readonly archiveName: string;
  readonly archiveSha256: string;
  readonly binaryName: 'vault' | 'vault.exe';
}

// Verified directly against https://releases.hashicorp.com/vault/2.2.2/vault_2.2.2_SHA256SUMS
export const VAULT_ARTIFACTS: Readonly<Record<string, VaultArtifactSpec>> = {
  'win32-x64': {
    platformKey: 'win32-x64',
    archiveName: `vault_${PINNED_VAULT_VERSION}_windows_amd64.zip`,
    archiveSha256: '23dc7f8928d755c5b885a82bcc69323616bb856a28973c0dad7aaa24ce0a7d6d',
    binaryName: 'vault.exe',
  },
  // Windows ARM64 runs official windows_amd64 binary under x64 emulation (no native windows_arm64 zip released).
  'win32-arm64': {
    platformKey: 'win32-arm64',
    archiveName: `vault_${PINNED_VAULT_VERSION}_windows_amd64.zip`,
    archiveSha256: '23dc7f8928d755c5b885a82bcc69323616bb856a28973c0dad7aaa24ce0a7d6d',
    binaryName: 'vault.exe',
  },
  'win32-ia32': {
    platformKey: 'win32-ia32',
    archiveName: `vault_${PINNED_VAULT_VERSION}_windows_386.zip`,
    archiveSha256: '18b32e3aeea1ea1ac3c369347f09681abc1599b966be27fd1f5308aeb95ce57f',
    binaryName: 'vault.exe',
  },
  'darwin-x64': {
    platformKey: 'darwin-x64',
    archiveName: `vault_${PINNED_VAULT_VERSION}_darwin_amd64.zip`,
    archiveSha256: '57ce53e10b266d2c1c2c3646813e434777e9bddb4e5377e7e1250e85ca98a2f9',
    binaryName: 'vault',
  },
  'darwin-arm64': {
    platformKey: 'darwin-arm64',
    archiveName: `vault_${PINNED_VAULT_VERSION}_darwin_arm64.zip`,
    archiveSha256: '75843ff0559dfa4d69bfde073f98caaa22674c27fd80446d092ad2069d7f25f8',
    binaryName: 'vault',
  },
  'linux-x64': {
    platformKey: 'linux-x64',
    archiveName: `vault_${PINNED_VAULT_VERSION}_linux_amd64.zip`,
    archiveSha256: '5700edf139113609962fe371af7d2a53de8ecb720d545dc39b43de204515d3c4',
    binaryName: 'vault',
  },
  'linux-arm64': {
    platformKey: 'linux-arm64',
    archiveName: `vault_${PINNED_VAULT_VERSION}_linux_arm64.zip`,
    archiveSha256: '78634c8672601ad1ca9b27f24e76c54224d12521c59ece957ab8d23976ddca12',
    binaryName: 'vault',
  },
  'linux-ia32': {
    platformKey: 'linux-ia32',
    archiveName: `vault_${PINNED_VAULT_VERSION}_linux_386.zip`,
    archiveSha256: '8632f6bf8cabc1f78fa8c2b4691f763973f2b70373d6a73c07880a8b925d3681',
    binaryName: 'vault',
  },
};

export function resolveVaultArtifact(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): VaultArtifactSpec | undefined {
  return VAULT_ARTIFACTS[`${platform}-${arch}`];
}

export function resolvePackageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  // Fallback relative to dist/vault-binary/manifest.js
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export interface VendorPaths {
  vendorDir: string;
  binDir: string;
  tmpDir: string;
  metadataFile: string;
  licenseFile: string;
}

export function resolveVendorPaths(vendorDirOverride?: string): VendorPaths {
  const vendorDir = vendorDirOverride
    ? path.resolve(vendorDirOverride)
    : path.join(resolvePackageRoot(), 'vendor');
  return {
    vendorDir,
    binDir: path.join(vendorDir, 'bin'),
    tmpDir: path.join(vendorDir, '.tmp'),
    metadataFile: path.join(vendorDir, 'installed.json'),
    licenseFile: path.join(vendorDir, 'LICENSE-VAULT.txt'),
  };
}
