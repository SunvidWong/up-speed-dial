# up-speed-dial 仓库分析 · 改造方案 · 升级建议

> 仓库地址：https://github.com/SunvidWong/up-speed-dial
> Up Speed Dial 是一个独立的新标签页 / 快速拨号插件（Manifest V3），基于 [conceptualspace/yet-another-speed-dial](https://github.com/conceptualspace/yet-another-speed-dial)（MIT）发展而来；已按「全新插件」重新命名与维护。

---

## 一、现状分析（架构总结）

### 1. 定位
一个替换浏览器新标签页（new tab）的「快速拨号 + 书签管理器」扩展，灵感来自 Opera，主打隐私友好、无广告无追踪。支持 Chrome / Edge / Firefox / Brave / Opera / Vivaldi。

### 2. 技术栈与结构
- **纯原生 JS + CSS，无构建系统、无依赖打包**（仅引入几个压缩版 lib：jQuery.slim / Sortable / Coloris / flexCarousel）。
- Manifest V3：
  - `background.js`：service worker，负责书签监听、缩略图抓取调度、上下文菜单、offscreen 文档管理。
  - `offscreen.js` + `offscreen.html`：在 offscreen document 里解析网页 DOM，抓取 Open Graph 图片并转成缩略图（base64）。
  - `index.js`（约 5000 行）+ `index.html` + `index.css` / `settings.css`：新标签页 UI、FLIP 动画、拖拽排序、设置面板。
  - `_locales/*`：16 种语言 i18n。
- **核心数据流**：
  1. 书签（bookmarks）是唯一「真源」，拨号就是 `Speed Dial` 书签文件夹下的条目。
  2. 缩略图缓存到 `chrome.storage.local`（键为 URL，值为 `{thumbnail, bgColor, thumbnails[], thumbIndex}`），用 `unlimitedStorage` 存 base64。
  3. 设置存 `chrome.storage.local` 的 `settings` 键。
  4. `chrome.storage.sync` 只用了 `showReleaseNotes`（极小）。

### 3. 已有能力
- 自动抓取缩略图（Open Graph + 截图两种路径，MV3 offscreen）。
- 自定义图片、文件夹、拖拽排序、搜索、时钟、列数/尺寸/比例等设置。
- 手动 Import / Export（导出 `yasd` JSON，含书签 + 文件夹 + 设置 + 缩略图）。
- 从 Netscape 书签 HTML / Speed Dial 2 / FVD / 旧版 YASD 导入。

### 4. 关键缺口（对应本次三项目标）
| 目标 | 现状缺口 |
|---|---|
| ① macOS 风格 | 无毛玻璃、无圆角系统、无弹簧动效；仅有简单的暗色扁平 UI |
| ② 自动备份到谷歌 + 多设备同步 | 只有手动导出 JSON；无自动备份、无 Google Drive、无跨设备拉取（书签本身靠浏览器自带同步，但缩略图/设置不跟） |
| ③ 开源壁纸 + 自动换壁纸 | 仅支持默认渐变图 / 手动上传自定义图；无开源图源、无自动轮换 |
| ④ 拨号图标自动截图（FVD 风格） | 编辑拨号图标时只能上传图片 / 填图片 URL；无「截取页面真实截图」能力 |

---

## 二、改造方案（已实现）

### ① macOS 风格（macOS Theme）
- 新增设置开关 `macosTheme`，通过 `<body class="macos-theme">` 驱动整站样式。
- 效果：
  - 毛玻璃（`backdrop-filter: blur(22px) saturate(180%)`）应用到顶栏、搜索框、右键菜单、弹窗、设置侧边栏。
  - 圆角升级（磁贴/菜单/弹窗/侧边栏）。
  - 磁贴弹簧式 hover 缩放（`cubic-bezier(0.34,1.56,0.64,1)`），作用在 `.tile-main` 内层，**不干扰 FLIP 动画写在 `.tile` 上的逐帧 transform**。
  - 文件夹标签胶囊化、时钟轻字重、半透明下拉框与开关。
- 涉及：`index.html`、`index.js`（settings 默认值/读写）、`index.css`（追加 `body.macos-theme` 样式块）。

### ② 自动备份到 Google Drive + 多设备同步
- 新增权限：`alarms`、`identity`、`downloads`；manifest 增加 `oauth2`（`client_id` 为占位，需替换成自己的 Google OAuth Client ID）。
- 新增 `background.js` 的 **SYNC / BACKUP MODULE**：
  - `buildBackupSnapshot()`：复用导出格式，打包书签 + 文件夹 + 设置 + 缩略图 + `exportedAt`。
  - Google Drive REST v3：`ensureDriveBackupFolder()`（应用专属文件夹）、`uploadSnapshotToDrive()`（multipart 上传）、`listDriveBackups()`、`downloadDriveBackup()`。
  - `chrome.identity.getAuthToken` 完成 OAuth（`drive.file` 作用域，最小权限）。
  - 自动备份：书签变更后 30s 去抖触发 + `chrome.alarms` 周期备份（6h / 每日 / 每周）。
  - 降级路径：未授权 Google Drive 时自动下载 JSON 到本地（可放入同步文件夹）。
  - 多设备同步：
    - 设置镜像到 `chrome.storage.sync`（`yasdSettings`）。
    - 启动时若开启 `autoSync`，拉取 Drive 最新备份并**合并式恢复**（书签去重合并、设置替换、缩略图合并），不破坏本地书签。
- 设置面板新增：连接/断开 Drive、自动备份开关 + 间隔、跨设备自动同步开关、立即备份、恢复最新备份、状态行。
- 消息协议扩展：`backupNow / setAutoBackup / connectDrive / disconnectDrive / listBackups / restoreBackup / getSyncStatus`。
- **注意**：Google OAuth 需要真实 `client_id`（manifest 中已留 `REPLACE_WITH_YOUR_GOOGLE_OAUTH_CLIENT_ID` 占位）；未配置时功能自动降级为「下载备份文件」。

### ③ 开源壁纸 + 自动换壁纸
- 图源：**Lorem Picsum**（`https://picsum.photos`，免费、无需 key、图片源自 Unsplash）。
- 新增 `background.js` 的 **WALLPAPER MODULE**：
  - `fetchPicsumWallpaper()`：随机种子拉取 1920×1080，转 data URI 缓存到 `chrome.storage.local.wallpaperSrc`。
  - `setWallpaperSource()`：`default | custom | picsum` 三态。
  - `setWallpaperRotate()` + `chrome.alarms`：每小时 / 每天自动轮换；`newtab` 模式在每次打开新标签页时轮换。
- 设置面板新增：壁纸来源下拉、自动更换开关、更换间隔、立即更换按钮。
- 消息协议：`setWallpaperSource / setWallpaperRotate / rotateWallpaperNow / wallpaperChanged`。

### ④ 拨号图标自动截图（FVD Speed Dial 风格）
- 在拨号「编辑」弹窗的缩略图选择区新增 **Screenshot（页面截图）** 按钮（与「Image File / Image URL / Background」并列）。
- 流程：点击 → 后台 `captureDialScreenshot` 复用 `capturePopupScreenshot`，在隐藏 popup 窗口中打开拨号 URL，等待渲染后 `chrome.tabs.captureVisibleTab` 截取真实页面 → 返回 data URI → 前端 `resizeThumb` 缩放到缩略图尺寸 → `addImage` 作为当前选中图插入轮播。
- 截图优先使用弹窗里当前填写的 URL（`rectifyUrl` 归一化），无则用原拨号 URL。
- 消息协议：`captureScreenshot`（含响应回调），新增 `screenshot / screenshotFailed` 文案。

---

## 三、升级建议（后续可做，按 ROI 排序）

### 高价值
1. **接真实 OAuth + 增量同步**：替换占位 `client_id`；把「整包覆盖」升级为「增量 patch」+ 冲突合并（保留书签 id 映射，避免跨设备重复）。当前方案书签去重是按 URL，够用但可更稳。
2. **多图源 / 壁纸画廊**：除 Picsum 外接入 Unsplash 官方 API、Pexels（需 key）、Wallhaven；加「壁纸历史 + 回退 + 收藏 + 定时淡入淡出」。
3. **缩略图同步优化**：base64 全量同步偏重；改为「只同步缩略图 URL + 指纹」，真图本地按需抓取，降低 Drive 体积与流量。
4. **macOS 主题深化**：跟随系统深浅色（`prefers-color-scheme`）、`backdrop-filter` 的 Safari 兼容、可选「交通灯」装饰、壁纸自动按亮度调整文字对比度（仓库里已有 `getAverageRGB`/`contrast` 雏形）。

### 中价值
5. **备份版本化管理**：Drive 里保留最近 N 份 + 智能清理；本地也存滚动快照（防误删）。
6. **导入/导出增强**：支持导出纯书签（无缩略图）、加密导出（`subtle.crypto` 对备份 JSON 加盐加密，保护隐私）。
7. **同步状态可视化**：显示上次备份时间/设备、冲突提示、同步日志。

### 工程健壮性
8. **加 lint / 测试**：目前无构建，建议引入 `eslint` + 最小单元测试（对 snapshot 打包/恢复、i18n 完整性做断言），避免 5000 行单文件继续膨胀。
9. **模块拆分**：`index.js` 已近 5000 行，建议按 `ui / render / settings / sync` 拆分，用 ES module（`<script type="module">`）或 bundler。
10. **i18n 完整性检查**：新增 key 已写入 `en`/`zh_CN`；其余 14 个 locale 会回退到 `en`（Chrome 默认行为），后续可批量补齐。

---

## 四、本次改动文件清单

| 文件 | 改动 |
|---|---|
| `src/manifest.json` | + `alarms` `identity` `downloads` 权限，+ `oauth2` 块 |
| `src/background.js` | + 消息响应化改造，+ SYNC/BACKUP 模块，+ WALLPAPER 模块，+ 闹钟与去抖自动备份 |
| `src/index.html` | + macOS 主题开关，+ 壁纸来源/轮换控件，+ 备份与同步设置区 |
| `src/js/index.js` | + 新 settings 默认值，+ 控件绑定与消息收发，+ macOS 主题应用，+ Picsum 壁纸/同步交互，+ 拨号截图按钮与处理 |
| `src/css/index.css` | + `body.macos-theme` 毛玻璃/圆角/弹簧动效，+ `.syncStatus` |
| `src/_locales/en/messages.json` | + 39 个英文文案 key |
| `src/_locales/zh_CN/messages.json` | + 39 个中文文案 key |

## 五、如何本地加载验证

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 「加载已解压的扩展程序」→ 选择本仓库 `src/` 目录。
3. 新标签页即被替换；点右上角齿轮 → Settings 可看到新增的 macOS Theme / Wallpaper / Backup & Sync。
4. Google Drive 备份需先在 [Google Cloud Console](https://console.cloud.google.com) 创建 OAuth Client（Chrome 扩展类型），把 client_id 填进 `manifest.json` 的 `oauth2.client_id`，然后重新加载扩展。

---

## 六、第二轮新增（v2 全部完成项）

1. **拨号图标截图（FVD 风格）**
   - 编辑弹窗新增「Screenshot」按钮：隐藏 popup 打开页面 → `captureVisibleTab` 截真实页 → 前端 `resizeThumb` → 插入轮播作为当前图标。
   - 新建弹窗新增「使用页面截图作为图标」复选框，创建书签后走 `captureScreenshotForDial`（`screenshotPrimary` 让截图成为主缩略图）。
   - 右键菜单新增「Refresh as Screenshot」。
   - 截图失败/不可用自动回退 Open Graph（offscreen 始终抓取 OG 图）。
2. **备份端到端加密 + 版本化**
   - 新增 `src/shared/backup-crypto.mjs`（PBKDF2 + AES-GCM），`background.js` 改为 module service worker 并 import。
   - 设置新增：加密备份开关、备份密码、保留份数；备份 JSON 加密后上传/下载。
   - Drive 保留最近 N 份（`pruneDriveBackups`）+ 本地滚动快照（`localBackupHistory`，最多 5 份）+「恢复本地快照」。
3. **壁纸多图源 + 历史/收藏/淡入淡出**
   - 提供器：Picsum（无 key）/ Unsplash（key）/ Pexels（key），缺 key 或失败自动回退 Picsum。
   - 设置新增 Unsplash/Pexels key 输入、收藏当前壁纸；背景切换走 `#wallpaperLayer` 淡入淡出。
4. **i18n 补齐 16 种语言**：新增 59 个 key 全部补入（en/zh_CN 为人工翻译，其余 14 种经 `tools/backfill-locales.mjs` 翻译并回填，全部语言 key 完全对齐）。
5. **工程化**：`package.json`（test/lint 脚本）、`eslint.config.js`（flat config）、`src/shared/` 模块、`test/backup-crypto.test.mjs`（node:test，4 用例全过）。
6. **OAuth 傻瓜化**：`docs/GOOGLE_OAUTH_SETUP.md`（从零创建 Client ID）+ `tools/check_manifest_oauth.mjs` 校验脚本。

## 七、最终文件清单

新增：`src/shared/backup-crypto.mjs`、`test/backup-crypto.test.mjs`、`tools/backfill-locales.mjs`、`tools/check_manifest_oauth.mjs`、`package.json`、`eslint.config.js`、`docs/GOOGLE_OAUTH_SETUP.md`。

改动：`manifest.json`（module SW + alarms/identity/downloads + oauth2）、`background.js`、`index.html`、`js/index.js`、`offscreen.js`、`css/index.css`、`css/settings.css`、全部 16 个 `_locales/*/messages.json`。

---

## 八、OAuth Client ID 已实际创建并接入（codex + computer-use 完成）

由 codex（`codex exec` + computer-use）在本机浏览器里实际操作 Google Cloud Console 完成，结果如下：

| 项 | 值 |
|---|---|
| 本地扩展 ID（`repo/src`，v3.16.6） | `neahgacmfpgbfglljfifhojhhkkboalg` |
| Google Cloud 项目 | `up-speed-dial` |
| **OAuth Client ID** | `23826484677-hohpact4nrcn532ekhin6fbrckoe4gt2.apps.googleusercontent.com` |
| manifest 改动 | `src/manifest.json` 第 31 行 `oauth2.client_id` |
| 校验 | `node tools/check_manifest_oauth.mjs` → 退出码 0 |

执行链路：加载本地扩展 → 取真实扩展 ID → 建项目 → 启用 Drive API → 完成 OAuth 同意屏幕（勾选「我同意 API 服务用户数据政策」，已获用户授权）→ 加测试用户 → 创建 Chrome 扩展类型 OAuth Client → 改 manifest → 跑校验（含基线/回滚自检）。

### 用户收尾（需手动）
1. `chrome://extensions` 重载该扩展。
2. 新标签页 → 设置 → Backup & Sync → Connect… 授权（未验证应用点「高级 → 继续前往」）。
3. 若报 `oauth2 not granted`：移除扩展后重新「加载已解压」选 `repo/src`。

### 复用说明
- 任务书：[docs/CODEC_TASK_PLAN.md](CODEC_TASK_PLAN.md)
- codex 提示词（可复用）：[docs/codex_prompt.txt](codex_prompt.txt)
