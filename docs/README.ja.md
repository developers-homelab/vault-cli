# `@developers-homelab/vault-cli`

[繁體中文](../README.md) | [English](./README.en.md) | **日本語**

公式 HashiCorp Vault CLI（`2.2.2`）向けのマルチインスタンスラッパーです。インスタンスエイリアス管理、永続的な既定インスタンス、スコープ単位の OS ネイティブ資格情報ストアによるトークン分離、そして SHA-256 検証済みの同梱公式バイナリの自動取得を組み合わせています。

## 主な機能

- **検証済みの公式 Vault CLI（`v2.2.2`）を同梱**：`npm install` 時（`postinstall`）にプラットフォーム対応のバイナリを自動ダウンロードし、固定された公式 `SHA256SUMS` マニフェストと照合して SHA-256 ダイジェストを検証します。
- **マルチインスタンス管理とハイブリッドルーティング**：インスタンスの明示指定（`vault-cli staging status`）と、永続的な既定インスタンス（`vault-cli config use staging` + `vault-cli status`）の両方に対応しています。
- **厳密なスコープ単位のトークン分離**：トークンは `SHA-256([canonicalUrl, canonicalNamespace])` をキーとして `@napi-rs/keyring` 経由で Windows Credential Manager、macOS Keychain、または Linux Secret Service に保存されます。`~/.vault` および `~/.vault-token` には一切触れません。
- **セキュリティ境界の強制**：スコープをまたぐフラグ（`-address`、`-namespace`、`-ns`、`-tls-skip-verify`、`-ca-cert` など）をブロックし、外部の `VAULT_TOKEN` やプロキシ／TLS 上書き設定を除去します。`--` 転送モードでもサブプロセスの許可リスト検査を厳密に適用します。
- **多言語ラッパーメッセージ**：`en`、`zh-TW`、`ja` に対応（優先順位：`--lang > VAULT_CLI_LANG > config.language > system locale > en`）。

## 動作要件

- **Node.js**：`>=22`（LTS）
- **対応 OS**：Windows（`win32-x64`、`win32-arm64` は x64 エミュレーション、`win32-ia32`）、macOS（`darwin-x64`、`darwin-arm64`）、Linux（`linux-x64`、`linux-arm64`、`linux-ia32`）
- **Linux 資格情報ストア**：既定では稼働中の Secret Service デーモン（`gnome-keyring`、`KWallet`、`KeePassXC` など）が必要です。ヘッドレス環境で再起動後に消去されるカーネル keyring フォールバックを意図的に利用する場合のみ `VAULT_CLI_LINUX_KEYRING=keyutils` を設定してください。

## インストール

```bash
npm install -g @developers-homelab/vault-cli
vault-cli version
```

### オフライン／ミラー／`--ignore-scripts` オプション

| 環境変数／コマンド | 用途 |
| --- | --- |
| `VAULT_CLI_DOWNLOAD_MIRROR=<https-url>` | `https://releases.hashicorp.com/vault` の代わりに HTTPS ミラーのベース URL を使用 |
| `VAULT_CLI_VAULT_ARCHIVE=<path>` | ローカルの公式 Vault `.zip` アーカイブからインストール（SHA-256 検証は必須） |
| `VAULT_CLI_SKIP_DOWNLOAD=1` | `postinstall` でのダウンロードをスキップし、後で `vault-cli setup` を実行 |
| `vault-cli setup [--force] [--archive <path>]` | 同梱 Vault CLI のダウンロード、検証、修復を実行 |

## クイックスタート

