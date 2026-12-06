# 情绪黑胶打字机 · Vinyl Typewriter

一款面向桌面端用户的极简复古胶片风网页交互应用：打开即写，每次敲击都是零延迟的五声音阶与暖色光晕；写完点击「压制黑胶」，即可将此刻的碎碎念与打字节奏压制成一张可旋转播放、可保存分享的专属情绪黑胶唱片。

## 项目亮点

- **零外部音频依赖的打碟手感**：纯原生 Web Audio API 实时合成音效——`A-Z` 按横向键位映射跨两八度五声音阶（怎么敲都和谐）、`Space` 触发柔和低音底鼓、`Backspace` 模拟黑胶倒转搓盘、`Enter` 模拟唱针落针泛音，内置主限制器（`DynamicsCompressorNode`）防连击爆音。
- **复古胶片视觉与三套主题**：内置「深夜黑胶 / 雨夜留声 / 午后磁带」三套音色、环境底噪与低饱和暖色调配色；背景 HTML5 Canvas 实时扩散暖光波纹（上限 25 光环），完整兼容中文输入法（IME）。
- **AI 情绪黑胶与 Lo-Fi 循环伴奏**：结合文本内容与静默采集的打字节奏（字数、语速、停顿、退格数），生成电影感唱片名、复古双色封面、深夜电台 DJ 寄语与 `bpm / scale / texture` 参数，前端即时合成 Lo-Fi 循环和弦。
- **一键导出高清黑胶海报**：基于 `html-to-image` 导出 2x 高清 PNG 海报，采用纯 CSS 渐变与内联 SVG 渲染（规避 `backdrop-filter` 导出失真）。
- **上线级安全与成本护栏**：服务端密钥隔离、单 IP 每日 10 次限流、XML 标签隔离防御 Prompt Injection、严格 JSON 与复古色值白名单校验、10 秒超时中断及三套主题兜底唱片平滑降级。

## 冷热分层架构

为兼顾零延迟交互体验与可控的 AI 调用成本，项目采用「表层纯前端（热路径）+ 底层 AI 压片（冷路径）」分层设计：

| 层级 | 模块路径 | 职责与特性 | 成本与延迟 |
| :--- | :--- | :--- | :--- |
| **热路径（表层交互）** | `app/page.tsx`<br>`lib/audioEngine.ts`<br>`components/VinylGlowCanvas.tsx` | 键盘音效合成、Canvas 光晕动效、三套主题底噪、IME 兼容与打字节奏静默统计，全部在浏览器本地闭环完成 | **0 Token 成本**<br>零网络延迟 |
| **冷路径（AI 压片）** | `app/api/press-vinyl/route.ts`<br>`lib/vinylTypes.ts`<br>`components/VinylCardModal.tsx` | 仅在用户点击「压制黑胶」（5~300 字）时触发服务端路由，经限流、参数清洗、XML 隔离后调用 DeepSeek `deepseek-chat`（`json_object` + `max_tokens: 300`），输出经严格校验后渲染唱片并支持海报导出 | **单次低消耗**<br>单 IP 限 10 次/天<br>10s 超时自动兜底 |

## 本地运行方式

### 环境要求
- Node.js 20+（推荐 22/24）与 npm

### 启动步骤
1. 安装依赖：
   ```bash
   npm install
   ```
2. 配置本地环境变量（从模板复制并填入真实密钥）：
   ```bash
   cp .env.example .env.local
   ```
   编辑 `.env.local`：
   ```env
   DEEPSEEK_API_KEY=your_deepseek_api_key_here
   ```
   > 若暂未配置 `DEEPSEEK_API_KEY`，接口会自动平滑降级返回预设的「深夜电台兜底唱片」，不影响前端打碟、播放与海报导出体验。
3. 启动本地开发服务器：
   ```bash
   npm run dev
   ```
   浏览器访问 `http://localhost:3000` 即可体验（建议使用桌面端物理键盘）。

## Vercel 部署与环境变量配置指引

1. 将代码推送至 GitHub / GitLab / Bitbucket 仓库（确认 `.env.local` 已被 `.gitignore` 忽略，切勿提交真实密钥）。
2. 登录 [Vercel](https://vercel.com/) 并点击 **Add New → Project**，导入本仓库（Framework Preset 保持默认 **Next.js**）。
3. 在部署配置页或 **Project Settings → Environment Variables** 中新增服务端环境变量：
   - **Key**: `DEEPSEEK_API_KEY`
   - **Value**: 你的 DeepSeek API Key
   - **Environments**: 勾选 Production / Preview / Development（严禁添加 `NEXT_PUBLIC_` 前缀）
4. 在 Vercel 项目控制台的 **Analytics** 面板中启用 **Web Analytics**（项目已在 `app/layout.tsx` 挂载 `@vercel/analytics/next` 的 `<Analytics />`，无需额外脚本配置）。
5. 点击 **Deploy** 完成构建与上线，访问公网域名回归验证「敲字打碟 → 压制黑胶 → 循环播放 → 保存海报」完整链路。
