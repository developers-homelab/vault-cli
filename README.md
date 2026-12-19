# `@developers-homelab/vault-cli`

**繁體中文** | [English](./docs/README.en.md) | [日本語](./docs/README.ja.md)

官方 HashiCorp Vault CLI（`2.2.2`）的多實例封裝工具，整合實例別名管理、持久化預設實例、依安全範圍透過作業系統原生憑證儲存隔離權杖，以及自動下載並通過 SHA-256 校驗的隨包官方執行檔管理。

## 功能特色

- **隨包且經校驗的官方 Vault CLI（`v2.2.2`）**：於 `npm install` 時透過 `postinstall` 自動下載對應平台執行檔，並依據鎖定的官方 `SHA256SUMS` 清單驗證 SHA-256 雜湊值。
- **多實例管理與混合式路由**：支援明確指定實例（`vault-cli staging status`），也支援持久化預設實例（`vault-cli config use staging` + `vault-cli status`）。
- **嚴格的安全範圍權杖隔離**：權杖以 `SHA-256([canonicalUrl, canonicalNamespace])` 為識別鍵，透過 `@napi-rs/keyring` 原生儲存於 Windows Credential Manager、macOS Keychain 或 Linux Secret Service，絕不存取或修改 `~/.vault` 與 `~/.vault-token`。
- **安全邊界強制防護**：阻擋跨範圍旗標（`-address`、`-namespace`、`-ns`、`-tls-skip-verify`、`-ca-cert` 等）、剝離外部 `VAULT_TOKEN` 與代理／TLS 覆寫環境變數，即使在 `--` 透傳模式下仍嚴格執行子程序允許清單檢查。
- **多語系封裝工具訊息**：支援 `en`、`zh-TW`、`ja`（解析優先順序：`--lang > VAULT_CLI_LANG > config.language > system locale > en`）。

## 系統需求

- **Node.js**：`>=22`（LTS）
- **支援作業系統**：Windows（`win32-x64`、`win32-arm64` 透過 x64 模擬、`win32-ia32`）、macOS（`darwin-x64`、`darwin-arm64`）、Linux（`linux-x64`、`linux-arm64`、`linux-ia32`）
- **Linux 憑證儲存後端**：預設需要運作中的 Secret Service 服務（`gnome-keyring`、`KWallet`、`KeePassXC` 等）。僅在無圖形介面環境且刻意接受重開機即失效的記憶體核心 keyring 時，才設定 `VAULT_CLI_LINUX_KEYRING=keyutils`。

## 安裝方式

```bash
npm install -g @developers-homelab/vault-cli
vault-cli version
```

### 離線／鏡像／`--ignore-scripts` 選項

| 環境變數／指令 | 用途 |
| --- | --- |
| `VAULT_CLI_DOWNLOAD_MIRROR=<https-url>` | 改用自訂 HTTPS 鏡像基底網址取代 `https://releases.hashicorp.com/vault` |
| `VAULT_CLI_VAULT_ARCHIVE=<path>` | 從本機官方 Vault `.zip` 壓縮檔安裝（仍強制執行 SHA-256 校驗） |
| `VAULT_CLI_SKIP_DOWNLOAD=1` | 略過 `postinstall` 執行檔下載，稍後再執行 `vault-cli setup` |
| `vault-cli setup [--force] [--archive <path>]` | 下載、校驗或修復隨包 Vault CLI |

## 快速開始

```bash
# 註冊實例（強制 HTTPS；可選填 --namespace 與非機密預設登入參數）
vault-cli config add staging \
  --url https://vault.staging.example.com \
  --method oidc \
  --role authentik
vault-cli config add prod --url https://vault.prod.example.com --namespace admin

# 設定持久化預設實例
vault-cli config use staging

# 透過官方 Vault CLI 登入（自動套用已設定的 -method=oidc role=authentik）
vault-cli login
vault-cli status

# 依需求即時覆寫登入參數
vault-cli login role=other-role
vault-cli login -method=token -        # 切換驗證方式時自動略過 OIDC 預設值

# 單次指令覆寫實例，不變更預設實例
vault-cli prod status
vault-cli prod kv list secret/

# 使用 "--" 強制透傳至官方 Vault CLI（例如查詢原廠 Vault CLI 版本）
vault-cli version       # 同時顯示封裝工具版號與隨包 Vault CLI 版號
vault-cli -- version    # 對目前實例執行官方 "vault version"
```

### 設定指令

| 指令 | 說明 |
| --- | --- |
| `vault-cli config add <alias> --url <url> [--namespace <ns>] [--method <m>] [--auth-path <p>] [--role <r>] [--auth-param <k=v>]` | 新增 Vault 實例（可選擇性設定非機密預設登入參數） |
| `vault-cli config modify\|m <alias> [options]` | 更新 URL／命名空間／預設登入參數（`--clear-namespace`、`--clear-login`；絕不自動搬移舊權杖） |
| `vault-cli config list\|ls` | 列出所有實例、命名空間、預設登入參數與預設標記 |
| `vault-cli config remove\|rm <alias> [--force]` | 移除實例並清除未被其他別名參照的本機權杖快取 |
| `vault-cli config use <alias>` | 設定持久化預設實例 |
| `vault-cli config current` | 顯示目前有效預設實例與來源 |
| `vault-cli config language\|lang <en\|zh-TW\|ja>` | 設定封裝工具顯示語言 |

### 環境變數

- `VAULT_CLI_INSTANCE`：在目前指令／Shell 暫時覆寫持久化預設實例。
- `VAULT_CLI_LANG`：暫時覆寫封裝工具顯示語言（`en`、`zh-TW`、`ja`）。
- `VAULT_CLI_VAULT_BIN`：進階／測試用覆寫，明確指定 `vault` 執行檔的絕對路徑（拒絕 `.cmd`／`.bat` 等腳本與遞迴路徑）。