```bash
# インスタンスを登録（HTTPS 必須。--namespace や非機密の既定ログイン項目は任意）
vault-cli config add staging \
  --url https://vault.staging.example.com \
  --method oidc \
  --role authentik
vault-cli config add prod --url https://vault.prod.example.com --namespace admin

# 既定インスタンスを設定
vault-cli config use staging

# 公式 Vault CLI で認証（設定済みの -method=oidc role=authentik を自動適用）
vault-cli login
vault-cli status

# 必要に応じてログイン項目をその場で上書き
vault-cli login role=other-role
vault-cli login -method=token -        # 認証方式を切り替えると OIDC の既定値はスキップ

# 既定インスタンスを変更せずに単発で別インスタンスを指定
vault-cli prod status
vault-cli prod kv list secret/

# "--" で公式 Vault CLI へ強制転送（例：公式 Vault CLI のバージョン確認）
vault-cli version       # ラッパー版数と同梱 Vault CLI 版数の両方を表示
vault-cli -- version    # 現在のインスタンスに対して公式 "vault version" を実行
```

### 設定コマンド

| コマンド | 説明 |
| --- | --- |
| `vault-cli config add <alias> --url <url> [--namespace <ns>] [--method <m>] [--auth-path <p>] [--role <r>] [--auth-param <k=v>]` | 新しい Vault インスタンスを登録（非機密の既定ログイン項目の指定が可能） |
| `vault-cli config modify\|m <alias> [options]` | URL／ネームスペース／既定ログイン項目を更新（`--clear-namespace`、`--clear-login`。旧トークンは移行されません） |
| `vault-cli config list\|ls` | インスタンス一覧、ネームスペース、既定ログイン項目、既定マーカーを表示 |
| `vault-cli config remove\|rm <alias> [--force]` | インスタンスを削除し、他から参照されていないローカルのトークンキャッシュを消去 |
| `vault-cli config use <alias>` | 永続的な既定インスタンスを設定 |
| `vault-cli config current` | 有効な既定インスタンスとその参照元を表示 |
| `vault-cli config language\|lang <en\|zh-TW\|ja>` | ラッパーの表示言語を設定 |

### 環境変数

- `VAULT_CLI_INSTANCE`：現在のコマンド／シェルで永続的な既定インスタンスを一時的に上書きします。
- `VAULT_CLI_LANG`：ラッパーの表示言語（`en`、`zh-TW`、`ja`）を一時的に上書きします。
- `VAULT_CLI_VAULT_BIN`：上級者／テスト向けに `vault` 実行ファイルの絶対パスを明示指定します（`.cmd`／`.bat` 等のスクリプトや再帰パスは拒否されます）。

## セキュリティモデル

- **設定保存**：`~/.vault-cli/config.json`（POSIX ファイル `0600`／ディレクトリ `0700`、Windows は `icacls.exe` により所有者 SID のみの ACL）。プロセス間ロックと一時ファイルのアトミック置換を使用します。
- **平文トークン・機密情報の禁止**：トークン、パスワード、`secret_id`、JWT リテラルは `config.json`（および `--auth-param`）への保存が拒否され、ログにも一切出力されません。
- **環境変数のサニタイズ**：`vault` 起動前に外部の `VAULT_TOKEN`（`stderr` に機密を含まない警告を出力）、`VAULT_AGENT_ADDR`、`VAULT_PROXY_ADDR`、`VAULT_HTTP_PROXY`、`VAULT_SKIP_VERIFY`、`VAULT_CACERT*`、`HTTP_PROXY`／`HTTPS_PROXY`、および未知の `VAULT_*` 変数を除去します。
- **フラグガード**：`-address`、`-agent-address`、`-namespace`、`-ns`、TLS 関連フラグ、`-disable-redirects`、機密 `-header`（`X-Vault-*`、`Host`、`Proxy-Authorization`）、およびローカル常駐・プロキシ・移行コマンド（`server`、`agent`、`proxy`、`operator migrate`、`operator diagnose`）をブロックします。

## Runestone を使ったローカルテスト

基本的なビルドとユニットテストは Docker や Runestone なしで実行できます（`npm install`、`npm run build`、`npm run test:unit`）。`npm run test:integration` はどこでもモック分離テストを実行し、両方のローカルテストサーバーへ接続できない場合は実機デュアル HTTPS Vault テストを自動でスキップします。

