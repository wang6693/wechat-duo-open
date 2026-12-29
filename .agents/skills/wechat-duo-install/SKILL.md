---
name: wechat-duo-install
description: 当用户说「帮我安装微信双助手」或要求安装、续装、检查微信双助手（WeChat Duo）时触发。全自动代办环境准备、Cloudflare 免费账户注册引导与隔离授权、云端部署、ChatGPT Your dot 与 Grok Bot 连接、原生任务创建与回传验证，最后在本机打开微信扫码页。不要用于普通微信聊天咨询，也不要改动用户无关的现有服务和任务。
---

核心原则：**凡是 AI 能自主代办的步骤，一律由 AI 自动完成，绝不推给用户手动操作。仅在必须本人完成身份验证、账号登录/同意授权或微信扫码时才简短通知用户。** 详细命令与边界见[安装操作说明](../../../AI-INSTALL.md)。

1. **自动定位或准备安装目录（零环境门槛）**
   - 若当前目录已有 `agent/setup.mjs`，直接在此工作；否则先检查用户主目录下已有的 `wechat-duo` 安装目录（保留已有 `.wrangler/agent.json`，严禁删记录重装）。
   - 全新安装时：Windows x64 若缺少 Node.js 24+，自动从官方发布页 `https://github.com/wang6693/wechat-duo-open/releases/latest` 下载便携包与 `SHA256SUMS.txt`，校验 SHA-256 后解压并执行 `Install.cmd --prepare-only`（自带签名 `runtime/node.exe`）；已有 Node.js 24+ 的环境可直接克隆或下载 `https://github.com/wang6693/wechat-duo-open` 最新正式版并按锁文件安装依赖。
2. **先查进度，幂等推进**
   - 若存在 `.wrangler/agent.json`，先运行 `node agent/setup.mjs status`（Windows 便携包无全局 Node 时用 `./runtime/node.exe`），严格按返回的 `next` 继续，不重复创建资源。
3. **Cloudflare 免费账户与最小权限隔离部署**
   - 询问或检查用户是否已有 Cloudflare 账户：从未注册过时运行 `node agent/setup.mjs signup` 直接打开 Workers Free 免费注册页（`$0`，无需绑域名、无需绑卡），仅请用户本人完成邮箱/SSO 注册与人机验证。
   - 运行 `node agent/setup.mjs install --isolated-auth`（默认双助手，也支持 `dot=昵称` / `grok=昵称` 单选或改名）。首次会打开仅含 7 项最小权限（不含 Billing Write）的 OAuth 授权页，请用户点击允许。若存在多账户，用 `node agent/setup.mjs accounts --isolated-auth` 自动识别空闲免费账户（`scripts=0`、`risk=no_warning`）并加 `--account=<ID>`，已有持续运行服务时引导新建独立免费账户隔离每日 13,000 GB-s 免费时长。出现任何收费提示立即停止。
4. **AI 自动连接双助手、创建任务并验证回传（零密钥暴露）**
   - **严禁读取、打印或截图 `.wrangler` 密文、管理密钥、请求头、Webhook 地址或二维码。**
   - `pair_dot`：运行 `node agent/setup.mjs task dot` 获取服务地址、专用名称 `Duo…` 和任务说明。由 AI 操作浏览器在用户已登录的 ChatGPT 中创建同名自定义 MCP OAuth 应用（未登录时仅请用户登录）；跳转到 `/authorize` 授权页时，读取页面上的 8 位一次性配对码并运行 `node agent/setup.mjs approve-dot <配对码>` 自动完成授权（无需剪贴板，也可用 `copy dot-key` 或 `pair dot`）。随后进入侧栏原生 Your dot 专属对话，启用该同名连接并发送任务说明创建 MCP Events 任务，就绪后自动执行 `node agent/setup.mjs verify dot` 直至 `verified=true`。
   - `pair_grok`：运行 `node agent/setup.mjs task grok`。由 AI 在 Grok Bot 添加同名 Remote HTTPS 连接器（地址 `/grok`，请求头名 `Authorization`；运行 `node agent/setup.mjs copy grok-token` 将密文直接写入本机剪贴板并粘贴到值栏，不经过模型上下文）。在 Grok Bot 用任务说明创建同名 Webhook 例行任务并启用该连接器；在任务的 Webhook 设置中依次点击复制 Webhook URL（执行 `node agent/setup.mjs hook-url`）和复制 Webhook 密钥（执行 `node agent/setup.mjs hook-key`，自动校验保存并清空剪贴板；剪贴板隔离环境则改用 `pair grok` 本机遮罩页），随后自动执行 `node agent/setup.mjs verify grok` 直至 `verified=true`。
5. **本机微信扫码、实收确认与原生定时推送**
   - 已选助手全部 `verified` 后，运行 `node agent/setup.mjs scan`（自动核对免费额度并在用户电脑打开临时二维码页），通知用户用独立微信扫码确认并在微信发一条测试消息（同时验证双助手实收并激活 `pushReady` 定时主动推送通道）。最后运行 `clear-clipboard` 清理剪贴板，告知管理网址、通过 `backup` 另存密钥的方式，以及可直接通过微信自然语言或平台原生定时任务定时推送消息、图片和文件。
