# Vault CLI 封裝工具 — 技術設計文件

| 項目 | 規格 |
| --- | --- |
| npm 套件 | `@developers-homelab/vault-cli` |
| 執行檔 | `vault-cli` |
| 文件狀態 | v1.0.0 實作規格 |
| 執行環境 | Node.js 22+ LTS（Node.js 20 已於 2026-04-30 結束維護） |
| 隨包官方 CLI | HashiCorp Vault CLI `2.2.2`（`postinstall` / `setup` 強制 SHA-256 校驗下載） |
| 程式語言／模組系統 | TypeScript / ESM |
| 命令列框架 | Commander.js（僅封裝工具指令） |
| 授權條款 | MIT（限自行開發的封裝工具） |
| 支援平台 | Windows、Linux、macOS |
| 參考專案 | [`@developers-homelab/ollama-cli`](https://www.npmjs.com/package/@developers-homelab/ollama-cli) |

## 1. 背景與目標

HashiCorp Vault CLI 透過 `VAULT_ADDR` 或 `-address` 指定伺服器；登入後預設的權杖輔助程式（Token Helper） 則使用 `~/.vault-token`。伺服器位址不會因登入而自動持久化，預設權杖快取也不是多實例隔離設計。

本專案以 npm 發布輕量封裝工具，沿用 Ollama CLI 的實例別名管理與操作風格，另外支援預設實例，解決反覆設定環境變數及跨環境權杖混用的問題。

### 1.1 設計目標

- 管理多個 Vault 實例，持久化 URL 與必要連線資訊。
- 同時支援 `vault-cli <instance> <command>` 與 `vault-cli <command>`。
- 將原廠 Vault 指令與參數直接交給本機 Vault 執行檔，保持原廠 CLI 的互動、輸出及認證流程。
- 每個安全範圍的權杖獨立儲存；首次公開版本即須完成隔離。
- 避免修改全域 `VAULT_ADDR`、原廠 `~/.vault` 及 `~/.vault-token`。
- 維持 Ollama CLI 的設定命令、語言及錯誤提示風格。

### 1.2 非設計目標

- 不分支修改或重新編譯 HashiCorp Vault。
- 不重新實作 Vault REST API、OIDC、機密資料引擎、ACL 或伺服器管理功能。
- 不包裝每個原廠子指令，也不自行轉換原廠輸出格式。
- v1.0.0 不支援任意改寫連線端點的透傳；隨包 Vault CLI 採用固定鎖定版本 `2.2.2` 並強制驗證官方 `SHA256SUMS`。
- 不將權杖、OIDC 用戶端密鑰、密碼儲存於一般 JSON 設定檔。

## 2. 安裝與快速開始

安裝 `@developers-homelab/vault-cli` 時，`postinstall` 會依據所在平台自動下載鎖定版本（`2.2.2`）的官方 HashiCorp Vault CLI，通過內建 `SHA256SUMS` 校驗後安裝至套件目錄下的 `vendor/bin/`（免手動預裝全域 `vault`）：

```powershell
npm install -g @developers-homelab/vault-cli
vault-cli version
```

若使用 `--ignore-scripts` 或離線／企業內部網路環境，可透過以下環境變數或內建指令完成安裝與重驗：

- `VAULT_CLI_DOWNLOAD_MIRROR`：指定 HTTPS 鏡像基底網址（取代 `https://releases.hashicorp.com/vault`）。
- `VAULT_CLI_VAULT_ARCHIVE`：指定本機官方 `.zip` 離線壓縮檔路徑（仍強制驗證 `SHA256SUMS`）。
- `VAULT_CLI_SKIP_DOWNLOAD=1`：略過 `postinstall` 下載，稍後執行 `vault-cli setup` 補裝。
- `vault-cli setup [--force] [--archive <path>]`：下載、重驗或從離線檔案修復隨包 Vault CLI。

> **授權說明**：本封裝工具自有程式碼與 npm 套件採用 **MIT License**；隨包下載之官方 HashiCorp Vault CLI 執行檔依原廠授權 **IBM Business Source License 1.1（BSL 1.1）** 散佈，授權全文保留於套件內 `vendor/LICENSE-VAULT.txt`。

操作範例：

```powershell
vault-cli config add mjm-staging --url https://vault.mjm-staging.developers-homelab.net
vault-cli config use mjm-staging
vault-cli login -method=oidc role=authentik
vault-cli status
vault-cli secrets list
```

跨實例操作：

```bash
vault-cli config add mjm-production --url https://vault.example.com
vault-cli mjm-production login -method=oidc role=authentik
vault-cli mjm-staging kv list secret/
vault-cli mjm-production kv list secret/
```

`mjm-production` 與其 URL 為示例，非已確認的實際環境。

## 3. 命令列規格

### 3.1 命令格式

```text
vault-cli [wrapper-options] config <subcommand> [options]
vault-cli [wrapper-options] setup [--force] [--archive <path>]
vault-cli [wrapper-options] <instance> <vault-command> [arguments...]
vault-cli [wrapper-options] <vault-command> [arguments...]
vault-cli [wrapper-options] -- <vault-command> [arguments...]
vault-cli [wrapper-options] version
vault-cli --help
```

`--` 放在封裝工具與 Vault 指令的邊界時，表示強制使用預設解析出的實例並直接執行後續原廠指令，避免原廠指令與實例別名或封裝工具指令衝突。其餘出現在 Vault 參數區段的 `--` 保留原樣。

### 3.2 實例設定

以 Ollama CLI 1.0.0 README 為基礎，保留 `config add/modify/m/ls/rm/lang`，擴充 `config use/current`。

| 命令 | 功能 |
| --- | --- |
| `config add <instance> --url <url> [login-options]` | 新增實例，重複名稱報錯；可選擇性記錄非機密預設登入參數 |
| `config modify <instance> [options]` | 修改實例 URL、命名空間或預設登入參數 |
| `config m <instance> [options]` | `modify` 的簡寫 |
| `config list\|ls` | 列出別名、URL、命名空間、預設登入與預設標記 |
| `config remove\|rm <instance> [--force]` | 移除實例，預設要求確認 |
| `config use <instance>` | 設定持久化預設實例 |
| `config current` | 顯示有效預設實例及其來源 |
| `config language\|lang <en\|zh-TW\|ja>` | 設定封裝工具語言 |

實例層級額外支援：

- `--namespace <namespace>` / `--clear-namespace`：區隔 Vault Enterprise / HCP 命名空間；未設定時使用根命名空間。
- `--method <method>`、`--auth-path <path>`、`--role <role>`、`--auth-param <key=value>`（可重複）與 `--clear-login`：將非機密之登入預設參數（例如 OIDC `method=oidc`、`role=authentik`）綁定至實例，讓 `vault-cli login` 自動套用預設參數並維持 Go `flag.FlagSet` 旗標順序；強制禁止儲存密碼、權杖、JWT、`secret_id` 等機密欄位。

`config add` 不隱式更改預設實例；`config use` 才設定預設值。移除目前預設實例時清除預設值，不自動選擇其他實例。`config rm --force` 只略過確認，不略過安全檢查。非互動環境執行需確認的操作時，未指定 `--force` 即報錯。

修改 URL 或命名空間時須提示憑證範圍已變更，不得將舊權杖搬移到新範圍；舊範圍無其他別名參照時可清除舊快取。移除實例同樣處理；本機清除不等於伺服器端撤銷權杖。

### 3.3 明確指定實例

```bash
vault-cli mjm-staging login -method=oidc role=authentik
vault-cli mjm-staging status
vault-cli mjm-staging secrets list
vault-cli mjm-staging kv list secret/
vault-cli mjm-staging kv get secret/myapp
vault-cli mjm-staging policy list
vault-cli mjm-staging auth list
vault-cli mjm-staging operator raft list-peers
```

第一個參數指定實例，只影響本次執行，不變更 `currentInstance`。

### 3.4 預設實例

```bash
vault-cli config use mjm-staging
vault-cli login -method=oidc role=authentik
vault-cli status
vault-cli kv list secret/
```

可透過 `VAULT_CLI_INSTANCE` 暫時覆寫持久化預設值。

```powershell
$env:VAULT_CLI_INSTANCE = "mjm-staging"
vault-cli status
Remove-Item Env:VAULT_CLI_INSTANCE
```

### 3.5 解析優先順序

1. 解析指令前綴中的封裝工具選項（例如 `--lang`）。
2. 辨識封裝工具保留命令（`config`、`setup`、`version`、`help`、`--help`、`--version`）。
3. 若第一個命令列參數為已註冊別名，使用該實例並移除此參數。
4. 否則依序使用 `VAULT_CLI_INSTANCE`、`config.currentInstance`，保留原廠參數。
5. 若顯式指定的環境變數不存在，或沒有可用預設值，報錯；不回退至 localhost。
6. 驗證目標與安全邊界後才啟動 Vault 子程序。

歧義處理：

- 別名限制為 `^[a-zA-Z0-9][a-zA-Z0-9_-]*$`，採大小寫敏感且禁止封裝工具保留字、已知原廠頂層指令與原型鏈特殊名稱（如 `constructor`）。
- 使用官方 CLI 支援版本的頂層指令清單做名稱衝突檢查；此清單只用於路由與別名驗證，不用於註冊或重寫各子指令。
- 升級原廠 CLI 後若出現已存在別名的新命令衝突，報錯並要求重新命名，或以 `--` 明確進入原廠命令模式。
- 未識別的第一個命令列參數不可在有預設實例時默默當作有效別名。正常模式對無法辨識的頂層命令報錯；若使用者確定是新版原廠指令，可用 `--` 明確轉送。官方指令清單取得方式及跨版本可靠性須在實作階段驗證。
- 明確指定實例卻沒有後續命令時，顯示使用方式，不發送 API 請求。

| 使用者輸入 | 路由 |
| --- | --- |
| `vault-cli config ls` | 封裝工具 |
| `vault-cli config use mjm-staging` | 封裝工具 |
| `vault-cli setup` | 封裝工具（下載／驗證隨包 Vault CLI） |
| `vault-cli status` | 預設實例 → `vault status` |
| `vault-cli mjm-production status` | 指定實例 → `vault status` |
| `vault-cli mjm-staging --help` | 原廠 `vault --help` |
| `vault-cli --help` | 封裝工具說明 |
| `vault-cli version` | 封裝工具與隨包官方 Vault CLI 雙版本資訊 |
| `vault-cli mjm-staging version` | 原廠 Vault 版本 |
| `vault-cli -- version` | 預設實例 → 原廠 Vault 版本 |
| `vault-cli unknown-host status` | 錯誤，不連線 |

### 3.6 國際化與語言設定

支援 `en`、`zh-TW`、`ja`。參考 Ollama CLI 語言優先順序：

```text
--lang > VAULT_CLI_LANG > config.language > system locale > en
```

依參考專案的 README，封裝工具前綴 `--lang` 可持久化語言選擇；`VAULT_CLI_LANG` 僅影響本次程序。封裝工具不翻譯原廠 Vault stdout/stderr，也不攔截位於原廠指令後方的 `--lang`。

## 4. 系統架構

```mermaid
flowchart TD
    A[使用者／Shell] --> B[命令列入口]
    B --> C[封裝工具選項解析]
    C --> D{封裝工具內建指令？}
    D -->|是| E[設定／說明／版本]
    E --> F[(設定儲存模組)]
    D -->|否| G[實例解析器]
    F --> G
    G --> H[安全邊界／執行環境]
    H --> I[Vault 執行模組]
    I --> J[官方 Vault CLI]
    J <-->|get / store / erase| K[權杖輔助程式]
    K <--> L[(作業系統憑證儲存)]
    J <-->|HTTPS / OIDC| M[Vault 伺服器]
```

| 元件 | 責任 |
| --- | --- |
| 命令列入口 | 初始化、封裝工具選項解析、錯誤處理 |
| 指令分流器 | 內建指令與原廠指令分流 |
| 實例解析器 | 別名 / 環境變數 / 預設值解析 |
| 設定儲存模組 | 資料結構驗證、讀寫、遷移、鎖定 |
| 安全邊界 | URL / 命名空間 / TLS / 權杖來源檢查 |
| 執行檔解析器 | 查找並驗證原廠 Vault 執行檔 |
| Vault 執行模組 | 啟動子程序、傳遞參數與環境、訊號、結束代碼 |
| 權杖輔助程式（Token Helper） | 實作 Vault 權杖輔助程式通訊協定 |
| 憑證儲存模組 | 作業系統安全憑證儲存介面 |
| 國際化 | 封裝工具自身訊息翻譯 |

## 5. 設定檔設計

### 5.1 檔案位置

```text
~/.vault-cli/
├── config.json
└── vault.hcl         # Wrapper 專用的原廠 CLI 設定，非伺服器設定檔
```

以 `os.homedir()` 取得家目錄。Windows 對應 `%USERPROFILE%\\.vault-cli`。憑證存於 OS 憑證儲存模組，不放在上述目錄的一般設定檔。

### 5.2 資料結構

```json
{
  "version": 1,
  "language": "zh-TW",
  "currentInstance": "mjm-staging",
  "instances": {
    "mjm-staging": {
      "url": "https://vault.mjm-staging.developers-homelab.net",
      "login": {
        "method": "oidc",
        "role": "authentik"
      }
    },
    "mjm-production": {
      "url": "https://vault.example.com",
      "namespace": "admin"
    }
  }
}
```

```typescript
interface InstanceLoginConfig {
  method?: string;
  path?: string;
  role?: string;
  params?: Record<string, string>;
}

interface InstanceConfig {
  url: string;
  namespace?: string;
  login?: InstanceLoginConfig;
}

interface VaultCliConfig {
  version: 1;
  language?: 'en' | 'zh-TW' | 'ja';
  currentInstance?: string;
  instances: Record<string, InstanceConfig>;
}
```

資料結構要求：

- `currentInstance` 若存在，必須指向有效別名。
- URL 必須為有效的 HTTP(S) server base URL；禁止內嵌帳密、查詢字串、片段識別碼。
- 預設要求 HTTPS；如需 HTTP 開發環境，應設計明確的本機開發主動啟用，未實作前拒絕 HTTP。
- URL 正規化必須保留具語意的反向代理基礎路徑，統一主機名稱大小寫、預設連接埠及無意義尾斜線，不隨意改寫 path。
- 命名空間正規化須與支援的 Vault 版本語意一致，不能任意合併不同安全範圍。
- 僅允許儲存非機密登入預設參數（`login.method`、`login.path`、`login.role`、`login.params`），提供 `vault-cli login` 自動合併並允許命令列即時覆寫（切換 `-method`、使用 `-` stdin token、`--help` 或 `--` 強制透傳時自動略過注入）。
- 嚴格禁止權杖、密碼、JWT、`secret_id` 或任何機密欄位／字面值寫入設定檔。

### 5.3 持久化儲存

首次執行時建立目錄；不存在的設定檔視為空設定。JSON 損毀或版本過新時報錯，不自動覆蓋。使用同目錄暫存檔與原子替換，搭配跨程序鎖定避免並行修改遺失；驗證 Windows 重新命名／鎖定行為。限制目錄與檔案存取權限（POSIX 0700 / 0600；Windows 使用對應 ACL）。

## 6. 原廠指令透傳

封裝工具只處理自身前綴參數及實例別名。其餘原廠參數保留原順序與內容（安全限制見第 8 節），不得用字串拼接重建 shell 指令。

```typescript
import { spawn } from 'node:child_process';

// 示意：前置的路由、安全檢查與 權杖輔助程式自檢均已完成。
interface ExecutionContext {
  executable: string; // 已驗證的絕對路徑
  args: string[];
  env: NodeJS.ProcessEnv;
}

function executeVault(ctx: ExecutionContext): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(ctx.executable, ctx.args, {
      env: ctx.env,
      stdio: 'inherit',
      shell: false,
    });

    child.once('error', reject);
    child.once('close', (code, signal) => {
      // 實際版本應依 平台及訊號 決定相容的 結束狀態。
      resolve(code ?? (signal === 'SIGINT' ? 130 : 1));
    });
  });
}
```

完整執行環境由安全邊界建立，不能直接以 `{ ...process.env, VAULT_ADDR: url }` 視為安全隔離。

### 6.1 執行檔解析

- Windows 查找套件內隨包的 `vendor/bin/vault.exe`；Linux/macOS 查找 `vendor/bin/vault`（Windows ARM64 透過官方 `windows_amd64` 執行檔模擬執行）。
- 支援明確設定的 `VAULT_CLI_VAULT_BIN` 絕對路徑覆寫（主要供整合測試與進階用途）；一律拒絕解析到 `.cmd` / `.bat` / `.ps1` 或封裝工具自身（經 `realpath` 確認），避免遞迴與 Shell 注入。
- 不從當前目錄或不受控的系統 `PATH` 靜默回退執行未知同名程式。
- 隨包執行檔尚未安裝時，顯示執行 `vault-cli setup` 的提示並回傳非零結束代碼。
- npm 套件維持獨立 SemVer 版號（`1.0.0`）；`vault-cli version` 同時輸出封裝工具版號與隨包官方 Vault CLI 版號，而 `vault-cli <instance> version` 與 `vault-cli -- version` 維持原樣透傳給原廠 `vault version`。

### 6.2 輸入輸出與結束代碼

- stdin/stdout/stderr 使用 `inherit`，支援原廠互動權杖輸入、OIDC、管線與輸出重導向。
- 成功轉送時封裝工具不額外輸出橫幅訊息或目標資訊至 stdout，以維持 JSON / Shell 管線相容性。
- 封裝工具診斷資訊使用 stderr，不包含敏感參數或機密資料值。
- 原廠正常退出時原樣回傳結束代碼；封裝工具自身錯誤使用非零結束代碼，具可辨識的錯誤訊息。
- 處理 SIGINT / SIGTERM 與 Windows 主控台 Ctrl+C，避免重複傳遞訊號、程序殘留及 OIDC 回呼連接埠未釋放。需做實機測試。

## 7. 身分驗證與憑證隔離

### 7.1 身分驗證

登入流程完全委派給官方 Vault CLI，不在 Node.js 中實作 OAuth2 / OIDC。

```bash
vault-cli mjm-staging login -method=oidc role=authentik
```

Vault CLI 的預設 OIDC 回呼可使用 `http://localhost:8250/oidc/callback`；應已列入 Vault Role 與 Authentik Provider 的允許回呼清單。封裝工具不修改回呼設定。

所有原廠支援的登入方式由原廠 CLI 處理，但不得因此繞過封裝工具的目標與權杖隔離檢查。

### 7.2 權杖輔助程式（Token Helper）

原廠權杖輔助程式通訊協定：

| 操作 | stdin | stdout | 結果 |
| --- | --- | --- | --- |
| `get` | 無 | 對應範圍的權杖；無快取則空 | 成功為 0 |
| `store` | 原廠 CLI 傳入的權杖 | 無 | 安全儲存後為 0 |
| `erase` | 無 | 無 | 清除後為 0（不存在可視為成功） |

所有錯誤寫 stderr，不輸出權杖，失敗回傳非零。不得在日誌中記錄 stdin 或 stdout 的權杖內容。

封裝工具產生專用的 `~/.vault-cli/vault.hcl` 與平台相容啟動器，透過子程序的 `VAULT_CONFIG_PATH` 指定，不修改使用者原有 `~/.vault`：

```hcl
token_helper = "/absolute/path/to/.vault-cli/token-helper"
```

已針對官方 `vault` v2.2.2 實測確認：`vault.hcl` 的 `token_helper` 僅接受單一檔案絕對路徑（不支援夾帶命令列參數）。因此封裝工具會依平台原子建立受本人 ACL / `0700` 保護的啟動器（Windows 為 `~/.vault-cli/token-helper.cmd`、POSIX 為 `~/.vault-cli/token-helper`）直接指向 `process.execPath` 與隨包 `dist/auth/token-helper-bin.js`，確保 `vault` 子程序可直接安全啟動並讀取受控的 `VAULT_CLI_CREDENTIAL_SCOPE`，絕不回退至 `~/.vault-token`。

### 7.3 憑證識別鍵

權杖依安全範圍區隔，而非只依別名：

```text
scope = canonical-server-url + canonical-namespace
credentialKey = SHA-256(JSON.stringify([url, namespace]))
service = developers-homelab.vault-cli
```

同 URL、同命名空間的多個別名在 v1.0.0 刻意共享權杖；不同 URL 或命名空間則不得共享。若未來需要同一 Vault 範圍的多個使用者登入，再增加憑證設定檔維度。

輔助程式由受控子程序環境取得該次執行的範圍資訊，不使用可被其他 shell 修改的全域目前預設實例作為唯一依據。使用 `VAULT_CLI_CREDENTIAL_SCOPE` 傳入已解析的安全範圍識別鍵，並驗證其格式；父程序必須覆寫外部同名變數。

### 7.4 憑證儲存

| 平台 | 儲存後端 |
| --- | --- |
| Windows | Windows Credential Manager |
| macOS | Keychain |
| Linux | 機密資料 Service / 相容安全 Keyring |

```typescript
interface CredentialStore {
  get(key: string): Promise<string | null>;
  store(key: string, token: string): Promise<void>;
  erase(key: string): Promise<void>;
}
```

v1.0.0 採用 `@napi-rs/keyring`（Rust `keyring-rs` 預編譯 N-API 原生綁定，無需 `node-gyp`）。Linux 預設強制鎖定 `{ linux: { store: 'secret-service' } }` 採失敗即拒絕策略（避免靜默退回重開機即失效的 `keyutils`；若無圖形介面之環境明確需要，須由 `VAULT_CLI_LINUX_KEYRING=keyutils` 主動啟用）；Windows 針對超過 1000 UTF-8 bytes 的長權杖實作透明分段儲存以避開 Windows Credential Manager 2560-byte 上限。憑證儲存後端不存在、被鎖定或失敗時明確報錯，不使用明文 JSON 或原廠共享權杖作為備援方式。

### 7.5 權杖生命週期

- `vault-cli <instance> login ...` 將新權杖儲存於所選範圍。
- `vault-cli <instance> token lookup` 等指令由輔助程式取得該範圍的權杖。
- 原廠 `-no-store` 等選項保持原生語意。
- 權杖過期後交由原廠回報，使用者可再次登入；不自動重試修改機密資料的操作。
- 遠端撤銷可使用原廠 `token revoke -self`；本機快取清除可於未來增加明確的封裝工具命令，兩者語意不可混淆。
- config 移除或修改不得將快取權杖傳給另一伺服器；若清理失敗需回報，不可宣稱已完成撤銷。

## 8. 安全邊界

### 8.1 受控執行環境

所選實例的 URL 與命名空間為正常模式的唯一連線來源。每次執行建立獨立子程序環境變數，不修改父 Shell 或全域 OS 設定。

| 設定項目 | v1.0.0 規則 |
| --- | --- |
| `VAULT_ADDR` | 覆寫為所選實例 URL |
| `VAULT_NAMESPACE` | 設為所選命名空間；root 時移除外部值 |
| `VAULT_CONFIG_PATH` | 覆寫為封裝工具專用設定 |
| `VAULT_CLI_CREDENTIAL_SCOPE` | 覆寫為所選安全範圍 |
| `VAULT_TOKEN` | 移除繼承值，避免跨實例權杖洩漏 |
| `VAULT_AGENT_ADDR`、代理／路由／重導向覆寫 | 禁止未受控的端點或轉送覆寫；預設清除相關繼承設定 |
| `VAULT_SKIP_VERIFY`、TLS 信任／用戶端憑證覆寫 | 不繼承未受控安全設定，預設保留 TLS 驗證 |
| 其他環境變數 | 以明確允許清單或分類規則處理；保留必要 OS / 終端機環境 |

實作必須依支援的 Vault 版本盤點所有會影響目標、命名空間、權杖、代理、TLS、重導向的 CLI 旗標及環境變數（含大小寫差異與不同旗標拼法），不可只依上表的範例判斷。對未知的新安全敏感設定，採失敗即拒絕策略。若 `VAULT_TOKEN` 已由外部提供，封裝工具可在 stderr 提醒該值未被採用，但不得印出內容。

### 8.2 旗標與連線端點覆寫

原則上保留原廠 CLI 參數；唯可能使實際連線目標與憑證安全範圍不一致的參數必須拒絕。例如：

```bash
vault-cli mjm-staging status -address=https://other.example.com
vault-cli mjm-staging secrets list -namespace=other
```

拒絕 `-address`、`-namespace`、`-agent-address` 及可覆寫 TLS、代理等安全設定的原廠旗標（包含 `--` 形式、`=value` 與獨立 value 的形式），並提示使用者新增或修改實例。`--` 原廠轉送模式亦不可繞過此限制。

旗標檢查需符合原廠各命令的參數邊界，不能誤判機密資料資料欄位中的普通字串；對無法可靠判定的參數組合拒絕執行。原廠 CLI 可能支援其他網路重導向行為，需驗證跨來源網域重導向是否會傳送權杖；不可將已配置的多實例快取視為對不可信 Vault 伺服器、惡意代理伺服器或本機同帳號惡意程序的完整安全沙箱。

對會讀取額外 server/agent 配置、啟動長時間程序或任意轉送認證的命令（如 `server`、`agent`、`proxy`、`operator migrate`），第一版應建立明確支援政策；未經驗證的本機背景服務 / 多端點操作不在預設支援範圍。封裝工具的定位為遠端 Vault 管理客戶端，而非隔離所有可能的原廠行為。

### 8.3 本機安全

- `spawn()` 使用參數陣列及 `shell: false`，避免額外 Shell 字串插值。
- 不記錄完整 `process.argv`、權杖、機密資料、HTTP 標頭或原廠輸出。
- 權杖只透過原廠權杖輔助程式通訊協定傳輸，避免寫入命令列或一般設定檔。
- 不關閉 TLS 驗證；內部 CA 支援列為後續擴充，或須先設計受控的各實例獨立的信任設定。
- 原廠 `vault login` 可能依原生行為印出權杖，封裝工具不額外複製、截取或記錄；使用者應避免將其輸出放入 CI 日誌。
- npm 套件及依賴固定版本並進行供應鏈安全檢查；原廠執行檔由使用者信任的來源安裝。

## 9. 專案目錄結構

```text
vault-cli/
├── docker/
│   └── vault-test/
│       ├── compose.yml                  # 本機測試用雙 Vault 服務定義（vault-server-a / vault-server-b）
│       └── compose.override.example.yml # Runestone Traefik HTTPS 路由範本（複製為 compose.override.yml）
├── scripts/
│   └── postinstall.mjs          # 安裝期自動下載並校驗官方 Vault CLI
├── src/
│   ├── index.ts
│   ├── commands/
│   │   ├── setup.ts
│   │   ├── version.ts
│   │   └── config/
│   │       ├── add.ts
│   │       ├── modify.ts
│   │       ├── list.ts
│   │       ├── remove.ts
│   │       ├── use.ts
│   │       ├── current.ts
│   │       └── lang.ts
│   ├── core/
│   │   ├── dispatcher.ts
│   │   ├── instance-resolver.ts
│   │   ├── flag-guard.ts
│   │   ├── vault-commands.ts
│   │   ├── execution-context.ts
│   │   ├── executable-resolver.ts
│   │   └── vault-executor.ts
│   ├── config/
│   │   ├── paths.ts
│   │   ├── schema.ts
│   │   ├── permissions.ts
│   │   ├── lock.ts
│   │   └── store.ts
│   ├── vault-binary/
│   │   ├── manifest.ts
│   │   └── installer.ts
│   ├── auth/
│   │   ├── token-helper.ts
│   │   ├── token-helper-bin.ts
│   │   ├── vault-config-file.ts
│   │   ├── credential-key.ts
│   │   └── credential-store.ts
│   └── i18n/
│       ├── types.ts
│       ├── index.ts
│       ├── en.ts
│       ├── zh-TW.ts
│       └── ja.ts
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── docs/
│   ├── README.en.md
│   ├── README.ja.md
│   └── design.md
├── package.json
├── tsconfig.json
├── tsconfig.build.json
├── tsconfig.test.json
├── README.md
└── LICENSE
```

`package.json` 設計規格：

```json
{
  "name": "@developers-homelab/vault-cli",
  "version": "1.0.0",
  "publishConfig": { "access": "public" },
  "description": "Multi-instance wrapper for the official HashiCorp Vault CLI with isolated OS keyring token storage and bundled official binary management.",
  "type": "module",
  "bin": {
    "vault-cli": "./dist/index.js"
  },
  "files": ["dist", "scripts/postinstall.mjs", "README.md", "docs/README.en.md", "docs/README.ja.md", "LICENSE"],
  "engines": { "node": ">=22" },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "build:test": "tsc -p tsconfig.test.json",
    "typecheck": "tsc --noEmit -p tsconfig.test.json",
    "postinstall": "node ./scripts/postinstall.mjs",
    "test:unit": "npm run build && npm run build:test && node --test dist-test/tests/unit",
    "test:integration": "npm run build && npm run build:test && node --test dist-test/tests/integration",
    "test:e2e": "npm run build && npm run build:test && node --test dist-test/tests/e2e",
    "test": "npm run test:unit && npm run test:integration",
    "prepublishOnly": "npm run build && npm test"
  },
  "license": "MIT"
}
```

主入口與輔助程式入口使用 `#!/usr/bin/env node`。

## 10. 錯誤處理

| 情況 | 行為 |
| --- | --- |
| 設定檔不存在 | 視為空設定 |
| 設定檔無效 / 版本不支援 | 報錯並保留原檔 |
| 別名已存在 / 不合法 | 報錯 |
| 實例不存在 / 未選擇 | 報錯，不回退至 localhost |
| Vault 執行檔不存在 | 提示安裝方式 |
| 憑證儲存模組或輔助程式不可用 | 報錯，不使用共享快取 |
| 跨範圍的 CLI 旗標 | 報錯並提示設定實例 |
| Vault API 錯誤／已封存／ACL 拒絕 | 原廠 stderr 與結束代碼原樣傳遞 |
| 使用者取消 OIDC 或 Ctrl+C | 結束子程序並回傳適當結束代碼 |

## 11. 測試與驗收條件

### 11.1 單元測試

- 實例新增、讀取、修改與刪除、重複別名、名稱衝突與特殊屬性名稱。
- URL / 命名空間正規化與不合法輸入拒絕。
- 路由優先順序：明確別名 > 環境變數 > 持久化預設值。
- 不存在的別名、無預設實例、預設移除、`--` 邊界與封裝工具/原廠版本指令。
- 原廠參數不被 Commander.js 重解析；保留空白、Unicode、JSON、`key=value`、stdin 與 `--`。
- 權杖識別鍵對不同 URL / 命名空間無混用；同範圍別名按規格共享。
- 環境變數過濾、旗標覆寫拒絕、TLS／代理程式／代理伺服器邊界。
- 語言解析、訊息翻譯與設定檔遷移。

### 11.2 整合測試

使用可記錄非敏感測試輸入的模擬 Vault 執行檔，檢驗 argv、環境變數、stdout/stderr、結束代碼、輔助程式通訊協定與錯誤路徑。不得在測試日誌中寫入真實權杖。

使用兩個隔離的 Vault 測試實例及專用憑證，測試：

1. A、B 分別登入後，各自仍能使用正確權杖。
2. 切換預設實例不覆蓋其他實例權杖。
3. A 的權杖不被送到 B，包含 URL 修改、命名空間修改、外部 `VAULT_TOKEN`、`-address` 等測試。
4. 輔助程式失敗不讀寫原廠 `~/.vault-token`，原有 `~/.vault` 不被修改。
5. stdout 的 JSON、stdin、pipe、原廠結束代碼保持一致。
6. 兩個封裝工具程序並行操作不同實例，不互相污染環境；並行設定修改不遺失資料。

### 11.3 端對端測試與發布門檻

| ID | 驗收條件 | 必要性 |
| --- | --- | --- |
| AC-01 | npm 全域安裝後 `vault-cli --help` 與 `version` 正常 | 必要 |
| AC-02 | 實例新增、讀取、修改與刪除與設定檔持久化正常 | 必要 |
| AC-03 | 明確別名與預設實例混合使用正常 | 必要 |
| AC-04 | Windows、Linux、macOS 原廠 CLI 轉送與結束代碼正確 | 必要 |
| AC-05 | OIDC 互動登入及回呼完成；取消後不殘留程序 | 必要 |
| AC-06 | 權杖以 URL / 命名空間隔離，並驗證跨實例不洩漏 | 必要 |
| AC-07 | 輔助程式或安全儲存不可用時失敗即拒絕 | 必要 |
| AC-08 | 不修改原廠使用者設定與權杖快取 | 必要 |
| AC-09 | 外部端點／命名空間／權杖覆寫不破壞隔離 | 必要 |
| AC-10 | en、zh-TW、ja 封裝工具訊息及原廠輸出完整 | 必要 |
| AC-11 | npm pack 安裝於乾淨環境後，輔助程式可真正由 Vault 啟動 | 必要 |
| AC-12 | 不記錄敏感資料，設定檔及本機憑證存取符合安全設計 | 必要 |

CI 建議使用 Windows / Ubuntu / macOS 測試矩陣，測試 Node.js 支援版本及明確選定的 Vault CLI 版本範圍。OIDC 使用隔離測試環境，不直接對正式 Vault 執行破壞性測試。

## 12. 實作路線圖

### 里程碑一 — 核心封裝工具（內部開發）

- 初始化 TypeScript / ESM 專案與 CI。
- 實作設定檔、實例新增、讀取、修改與刪除、預設實例與混合式路由。
- 實作執行檔解析、參數及輸入輸出透傳。
- 使用模擬執行檔進行測試；尚未完成隔離前不得宣稱可安全進行多實例登入。

### 里程碑二 — 安全與身分驗證（v1.0.0 發布前必要條件）

- 驗證 `VAULT_CONFIG_PATH` 與權杖輔助程式（Token Helper） 在支援 Vault 版本的行為。
- 選定安全憑證後端及 Windows 啟動器，完成平台封裝。
- 實作權杖隔離、環境與端點覆寫檢查。
- 通過雙實例、OIDC、非互動與取消流程測試。

### 里程碑三 — v1.0.0 正式發布

- 完成國際化、README、操作範例與支援矩陣。
- 執行 CI、npm pack 基本功能驗證，確認符合全部發布門檻。
- 發布 npm 套件；原廠 Vault 執行檔仍由使用者自行安裝。

### 未來擴充功能

- `doctor`、Shell 自動補全、實例匯入／匯出（不含權杖）。
- 受控的各實例獨立 CA／TLS 用戶端憑證設定。
- 憑證設定檔與本機權杖清除命令。
- 在不破壞安全隔離下支援進階 Vault 路由與 agent/代理伺服器。
- 評估將 Ollama CLI 與 Vault CLI 的通用實例設定、國際化抽成共用模組（不列為第一版必要工作）。

## 13. 設計決策與待確認事項

| 決策 / 待驗證項目 | 狀態 |
| --- | --- |
| 實例別名路由與持久化預設實例 | 已確認採混合模式 |
| `config add/modify/m/ls/rm/lang` | 沿用 Ollama CLI README 規格 |
| `config use/current`、`VAULT_CLI_INSTANCE` | 本設計擴充 |
| `--` 歧義排除、命名空間設定、URL/旗標限制 | 本設計新增安全與相容性提案 |
| 原廠指令透傳 | 已確認設計方向，安全敏感例外需驗證 |
| 依安全範圍隔離的權杖輔助程式 | 第一版必要條件 |
| 作業系統憑證函式庫／啟動程式 | 已定案：`@napi-rs/keyring` + `~/.vault-cli/token-helper(.cmd)`（已於 Windows 對 Vault `2.2.2` 實測通過） |
| 隨包官方 Vault CLI 管理與版本 | 已定案：`postinstall` + `vault-cli setup` 下載官方 Vault `2.2.2` 並強制驗證 `SHA256SUMS` |
| Vault 升級時的別名衝突偵測 | 已實作基線指令表 + `<vault> --help` 動態快取探索雙層比對 |
| Node.js 執行環境 | 已定案：Node.js `>=22`（CI 測試矩陣涵蓋 Node.js 22 / 24 / 26 LTS） |
| 授權條款 | 封裝工具採 MIT；隨包下載之官方 Vault CLI 採原廠 IBM BSL 1.1（保留 `vendor/LICENSE-VAULT.txt`） |

本文件為與 v1.0.0 實作同步的技術規格。權杖輔助程式通訊協定、Windows `.cmd` 啟動器與 Runestone 本機雙實例 HTTPS 隔離測試皆以真實 HashiCorp Vault CLI `2.2.2` 驗證。

## 14. 參考資料

- [Ollama CLI — npm README](https://www.npmjs.com/package/@developers-homelab/ollama-cli)
- [Ollama CLI — Repository](https://github.com/cymondez/ollama-cli)
- [HashiCorp Vault — Install](https://developer.hashicorp.com/vault/install)
- [HashiCorp Vault — CLI Usage](https://developer.hashicorp.com/vault/docs/commands)
- [HashiCorp Vault — Custom Token Helper](https://developer.hashicorp.com/vault/docs/commands/token-helper)
- [HashiCorp Vault — Building a Vault Token Helper](https://www.hashicorp.com/blog/building-a-vault-token-helper)
- [HashiCorp Vault — JWT/OIDC Auth](https://developer.hashicorp.com/vault/docs/auth/jwt)
- [Node.js — Child Processes](https://nodejs.org/api/child_process.html)

---

**核心設計：** 實例管理＋預設實例＋憑證隔離＋原廠指令透傳。
