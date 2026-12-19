import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const skipFlag = (process.env.VAULT_CLI_SKIP_DOWNLOAD ?? '').trim().toLowerCase();
if (skipFlag === '1' || skipFlag === 'true' || skipFlag === 'yes') {
  process.stderr.write(
    '[vault-cli] Skipping Vault CLI download (VAULT_CLI_SKIP_DOWNLOAD is set). Run "vault-cli setup" later to install it.\n',
  );
  process.exit(0);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(scriptDir, '..');
const installerPath = path.join(pkgRoot, 'dist', 'vault-binary', 'installer.js');

if (!fs.existsSync(installerPath)) {
  process.stderr.write(
    '[vault-cli] dist/vault-binary/installer.js not built yet; skipping postinstall download. Run "npm run build" then "node dist/index.js setup".\n',
  );
  process.exit(0);
}

try {
  const installerUrl = pathToFileURL(installerPath).href;
  const { installBundledVault } = await import(installerUrl);
  const result = await installBundledVault({
    onProgress: (msg) => {
      process.stderr.write(`[vault-cli] ${msg}\n`);
    },
  });
  if (result.status === 'already-installed') {
    process.stderr.write(
      `[vault-cli] Bundled Vault CLI v${result.version} is already installed and verified.\n`,
    );
  } else {
    process.stderr.write(
      `[vault-cli] Installed and verified Vault CLI v${result.version} (${result.binaryPath}).\n`,
    );
  }
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(
    `[vault-cli] Failed to install bundled Vault CLI: ${message}\n` +
      'You can retry with "vault-cli setup", specify a custom HTTPS mirror via VAULT_CLI_DOWNLOAD_MIRROR, ' +
      'or install from a local zip archive via VAULT_CLI_VAULT_ARCHIVE=<path>.\n',
  );
  process.exit(1);
}
