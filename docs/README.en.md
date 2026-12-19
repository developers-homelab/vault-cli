# `@developers-homelab/vault-cli`

[繁體中文](../README.md) | **English** | [日本語](./README.ja.md)

Multi-instance wrapper for the official HashiCorp Vault CLI (`2.2.2`), combining instance alias management, persistent default instances, OS-native per-scope token isolation, and automatic SHA-256-verified bundled binary provisioning.

## Features

- **Bundled & Verified Official Vault CLI (`v2.2.2`)**: Automatically downloads the platform binary during `npm install` (via `postinstall`) and verifies its SHA-256 digest against the pinned official `SHA256SUMS` manifest.
- **Multi-Instance Management & Hybrid Routing**: Use either explicit instances (`vault-cli staging status`) or a persistent default instance (`vault-cli config use staging` + `vault-cli status`).
- **Strict Per-Scope Token Isolation**: Tokens are keyed by `SHA-256([canonicalUrl, canonicalNamespace])` and stored natively in Windows Credential Manager, macOS Keychain, or Linux Secret Service via `@napi-rs/keyring`. Never touches `~/.vault` or `~/.vault-token`.
- **Security Boundary Enforcement**: Blocks cross-scope flags (`-address`, `-namespace`, `-ns`, `-tls-skip-verify`, `-ca-cert`, etc.), strips external `VAULT_TOKEN` and proxy/TLS overrides, and enforces strict subprocess allowlists even when using `--` passthrough mode.
- **Multi-Language Wrapper Messages**: Supports `en`, `zh-TW`, and `ja` (`--lang > VAULT_CLI_LANG > config.language > system locale > en`).

## Requirements

- **Node.js**: `>=22` (LTS)
- **Operating Systems**: Windows (`win32-x64`, `win32-arm64` via x64 emulation, `win32-ia32`), macOS (`darwin-x64`, `darwin-arm64`), Linux (`linux-x64`, `linux-arm64`, `linux-ia32`)
- **Linux Credential Store**: Requires an active Secret Service daemon (`gnome-keyring`, `KWallet`, `KeePassXC`, etc.) by default. Set `VAULT_CLI_LINUX_KEYRING=keyutils` only if you intentionally want volatile in-memory kernel keyring fallback in headless environments.

## Installation

```bash
npm install -g @developers-homelab/vault-cli
vault-cli version
```

### Offline / Mirror / `--ignore-scripts` Options

| Variable / Command | Purpose |
| --- | --- |
| `VAULT_CLI_DOWNLOAD_MIRROR=<https-url>` | Use an HTTPS mirror base URL instead of `https://releases.hashicorp.com/vault` |
| `VAULT_CLI_VAULT_ARCHIVE=<path>` | Install from a local official Vault `.zip` archive (still enforces SHA-256 verification) |
| `VAULT_CLI_SKIP_DOWNLOAD=1` | Skip `postinstall` binary download; run `vault-cli setup` later |
| `vault-cli setup [--force] [--archive <path>]` | Download, verify, or repair the bundled Vault CLI |

## Quick Start

```bash
# Register instances (HTTPS required; optional --namespace and non-secret login defaults)
vault-cli config add staging \
  --url https://vault.staging.example.com \
  --method oidc \
  --role authentik
vault-cli config add prod --url https://vault.prod.example.com --namespace admin

# Set default instance
vault-cli config use staging

# Authenticate via official Vault CLI (automatically applies configured -method=oidc role=authentik)
vault-cli login
vault-cli status

# Override instance or login parameters on demand
vault-cli login role=other-role
vault-cli login -method=token -        # Switching auth method skips OIDC defaults

# Override instance for a single command without changing default
vault-cli prod status
vault-cli prod kv list secret/

# Force official Vault passthrough with "--" (e.g., query official Vault CLI version)
vault-cli version       # Shows wrapper version AND bundled Vault CLI version
vault-cli -- version    # Runs official "vault version" against active instance
```

### Configuration Commands

| Command | Description |
| --- | --- |
| `vault-cli config add <alias> --url <url> [--namespace <ns>] [--method <m>] [--auth-path <p>] [--role <r>] [--auth-param <k=v>]` | Register a new Vault instance (optionally with non-secret login defaults) |
| `vault-cli config modify\|m <alias> [options]` | Update URL/namespace/login defaults (`--clear-namespace`, `--clear-login`; never migrates old tokens) |
| `vault-cli config list\|ls` | List instances, namespaces, login defaults, and default marker |
| `vault-cli config remove\|rm <alias> [--force]` | Remove an instance and clean unreferenced local token cache |
| `vault-cli config use <alias>` | Set persistent default instance |
| `vault-cli config current` | Display active default instance and its source |
| `vault-cli config language\|lang <en\|zh-TW\|ja>` | Set wrapper UI language |

### Environment Variables

- `VAULT_CLI_INSTANCE`: Temporarily override the persistent default instance for the current command/shell.
- `VAULT_CLI_LANG`: Temporarily override the wrapper display language (`en`, `zh-TW`, `ja`).
- `VAULT_CLI_VAULT_BIN`: Advanced/test override specifying an explicit absolute path to a `vault` executable (scripts like `.cmd`/`.bat` and recursive paths are rejected).

## Security Model

