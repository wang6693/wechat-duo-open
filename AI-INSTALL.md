# 给 AI 助手的微信双助手自动安装说明（V1.1）

在用户本人的电脑上执行。核心目标：**让普通用户只说一句「帮我安装微信双助手」，最后用微信扫一扫即可使用。凡是 AI 可以代办的环境准备、注册页面打开、隔离授权、云端部署、连接器配置、任务创建与回传验证，全部由 AI 自主完成；仅在必须本人完成身份验证/登录授权或微信扫码时才通知用户。**

需要本机终端、网络、可操作用户浏览器的能力与持久本地目录。纯聊天环境无法操作终端时先说明限制。不要把本机临时页或二维码转发到公网，也绝不读取、打印或截图任何密钥与凭据。

## 一、零门槛环境准备（AI 全程自动代办）

1. **定位持久安装目录**：若当前目录已有 `agent/setup.mjs`，直接在当前目录执行。否则优先检查用户主目录下的固定目录（如 `~/wechat-duo` 或 `%USERPROFILE%\wechat-duo`）。只要目录内已存在 `.wrangler/agent.json`，必须保留原目录续装，只读检查文件是否存在，不读密文内容，严禁删记录重装。已有网页版或 Windows 便携版实例请使用原入口，另建实例无法恢复旧数据。
2. **自动获取官方版本与运行时**：
   - **已有 Node.js 24+**：若尚未下载源码，自动从官方公开仓库 `https://github.com/wang6693/wechat-duo-open` 获取最新正式发行版，按 `package.json` 锁定版本执行 `pnpm install --frozen-lockfile`；缺 pnpm 时执行 `npm exec --yes --package=pnpm@11.25.0 -- pnpm install --frozen-lockfile`。不全局安装依赖，不执行通用 `wrangler deploy`。
   - **缺少 Node.js 24+ 的 Windows x64 电脑**：无需让用户手动装开发环境。AI 自动从 `https://github.com/wang6693/wechat-duo-open/releases/latest` 下载最新 `WeChat-Duo-v*-win-x64.zip` 与 `SHA256SUMS.txt`，核对 SHA-256 一致后解压到持久目录，执行 `Install.cmd --prepare-only`（包内自带官方签名的 `runtime\node.exe` Node.js 24 LTS），后续命令用 `.\runtime\node.exe agent\setup.mjs ...` 执行。

## 二、Cloudflare 免费账户引导与隔离部署

1. **方案说明**：本项目需要持久化 SQLite Durable Objects、Workers KV、静态资源及 Workers AI（用于文档转 Markdown），并要求固定 HTTPS 域名绑定 ChatGPT OAuth 与 Grok 连接器。Cloudflare 临时预览账户（`--temporary`）有效期仅 60 分钟、不支持 Workers AI、认领后本地临时令牌失效且存在子域变更及共享额度混入风险，因此采用**独立免费账户 + 最小权限隔离 OAuth**方案。
2. **全新用户免费注册引导**：若用户从未注册过 Cloudflare，执行 `node agent/setup.mjs signup`，自动在浏览器打开 Cloudflare Workers 免费注册页（`https://dash.cloudflare.com/sign-up/workers-and-pages`，免费版 `$0`，无需域名、无需绑定信用卡）。仅在此步通知用户本人完成邮箱或 Google/Apple 注册及验证。遇到任何付费提示立即停止。
3. **隔离授权与多账户自动识别**：
   - 下文命令均以 `node agent/setup.mjs` 开头。首次部署执行 `install --isolated-auth`（默认启用双助手，也可按用户意愿传 `dot`、`grok=小星`、`dot=小白 grok=小星`）。
   - `--isolated-auth` 会将本次 Cloudflare OAuth 独立保存在安装目录 `.wrangler/cf-auth` 并写入安装记录，后续所有命令自动沿用该隔离凭据与系统代理，无需手动设置环境变量，也不会覆盖机器上原有的 Wrangler 登录。
   - 浏览器弹出 OAuth 授权页时（仅申请 `account:read`、`user:read`、`workers:write`、`workers_kv:write`、`workers_routes:write`、`workers_scripts:write`、`ai:write`，**不含 Billing Write**），若允许逐账户授权则只选独立免费账户，请用户点击允许。
   - 若授权下有多个账户，AI 自动运行 `accounts --isolated-auth` 读取脱敏账户列表（含各账户现有脚本数、是否已有实例及免费时长风险 `risk`）：若存在 `scripts=0` 且 `risk=no_warning` 的空免费账户，直接运行 `install --isolated-auth --account=<目标ID>`；若旧账户已有常驻服务（`risk=shared` 或已有其他 Worker），引导用户在 Cloudflare 控制台账户切换菜单新建一个独立免费账户再授权，防止挤占每日 13,000 GB-s 共享免费时长。
   - 全新空账户尚未设置 `workers.dev` 子域时，安装器会自动核实空账户并初始化随机子域、独立 KV、SQLite Durable Object、Workers AI、静态资源和本机加密保存的 64 位随机 `ADMIN_KEY`，无需用户在控制台点选任何配置。

## 三、按 `next` 状态自动完成双助手连接与验证

每次以 `node agent/setup.mjs status` 返回的 `origin`、`label`（形如 `Duo…`）和 `next` 为准。每位助手只建一个以该 `label` 命名的独立连接和任务，严禁修改用户已有连接和任务。