ローカルで完全なデュアル HTTPS マルチインスタンス結合テストを実行するには、[Runestone](https://www.npmjs.com/package/@developers-homelab/runestone-cli)（`@developers-homelab/runestone-cli`）をインストールし、[docker/vault-test/compose.yml](../docker/vault-test/compose.yml) に定義された 2 台の分離された `hashicorp/vault:2.2.2` 開発サーバー（`vault-server-a` と `vault-server-b`）を起動してください。

### 1. Runestone のインストールと初期設定

前提条件：Docker（Docker Compose V2 を含む）および Node.js `>=22`。

```bash
npm install -g @developers-homelab/runestone-cli
runestone doctor         # Docker / mkcert の前提条件を確認
runestone setup          # 対話式セットアップ（ドメインサフィックス、CA 証明書、runestone-network）
runestone certs install  # ローカルルート CA を OS の信頼ストアへ登録（setup で未実施の場合）
runestone up             # 共有の Traefik と DNS コンテナを起動
runestone status         # 稼働状態とホストドメインサフィックスを確認
```

`local.developers-homelab.net` 以外のカスタムドメインサフィックスを使用している場合は、ワイルドカード証明書がカバーしていることを確認し（`runestone certs list`／`runestone certs create <base-domain>`）、Compose 起動およびテスト実行前にシェルで `RUNESTONE_DOMAIN=<your-domain>` を設定してください。

### 2. ローカルテスト用 Vault サーバーの起動

[docker/vault-test/compose.override.example.yml](../docker/vault-test/compose.override.example.yml) を `docker/vault-test/compose.override.yml`（`.gitignore` 対象）へコピーし、**両方の `-f` フラグを指定して**起動します。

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

> **注意**：`-f docker/vault-test/compose.yml` だけを指定すると `compose.override.yml` は自動では読み込まれません。両方の `-f` フラグを明示的に渡すか、`docker/vault-test/` ディレクトリ内で `docker compose up -d` を実行してください。

両方の HTTPS エンドポイントが正常に応答することを確認します。

```bash
curl -fsS https://vault-server-a.local.developers-homelab.net/v1/sys/health
curl -fsS https://vault-server-b.local.developers-homelab.net/v1/sys/health
```

*（Windows の `curl.exe` でローカル mkcert 証明書の失効確認エラーが出る場合は `--ssl-no-revoke` を追加してください。）*

### 3. 結合テスト・E2E テストの実行

```bash
npm run test:integration
npm run test:e2e
```

テスト用エンドポイントやルートトークンは以下の環境変数で上書きできます。

| 環境変数 | 既定値 |
| --- | --- |
| `RUNESTONE_DOMAIN` | `local.developers-homelab.net` |
| `VAULT_TEST_A_URL` | `https://vault-server-a.<RUNESTONE_DOMAIN>` |
| `VAULT_TEST_B_URL` | `https://vault-server-b.<RUNESTONE_DOMAIN>` |
| `VAULT_TEST_A_ROOT_TOKEN` | `vault-server-test-root-token-a` |
| `VAULT_TEST_B_ROOT_TOKEN` | `vault-server-test-root-token-b` |

### 4. テスト用 Vault サーバーの停止

```bash
docker compose -f docker/vault-test/compose.yml -f docker/vault-test/compose.override.yml down
```

## ライセンス

- `@developers-homelab/vault-cli` ラッパー本体のソースコードは **MIT License**（[LICENSE](../LICENSE)）の下で提供されます。
- インストール時に `vendor/bin/` へダウンロードされる公式 HashiCorp Vault CLI バイナリには **IBM Business Source License 1.1（BSL 1.1）** が適用され、ライセンス全文はバイナリと同じディレクトリの `vendor/LICENSE-VAULT.txt` に保存されます。