- **Configuration Storage**: `~/.vault-cli/config.json` (POSIX `0600` / directory `0700`; Windows owner-SID-only ACLs via `icacls.exe`). Uses atomic temp-file replacement with cross-process locking.
- **No Plaintext Tokens or Secrets**: Tokens, passwords, `secret_id`, and JWT literals are rejected from `config.json` (and `--auth-param`) and are never written to logs.
- **Environment Sanitization**: External `VAULT_TOKEN` (with a non-sensitive warning on `stderr`), `VAULT_AGENT_ADDR`, `VAULT_PROXY_ADDR`, `VAULT_HTTP_PROXY`, `VAULT_SKIP_VERIFY`, `VAULT_CACERT*`, `HTTP_PROXY`/`HTTPS_PROXY`, and unknown `VAULT_*` variables are stripped before spawning `vault`.
- **Flag Guard**: Blocks `-address`, `-agent-address`, `-namespace`, `-ns`, TLS flags, `-disable-redirects`, sensitive `-header` (`X-Vault-*`, `Host`, `Proxy-Authorization`), and local daemon/migration subcommands (`server`, `agent`, `proxy`, `operator migrate`, `operator diagnose`).

## Local Testing with Runestone

Basic build and unit tests work without Docker or Runestone (`npm install`, `npm run build`, `npm run test:unit`). `npm run test:integration` runs mock isolation tests anywhere, and automatically skips the live dual-HTTPS Vault test unless both local test servers are reachable.

To run the full live dual-HTTPS multi-instance integration test locally, install [Runestone](https://www.npmjs.com/package/@developers-homelab/runestone-cli) (`@developers-homelab/runestone-cli`) and start the two isolated `hashicorp/vault:2.2.2` dev servers (`vault-server-a` and `vault-server-b`) defined in [docker/vault-test/compose.yml](../docker/vault-test/compose.yml).

### 1. Install and Initialize Runestone

Prerequisites: Docker with Docker Compose V2 and Node.js `>=22`.

```bash
npm install -g @developers-homelab/runestone-cli
runestone doctor         # Verify Docker / mkcert prerequisites
runestone setup          # Interactive setup (domain suffix, CA certs, runestone-network)
runestone certs install  # Install local root CA into OS trust store (if not completed during setup)
runestone up             # Start shared Traefik & DNS containers
runestone status         # Confirm Runestone is running and note your host domain suffix
```

If your Runestone setup uses a custom domain suffix instead of `local.developers-homelab.net`, make sure a wildcard certificate covers it (`runestone certs list` / `runestone certs create <base-domain>`) and set `RUNESTONE_DOMAIN=<your-domain>` in your shell before starting Compose and running tests.

### 2. Start the Local Test Vault Servers

Copy [docker/vault-test/compose.override.example.yml](../docker/vault-test/compose.override.example.yml) to `docker/vault-test/compose.override.yml` (gitignored), then start both servers with **both** `-f` flags:

```bash
# macOS / Linux / Git Bash
cp docker/vault-test/compose.override.example.yml docker/vault-test/compose.override.yml
docker compose -f docker/vault-test/compose.yml -f docker/vault-test/compose.override.yml up -d
```

```powershell
# Windows PowerShell
Copy-Item docker/vault-test/compose.override.example.yml docker/vault-test/compose.override.yml
docker compose -f docker/vault-test/compose.yml -f docker/vault-test/compose.override.yml up -d
```

> **Note**: Passing only `-f docker/vault-test/compose.yml` does **not** automatically load `compose.override.yml`. Pass both `-f` flags explicitly, or run `docker compose up -d` from inside `docker/vault-test/`.

Verify both HTTPS endpoints respond cleanly:

```bash
curl -fsS https://vault-server-a.local.developers-homelab.net/v1/sys/health
curl -fsS https://vault-server-b.local.developers-homelab.net/v1/sys/health
```

*(On Windows `curl.exe`, add `--ssl-no-revoke` if Schannel reports revocation-check errors for local mkcert certificates.)*

### 3. Run Integration & E2E Tests

```bash
npm run test:integration
npm run test:e2e
```

Optional environment variables for overriding test endpoints or root tokens:

| Variable | Default |
| --- | --- |
| `RUNESTONE_DOMAIN` | `local.developers-homelab.net` |
| `VAULT_TEST_A_URL` | `https://vault-server-a.<RUNESTONE_DOMAIN>` |
| `VAULT_TEST_B_URL` | `https://vault-server-b.<RUNESTONE_DOMAIN>` |
| `VAULT_TEST_A_ROOT_TOKEN` | `vault-server-test-root-token-a` |
| `VAULT_TEST_B_ROOT_TOKEN` | `vault-server-test-root-token-b` |

### 4. Stop the Test Vault Servers

```bash
docker compose -f docker/vault-test/compose.yml -f docker/vault-test/compose.override.yml down
```

## License

- The `@developers-homelab/vault-cli` wrapper source code is licensed under the **MIT License** ([LICENSE](../LICENSE)).
- The official HashiCorp Vault CLI binary downloaded into `vendor/bin/` during installation is governed by the **IBM Business Source License 1.1 (BSL 1.1)**, preserved alongside the binary at `vendor/LICENSE-VAULT.txt`.