- **`pair_dot`（连接 ChatGPT Your dot）**
  1. 执行 `task dot` 读取服务地址（`<origin>/mcp`）、专用名称 `label` 和任务说明。
  2. AI 在浏览器打开用户 ChatGPT 的应用/插件目录（若未登录，仅请用户本人登录 ChatGPT），选择「添加自定义 MCP 服务器」，名称填 `label`，地址填 `<origin>/mcp`，认证方式选 **OAuth** 并连接。
  3. 浏览器跳转到同一域名的 `/authorize` 页面后，页面会显示 8 位一次性配对码（形如 `XXXX-XXXX`，2 分钟内有效）。AI 读取该配对码并在终端执行 `approve-dot <配对码>`，浏览器会在约 1.5 秒内自动完成授权并跳回 ChatGPT，全程无需复制粘贴管理密钥（若浏览器未自动跳转，也可执行 `copy dot-key` 写入系统剪贴板后粘贴到密码框，或使用 `pair dot` 本机交接页）。
  4. AI 点击 ChatGPT 侧栏中用户自己的原生 **Your dot** 专属助手（普通「新聊天」可能无法创建原生事件任务），启用刚创建的 `label` 连接，发送 `task dot` 的完整任务说明创建 MCP Events 任务，允许事件订阅与对应工具。
- **`await_subscription`**
  已完 OAuth 授权但尚未收到有效订阅。核对 Your dot 中同名任务是否已启用并允许 MCP Events，等待订阅生效后回读 `status`。
- **`pair_grok`（连接 Grok Bot）**
  1. 执行 `task grok` 获取服务地址（`<origin>/grok`）、`label` 和任务说明。
  2. AI 打开 Grok Bot（未登录时请用户登录），进入独立 Bot 的「设置 → Connect Apps → Add a custom connector」添加同名 **Remote HTTPS** 连接器，地址填 `<origin>/grok`，添加名为 `Authorization`（部分中文界面显示为「标题」）的请求头；终端执行 `copy grok-token` 将完整 `Bearer …` 值直接写入系统剪贴板（终端不回显密文），聚焦请求头的值栏直接粘贴并保存。
  3. 在该 Grok Bot 中启用同名连接器，发送 `task grok` 的完整任务说明创建同名 **Webhook 例行任务**。
  4. 打开该同名任务的 Webhook 设置（若网页端提示需在桌面端查看密钥，则在同账号 Grok Bot 桌面端打开同名例行任务的 Webhook 设置）：
     - 点击「复制 Webhook URL」，看到新的已复制提示后立即在终端执行 `hook-url`（本机自动校验域名、加密暂存并清空剪贴板）；
     - 点击「复制 Webhook 密钥」，看到新的已复制提示后立即在终端执行 `hook-key`（本机自动核对非网址且非连接器令牌，提交保存后销毁暂存并清空剪贴板）。
     - 若运行环境的浏览器与系统剪贴板隔离，则改用 `pair grok` 打开本机遮罩交接页粘贴保存（确认交接页自动关闭或提示「已保存」）。
- **`verify_dot` / `verify_grok`（自动回传校验）**
  确认对应任务已启用后，AI 自动执行 `verify dot` 或 `verify grok`（每端消耗一次合成探测额度，不发微信，不产生新增费用），回读 `verified=true` 后继续。`check_dot` / `check_grok` 表示已有探测记录，先核查平台任务活动，不盲目重发。
- **Grok 明确失败的定向修复**
  仅在 `next=check_grok` 且 `state=failed` 时，保留已建 Bot、连接器与任务，重新从同名任务的 Webhook 设置执行 `hook-url` + `hook-key`（或 `pair grok`），距上次探测满 60 秒后执行一次 `retry-grok`。结果未知或等待中时绝不重发。

## 四、本机微信扫码、实收验证与原生定时任务

- **`quota`**：管理接口出现 HTTP 500/429 时单独核查 Cloudflare 账户当日与前一日 Durable Objects 免费时长（每日 00:00 UTC 重置，总额度 13,000 GB-s，单实例 24 小时约需 11,059 GB-s）。
- **`scan`（通知用户本人扫码）**：所选助手全部 `verified=true` 后，执行 `scan`。安装器自动复核免费额度并在用户电脑屏幕打开本机二维码页（约 2 分钟有效，严禁截图或转存二维码）。此时通知用户：**使用未绑定其他机器人服务的独立微信扫一扫并在手机上确认**。确认后 `scan` 会自动等待首次轮询成功并返回 `next=receiving`。
- **实收与主动推送激活**：请用户在微信向该助手发一条不含隐私的测试消息，核实手机收到所选助手回复，并回读 `status` 确认 `pushReady=true`（主动推送通道已激活）。切勿仅凭 HTTP 200 宣称手机已收件。
- **原生定时任务与微信自然语言定时**：
  - **微信一句话定时**：用户可直接在微信发送自然语言（例如 `@ChatGPT 每天早上 8:30 给我发今日待办`、`@Grok 3 分钟后生成一张进度图发给我`、`查看我的定时任务`、`取消定时任务`），自动按时向微信主动推送消息、图片或文件。
  - **平台原生定时任务**：也可由 AI 或用户在 ChatGPT Your dot、Grok Bot 中直接创建原生定时任务/例行任务，启用同名连接 `Duo…`，按 `task dot|grok` 返回的 `nativeSchedule` 说明调用 `bridge_owner_push`（文字）及 `bridge_owner_push_file` / `bridge_owner_push_upload`（图片、文件）定时主动推送到微信。

## 五、收尾交付

执行 `node agent/setup.mjs clear-clipboard` 清空系统剪贴板。向用户提供管理网址、已验证助手昵称及定时任务用法，提醒保留安装目录和当前系统用户，并可通过 `node agent/setup.mjs backup` 将管理密钥备份到自己的密码管理器。安装完成后全部运行在用户自己的 Cloudflare 云端，无需电脑常开。
