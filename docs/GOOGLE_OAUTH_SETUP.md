# Google OAuth 配置（从零到可用）

> **固定扩展 ID**：`manifest.json` 现在包含固定的 `key`，因此无论把扩展解压到哪台电脑、哪个目录，扩展 ID 都是
> `cohcimpfeiccdnedmcldencchakindhl`。
> 创建 OAuth Client ID 时，**Item ID / Extension ID 必须填这个值**（不是本机路径生成的临时 ID）。
> 只有同一个 OAuth Client ID 对应这个固定扩展 ID，多台电脑才能共用 Google Drive 登录。
> 仓库的 `oauth2.client_id` 已填入与这个固定扩展 ID 对应的 Client ID，并且 OAuth 同意屏幕已发布为「正式版」；其他用户直接下载安装、点连接并登录自己的 Google 账号即可。以下步骤仅在你要换用自己的 Google Cloud 项目或 Client 时需要。

本扩展的「自动备份到 Google Drive」依赖 Chrome 的 `chrome.identity` + Google OAuth。
manifest.json 里的 `oauth2.client_id` 已配置为这个固定扩展 ID 对应的 Client ID。若你 fork 并换用自己的 Google Cloud 项目，请替换成用相同 Item ID 创建的新 Client ID。

## 一、创建 Google Cloud 项目并启用 Drive API

1. 打开 [Google Cloud Console](https://console.cloud.google.com/) 并登录。
2. 顶部项目选择器 → **新建项目**，名字随意（例如 `up-speed-dial`），创建后切换到该项目。
3. 左侧 **API 和服务 → 库**，搜索并启用 **Google Drive API**。

## 二、配置 OAuth 同意屏幕

1. **API 和服务 → OAuth 同意屏幕**。
2. User Type 选 **External**（个人/未验证应用即可自测），点 **Create**。
3. 填写：
   - App name：`up-speed-dial`
   - User support email：你自己的邮箱
   - Developer contact：你自己的邮箱
4. 保存。Scopes 页无需手动加（扩展通过 manifest 的 `oauth2.scopes` 声明 `drive.file`）。
5. Test users 页把你的 Google 账号加进去（未发布应用必须加测试用户才能授权）。

## 三、创建 OAuth Client ID（Chrome 扩展类型）

1. **API 和服务 → 凭据 → 创建凭据 → OAuth 客户端 ID**。
2. Application type 选 **Chrome 扩展**（旧界面叫 “Chrome App”）。
3. Name 随意；**Item ID** 填你扩展的 ID。
   - 打开 `chrome://extensions`，开启开发者模式，加载本仓库 `src/` 后，扩展卡片上会显示一个 32 位字母组成的 **ID**，复制它。
4. 创建后，复制弹出的 **Client ID**（形如 `xxxxx.apps.googleusercontent.com`）。

## 四、填入 manifest 并重载

1. 编辑 [`src/manifest.json`](../src/manifest.json)，把：
   ```json
   "client_id": "REPLACE_WITH_YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com"
   ```
   替换为你的真实 Client ID。
2. 回到 `chrome://extensions`，点扩展卡片上的 **重新加载**（Reload）。
3. 打开新标签页 → 设置 → Backup & Sync → **Connect…**，会弹出 Google 授权窗口，允许后即显示“已连接”。

> 注意：未发布的测试应用，Google 授权窗口可能提示“未验证应用”，点 **继续** 即可（仅你自己这个测试账号可见）。

## 五、常见问题

- **授权后仍提示 `oauth2 not granted or revoked`**：确认 Client ID 与扩展 ID 匹配，且账号已加入 Test users；必要时在 `chrome://extensions` 里先移除再重载扩展。
- **只想本地备份**：不接 Google Drive 也能用 —— 设置里点 “Backup Now” 会自动下载 JSON 文件，放到任意同步目录即可。
- **自动校验脚本**：仓库根目录执行 `node tools/check_manifest_oauth.mjs`，可检测占位符是否已替换并打印扩展 ID 说明。
