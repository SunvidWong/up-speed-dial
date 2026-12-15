# Up Speed Dial

<p>
  <a href="#install"><img src="assets/badges/install.svg" alt="Load unpacked — Chrome / Edge / Brave"></a>
  <a href="https://github.com/SunvidWong/up-speed-dial"><img src="assets/badges/github.svg" alt="GitHub"></a>
</p>

一个独立的新标签页 / 快速拨号浏览器扩展（Manifest V3），基于 [Yet Another Speed Dial](https://github.com/conceptualspace/yet-another-speed-dial)（MIT）发展而来，现以独立插件「Up Speed Dial」维护。

## 功能

- **macOS 主题**：毛玻璃（backdrop-filter）、圆角、磁贴弹簧动效、胶囊文件夹标签
- **快速拨号**：书签文件夹即拨号，拖拽排序、搜索、文件夹预览、时钟
- **页面截图缩略图（FVD 风格）**：编辑/新建拨号时可自动截取页面作为图标，失败回退 Open Graph；右键页面可「Refresh as Screenshot」
- **缩略图**：自动抓取 Open Graph / 截图，支持自定义图片、Image URL
- **开源壁纸自动换**：Picsum（免 key）、Unsplash、Pexels；每小时/每天/每次新标签页轮换；壁纸历史与收藏；淡入淡出切换
- **自动备份到 Google Drive**：`chrome.identity` OAuth（`drive.file` 最小权限），定时/书签变更去抖自动备份；未连接时降级下载 JSON
- **多设备同步**：设置镜像到 `chrome.storage.sync`，启动时可拉取最新 Drive 备份做合并式恢复
- **端到端加密备份**：PBKDF2 + AES-GCM（WebCrypto），口令不进入同步存储
- **备份版本化**：Drive 保留最近 N 份 + 本地滚动快照（最多 5 份）
- **隐私与无追踪**：无广告、无统计；书签是唯一真源

<a id="install"></a>

## 安装（Chrome / Edge / Brave）

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选择本仓库的 `src/` 目录。
3. 新标签页即被替换。

> 本扩展与商店版「Yet Another Speed Dial」是**两个不同的扩展**，可以同时安装（不同扩展 ID）。两者都声明了 New Tab 覆盖，Chrome 只会让其中一个接管新标签页；若想使用本扩展，请在 `chrome://extensions` 中把商店版停用即可（无需卸载）。本扩展不依赖商店版。

### Google Drive 备份

需要自己的 Google OAuth Client ID（Chrome 扩展类型）。步骤见 [docs/GOOGLE_OAUTH_SETUP.md](docs/GOOGLE_OAUTH_SETUP.md)。未配置时点「Backup Now」会自动下载 JSON 备份文件。

### Firefox

`browser_specific_settings.gecko.id` 保留为 `up-speed-dial@sunvidwong.github.io`，可加载调试；部分能力（如 offscreen、identity）以 Chromium 为优先。

## 开发

```bash
node --test                                   # 单元测试（backup-crypto）
node tools/check_manifest_oauth.mjs           # 检查 OAuth client_id 是否已配置
node tools/backfill-locales.mjs               # 补齐 16 种语言缺失的 i18n key
npm install && npm run lint                   # ESLint（flat config）
```

目录结构：

- `src/background.js` — MV3 module service worker：书签监听、缩略图调度、备份/同步、壁纸
- `src/offscreen.js` — offscreen document：解析页面抓缩略图
- `src/js/index.js` — 新标签页 UI
- `src/shared/backup-crypto.mjs` — 备份加密（PBKDF2 + AES-GCM）
- `src/_locales/*` — 16 种语言
- `tools/`、`test/` — 脚本与单测
- `docs/` — 分析、方案、OAuth 配置、codex 任务书

## 许可证

MIT。原项目版权归 conceptualspace 所有，本仓库保留原始版权与许可证声明（见 `LICENSE`）。
