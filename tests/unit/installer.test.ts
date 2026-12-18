import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import {
  VaultInstallerError,
  computeFileSha256,
  installBundledVault,
} from '../../src/vault-binary/installer.js';
import { PINNED_VAULT_VERSION, type VaultArtifactSpec } from '../../src/vault-binary/manifest.js';

function createStoredZip(entries: ReadonlyArray<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = zlib.crc32(entry.content) >>> 0;
    const size = entry.content.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // method 0 = store
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, entry.content);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4); // made by unix
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100755 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test('installBundledVault downloads, verifies SHA-256, extracts binary/license, and is idempotent', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-installer-'));
  const binaryName = process.platform === 'win32' ? 'vault.exe' : 'vault';
  const dummyBin = Buffer.from('FAKE_VAULT_BINARY_CONTENT');
  const dummyLicense = Buffer.from('Business Source License 1.1 test notice');
  const zipBuf = createStoredZip([
    { name: binaryName, content: dummyBin },
    { name: 'LICENSE.txt', content: dummyLicense },
  ]);
  const zipHash = sha256Hex(zipBuf);
  const platformKey = `${process.platform}-${process.arch}`;
  const archiveName = `vault_${PINNED_VAULT_VERSION}_test.zip`;

  const artifactsOverride: Record<string, VaultArtifactSpec> = {
    [platformKey]: {
      platformKey,
      archiveName,
      archiveSha256: zipHash,
      binaryName,
    },
  };

  const server = http.createServer((req, res) => {
    if (req.url === `/${PINNED_VAULT_VERSION}/${archiveName}`) {
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      res.end(zipBuf);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const mirrorBaseUrl = `http://127.0.0.1:${addr.port}`;
    const vendorDir = path.join(tempDir, 'vendor');

    const first = await installBundledVault({
      vendorDir,
      mirrorBaseUrl,
      artifactsOverride,
      allowInsecureLocalhostForTest: true,
    });
    assert.equal(first.status, 'installed');
    assert.deepEqual(await fs.readFile(first.binaryPath), dummyBin);
    assert.equal(
      await fs.readFile(path.join(vendorDir, 'LICENSE-VAULT.txt'), 'utf8'),
      dummyLicense.toString('utf8'),
    );
    assert.equal(await computeFileSha256(first.binaryPath), first.binarySha256);

    // Second call skips download because installed binary matches metadata & hash.
    const second = await installBundledVault({
      vendorDir,
      mirrorBaseUrl,
      artifactsOverride,
      allowInsecureLocalhostForTest: true,
    });
    assert.equal(second.status, 'already-installed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('installBundledVault fails closed on SHA-256 mismatch, zip-slip traversal, and HTTP mirror', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-installer-sec-'));
  const binaryName = process.platform === 'win32' ? 'vault.exe' : 'vault';
  const platformKey = `${process.platform}-${process.arch}`;

  try {
    // 1. Offline archive checksum mismatch.
    const badZip = createStoredZip([{ name: binaryName, content: Buffer.from('tampered') }]);
    const badArchivePath = path.join(tempDir, 'tampered.zip');
    await fs.writeFile(badArchivePath, badZip);
    const vendorDir = path.join(tempDir, 'vendor1');

    await assert.rejects(
      () =>
        installBundledVault({
          vendorDir,
          archivePath: badArchivePath,
          artifactsOverride: {
            [platformKey]: {
              platformKey,
              archiveName: 'tampered.zip',
              archiveSha256: '0'.repeat(64),
              binaryName,
            },
          },
        }),
      (err: unknown) => err instanceof VaultInstallerError && err.code === 'CHECKSUM_MISMATCH',
    );
    await assert.rejects(() => fs.stat(path.join(vendorDir, 'bin', binaryName)));

    // 2. Zip-slip entry rejected even if archive SHA-256 matches.
    const slipZip = createStoredZip([
      { name: '../escaped.txt', content: Buffer.from('pwn') },
      { name: binaryName, content: Buffer.from('ok') },
    ]);
    const slipArchivePath = path.join(tempDir, 'slip.zip');
    await fs.writeFile(slipArchivePath, slipZip);

    await assert.rejects(
      () =>
        installBundledVault({
          vendorDir: path.join(tempDir, 'vendor2'),
          archivePath: slipArchivePath,
          artifactsOverride: {
            [platformKey]: {
              platformKey,
              archiveName: 'slip.zip',
              archiveSha256: sha256Hex(slipZip),
              binaryName,
            },
          },
        }),
      (err: unknown) => err instanceof VaultInstallerError && err.code === 'EXTRACTION_FAILED',
    );

    // 3. Reject non-HTTPS mirror URLs in normal mode.
    await assert.rejects(
      () =>
        installBundledVault({
          vendorDir: path.join(tempDir, 'vendor3'),
          mirrorBaseUrl: 'http://mirror.example.com/vault',
        }),
      (err: unknown) => err instanceof VaultInstallerError && err.code === 'INVALID_MIRROR_URL',
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