## 安全模型

- **設定檔儲存**：`~/.vault-cli/config.json`（POSIX 檔案 `0600`／目錄 `0700`；Windows 透過 `icacls.exe` 設為僅擁有者 SID 可存取的 ACL）。寫入採原子暫存檔替換搭配跨程序鎖定。
- **禁止明文權杖與機密**：`config.json` 與 `--auth-param` 會拒絕寫入權杖、密碼、`secret_id` 與 JWT 明文，且絕不寫入日誌。
- **環境變數淨化**：啟動 `vault` 子程序前會移除外部 `VAULT_TOKEN`（並於 `stderr` 輸出不含敏感內容的警告）、`VAULT_AGENT_ADDR`、`VAULT_PROXY_ADDR`、`VAULT_HTTP_PROXY`、`VAULT_SKIP_VERIFY`、`VAULT_CACERT*`、`HTTP_PROXY`／`HTTPS_PROXY` 及未知的 `VAULT_*` 環境變數。
- **旗標防護**：封鎖 `-address`、`-agent-address`、`-namespace`、`-ns`、TLS 相關旗標、`-disable-redirects`、敏感 `-header`（`X-Vault-*`、`Host`、`Proxy-Authorization`），以及本機常駐／代理／遷移子指令（`server`、`agent`、`proxy`、`operator migrate`、`operator diagnose`）。

## 使用 Runestone 進行本機測試

基本建置與單元測試不需要 Docker 或 Runestone（`npm install`、`npm run build`、`npm run test:unit`）。`npm run test:integration` 在任何環境都會執行模擬隔離測試，若偵測不到兩台本機測試伺服器則會自動略過實機雙 HTTPS Vault 測試。

若要在開發機執行完整的雙 HTTPS 多實例實機整合測試，請先安裝 [Runestone](https://www.npmjs.com/package/@developers-homelab/runestone-cli)（`@developers-homelab/runestone-cli`），再啟動 [docker/vault-test/compose.yml](./docker/vault-test/compose.yml) 中定義的兩台隔離 `hashicorp/vault:2.2.2` 開發伺服器（`vault-server-a` 與 `vault-server-b`）。

### 1. 安裝與初始化 Runestone

前置需求：Docker（含 Docker Compose V2）與 Node.js `>=22`。

```bash
npm install -g @developers-homelab/runestone-cli
runestone doctor         # 檢查 Docker / mkcert 前置環境
runestone setup          # 互動式設定（網域後綴、CA 憑證、runestone-network）
runestone certs install  # 將本機 root CA 安裝至系統信任清單（若 setup 尚未完成）
runestone up             # 啟動共用的 Traefik 與 DNS 容器
runestone status         # 確認 Runestone 正常運作並查看主機網域後綴
```

若你的 Runestone 使用自訂網域後綴而非預設的 `local.developers-homelab.net`，請確認已有對應的萬用字元憑證涵蓋該網域（`runestone certs list`／`runestone certs create <base-domain>`），並在啟動 Compose 與執行測試前於 Shell 設定 `RUNESTONE_DOMAIN=<your-domain>`。

### 2. 啟動本機測試用 Vault 伺服器

將 [docker/vault-test/compose.override.example.yml](./docker/vault-test/compose.override.example.yml) 複製為 `docker/vault-test/compose.override.yml`（已被 `.gitignore` 忽略），接著**同時指定兩個 `-f` 旗標**啟動兩台伺服器：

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

> **注意**：只傳入 `-f docker/vault-test/compose.yml` **不會**自動載入 `compose.override.yml`。請明確同時傳入兩個 `-f` 旗標，或切換至 `docker/vault-test/` 目錄內執行 `docker compose up -d`。

驗證兩個 HTTPS 端點皆可正常回應：

```bash
curl -fsS https://vault-server-a.local.developers-homelab.net/v1/sys/health
curl -fsS https://vault-server-b.local.developers-homelab.net/v1/sys/health
```

*（在 Windows 使用 `curl.exe` 時，若 Schannel 對本機 mkcert 憑證回報撤銷檢查錯誤，請加上 `--ssl-no-revoke`。）*

### 3. 執行整合與端對端測試

```bash
npm run test:integration
npm run test:e2e
```

可透過以下環境變數覆寫測試端點或 root token：

| 環境變數 | 預設值 |
| --- | --- |
| `RUNESTONE_DOMAIN` | `local.developers-homelab.net` |
| `VAULT_TEST_A_URL` | `https://vault-server-a.<RUNESTONE_DOMAIN>` |
| `VAULT_TEST_B_URL` | `https://vault-server-b.<RUNESTONE_DOMAIN>` |
| `VAULT_TEST_A_ROOT_TOKEN` | `vault-server-test-root-token-a` |
| `VAULT_TEST_B_ROOT_TOKEN` | `vault-server-test-root-token-b` |

### 4. 停止測試用 Vault 伺服器

```bash
docker compose -f docker/vault-test/compose.yml -f docker/vault-test/compose.override.yml down
```

## 授權條款

- `@developers-homelab/vault-cli` 封裝工具原始碼採用 **MIT License**（[LICENSE](./LICENSE)）。
- 安裝期間下載至 `vendor/bin/` 的官方 HashiCorp Vault CLI 執行檔受原廠 **IBM Business Source License 1.1（BSL 1.1）** 規範，授權全文保留於執行檔同層的 `vendor/LICENSE-VAULT.txt`。
