# 任务计划：为扩展创建 Google OAuth Client ID 并接入（交给 codex + computer-use 执行）

> 本文档是给具备「浏览器/屏幕自动化（computer-use）」能力的 agent（如 codex）执行的完整任务书。
> 目标明确、步骤可校验、遇到卡点按「兜底」处理。

---

## 0. 目标

获取一个 **Google OAuth Client ID**（Chrome 扩展类型），把它填入本仓库 `src/manifest.json` 的 `oauth2.client_id`，并校验通过。

最终产物（判定完成的标准）：
- `src/manifest.json` 中 `oauth2.client_id` 是形如 `数字-xxx.apps.googleusercontent.com` 的真实值（不再是 `REPLACE_WITH_...` 占位）。
- 命令 `node tools/check_manifest_oauth.mjs` 退出码为 `0`。

---

## 1. 环境前提

- 本仓库根目录：`/Users/mini/Desktop/harness/浏览器快速拨号/repo`
- 浏览器已打开，且已登录用户的 Google 账号（用户已确认）。
- 扩展已通过「开发者模式 → 加载已解压的扩展程序」加载了 `repo/src/`。
- 本机可用命令：`node`、`git`（无需安装依赖）。

---

## 2. 浏览器操作步骤（computer-use 执行）

> 说明：Google Cloud Console 界面可能是中文或英文，下面同时给出中英文标签，agent 按实际界面匹配。
> 若任一步需要 Google 二次验证（2FA）或账号密码，**停下并请用户本人完成该步**，然后继续。

### 步骤 A：获取扩展 ID

1. 在浏览器打开 `chrome://extensions`。
2. 确认右上角「开发者模式 / Developer mode」开关为 **开**。
3. 找到已加载的扩展（名称应为 `Up Speed Dial`，来源指向 `repo/src`）。
4. 复制扩展卡片上显示的 **ID**：一串 **32 位小写字母**（界面显示为 `ID: abcdefghijklmnopqrstuvwxyzabcd`）。
5. 记下这串 ID（后面步骤 E 要用）。

### 步骤 B：创建项目

1. 浏览器访问：`https://console.cloud.google.com/projectcreate`
2. 在「项目名称 / Project name」输入框填入：`up-speed-dial`
3. （组织/位置可保持默认，不必改动）
4. 点击「创建 / Create」
5. 等待页面提示项目创建成功并切换到该项目（顶部项目选择器应显示 `up-speed-dial`）。
   - **兜底**：如果用户已有项目、或顶部已选中一个可复用项目，则跳过本步，直接沿用当前项目。

### 步骤 C：启用 Google Drive API

1. 访问：`https://console.cloud.google.com/apis/library/drive.googleapis.com`
2. 点击「启用 / Enable」
3. 等待页面显示已启用（按钮变为「管理 / Manage」或出现 API 概览页）。

### 步骤 D：配置 OAuth 同意屏幕

1. 访问：`https://console.cloud.google.com/auth/audience`
2. 若弹出「用户类型 / User type」选择，选 **外部 / External**，点「创建 / Create」。
3. 填写表单（只填必填项即可）：
   - App name：`up-speed-dial`
   - User support email（用户支持电子邮件）：填**当前登录的 Google 邮箱**
   - Developer contact（开发者联系信息）：同上邮箱
4. 点「保存并继续 / Save and continue」，后续页面（范围、测试用户）先一路「保存并继续」。
5. 最后进入 **Audience / 测试用户（Test users）** 标签页：
   - 点「Add users / 添加用户」
   - 填入当前登录的 Google 邮箱，确认。
   - **兜底**：若找不到 Audience 标签，可访问 `https://console.cloud.google.com/auth/audience` 顶部切到「Audience」。

### 步骤 E：创建 OAuth Client ID

1. 访问：`https://console.cloud.google.com/apis/credentials`
2. 点击顶部「+ 创建凭据 / CREATE CREDENTIALS」→「OAuth 客户端 ID / OAuth client ID」。
3. 表单：
   - Application type（应用类型）：**Chrome 扩展程序 / Chrome extension**
   - Name（名称）：`up-speed-dial`
   - Item ID / Extension ID：粘贴 **步骤 A 得到的那串 32 位小写扩展 ID**
4. 点击「创建 / Create」
5. 弹窗会显示：
   - **客户端 ID / Client ID**：形如 `123456789012-xxxxxx.apps.googleusercontent.com`
   - 复制这个 Client ID。

---

## 3. 本地接入（codex 直接执行，无需浏览器）

拿到 Client ID 后，在仓库根目录 `/Users/mini/Desktop/harness/浏览器快速拨号/repo` 执行：

1. 编辑 `src/manifest.json`：
   - 把 `"client_id": "REPLACE_WITH_YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com"`
   - 改为 `"client_id": "<你刚复制的 Client ID>"`
2. 运行校验：
   ```bash
   node tools/check_manifest_oauth.mjs
   ```
   期望输出：
   ```
   manifest background type : module
   oauth2.client_id        : 123456789012-xxxxxx.apps.googleusercontent.com

   ✓ Client ID 已配置（结尾格式正确）。...
   ```
   且退出码为 `0`（命令可用 `echo $?` 确认）。
3. 运行单测确认无回归（可选但建议）：
   ```bash
   node --test
   ```

---

## 4. 交付与验证（交给用户后）

1. 回到 `chrome://extensions`，点该扩展的「重新加载 / Reload」。
2. 打开新标签页 → 右上角齿轮设置 → 「Backup & Sync」→ 点「Connect… / 连接…」。
3. 若出现 Google 授权窗口，点允许；若提示「此应用未验证」，点「高级 / 继续前往」。
4. 授权成功后设置页会显示「已连接到 Google Drive / Connected to Google Drive」。

---

## 5. 常见卡点与兜底

| 卡点 | 处理 |
|---|---|
| 找不到「新建项目」按钮 | 直接用直达链接 `https://console.cloud.google.com/projectcreate` |
| 顶部已有项目 | 复用现有项目，跳过步骤 B |
| OAuth 同意屏幕要填邮箱 | 用当前登录 Google 邮箱；若 agent 无法得知邮箱，停下问用户 |
| 需要 2FA / 密码 | 停下，让用户本人完成该步 |
| 授权提示未验证应用 | 点「高级 → 继续前往（不安全）」即可（仅测试账号可见） |
| Client ID 弹窗一闪而过 | 回到 `https://console.cloud.google.com/apis/credentials`，在 OAuth 2.0 客户端列表里找到刚创建的条目，点铅笔/编辑图标可再次查看 Client ID |

---

## 6. 成功判定清单（codex 自检）

- [ ] 已取得真实 Client ID（`*.apps.googleusercontent.com`）
- [ ] `src/manifest.json` 中 `oauth2.client_id` 已替换
- [ ] `node tools/check_manifest_oauth.mjs` 退出码为 0
- [ ] `node --test` 通过（4 个用例）

完成以上 4 项即视为任务完成。
