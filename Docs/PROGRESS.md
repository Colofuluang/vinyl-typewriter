# 项目进度存档点 (PROGRESS.md)

## 当前状态
- **当前阶段**：已完成 **Step 9（v1.2）：首屏「硬件仪器感」视觉升级** 并通过验收与 `npm run build` 零报错构建（未改动 `/api/press-vinyl`、海报导出逻辑与 Step 10 范围）。
- **下一步任务**：准备进入 **Step 10（v2.0-A）：「键盘琴房」模式与精选曲库亮灯跟弹教学**（或先行推送当前版本至 Vercel 验收）。

## 阶段进度
- [x] 立项三问与视觉定调（复古胶片 / 黑胶温暖风）
- [x] 生成 `PRD.md`、`PLAN.md`、`PROGRESS.md`、`RULES.md`
- [x] Step 1：初始化项目与复古胶片画布骨架
- [x] Step 2：纯前端 Web Audio 敲字打碟引擎
- [x] Step 3：Canvas 暖光动效、3 套主题切换与 IME 兼容
- [x] Step 4：AI 压片后端接口与网安护栏
- [x] Step 5：黑胶唱片卡片 UI 与氛围循环播放
- [x] Step 6：一键保存高清黑胶海报
- [x] Step 7：上线检查与 Vercel 部署（本地上线自检、埋点接入与部署文档已交付，待推 Vercel 公网验收）
- [x] Step 8（v1.1）：千人千曲与三模式差异化编曲（FNV-1a + Mulberry32 确定性 8 套七/九和弦进行 + 同调同移调五声音阶轻主旋律 + `vinyl / rain / tape` 三模式独立编曲织体，已听感验收通过）
- [x] Step 9（v1.2）：首屏「硬件仪器感」视觉升级（`AnalyserNode` 复古模拟示波器、10 格五声音阶微光键帽仪表条与音名/打击乐读数、「深夜灵感签」12 句短问轮换与焦点回落，已验收通过）

## 核心文件职责（开发过程中持续维护）
| 文件路径 | 职责说明 |
| :--- | :--- |
| `Docs/PRD.md` | 产品需求、视觉规范、AI JSON Schema 与安全护栏 |
| `Docs/PLAN.md` | 原子开发路线图（含 v1.1 / v1.2 / v2.0 迭代计划） |
| `Docs/RULES.md` | 协作铁律与工程避坑红线 |
| `Docs/PROGRESS.md` | 当前进度与文件地图（本文件） |
| `README.md` | 项目精炼说明文档（项目亮点、热/冷路径分层架构、本地运行步骤与 Vercel 环境变量及 Analytics 配置指引） |
| `.env.example` | 服务端环境变量模板（`DEEPSEEK_API_KEY`），`.gitignore` 忽略 `.env*` 并放行本模板 |
| `package.json` | 项目配置（`vinyl-typewriter`）与 Next.js / Tailwind / `lucide-react` / `html-to-image` / `@vercel/analytics` 依赖 |
| `app/layout.tsx` | 根布局、页面元信息、基础语言配置，以及 `@vercel/analytics/next` 的 `<Analytics />` 轻量埋点挂载 |
| `app/globals.css` | 复古胶片三套主题（`vinyl` / `rain` / `tape`）配色变量、系统衬线/等宽字体兜底、黑胶同心圆底纹、胶片颗粒层、黑胶旋转与弹窗升起动画，以及硬件音符键帽平滑衰减动效 |
| `app/page.tsx` | 首屏极简打字机页面（Canvas 暖光背景、三套主题与环境底噪/静音联动、中文 IME 防误触、静默打字节奏采集；v1.2 新增「深夜灵感签」12 句短问轮换与焦点自动回落、中下部模拟示波器与 10 格五声音阶微光键帽仪表条及实时音名/打击乐读数；「压制黑胶」`/api/press-vinyl` 联调与 `VinylCardModal` 透传） |
| `app/api/press-vinyl/route.ts` | AI 压片服务端路由（原生 `fetch` 对接 DeepSeek `deepseek-chat` + `json_object` + `max_tokens: 300`；实现 5~300 字与参数清洗、XML 标签隔离防 Prompt Injection、单 IP 每日 10 次限流、10 秒超时中断与异常兜底降级） |
| `components/AnalogOscilloscope.tsx` | Retina 适配低开销复古模拟示波器（从 `audioEngine.getWaveformData()` 读取 `fftSize=512` 时域波形并做 128 点下采样与二次贝塞尔/时域平滑，随三套主题呈现克制暖色微光波形，静音/无声或切后台时平滑归于细直线并降频轮询） |
| `components/VinylCardModal.tsx` | 压片成功后的黑胶唱片卡片弹窗与一键高清海报导出（独立 `#vinyl-poster-card` 海报区与底部操作栏；透传 `seedText` 驱动确定性千人千曲重播；纯 CSS 渐变与内联 SVG 渲染音轨与 `palette` 双色封贴、禁用 `backdrop-filter`，支持原地定格暂停与 Esc 关闭；集成 `html-to-image` `toPng` 以 `pixelRatio: 2`、`backgroundColor: "#181614"`、`cacheBust: true` 导出高清 PNG，内置 `skipFonts: true` 降级兜底与状态反馈） |
| `components/VinylGlowCanvas.tsx` | 全屏 Retina 适配 HTML5 Canvas 背景层（`pointer-events-none`，按按键横向位置与音高渲染暖橙至奶油白胶片光晕与细圆环、退格反向收缩波纹，限制同屏 ≤ 25 光环并在卸载时清理动画帧与监听） |
| `lib/audioEngine.ts` | 纯前端 Web Audio API 敲字打碟与 v1.1 千人千曲黑胶氛围引擎（物理键位五声音阶与三套主题音色/环境底噪；`masterGain` 后挂载低开销 `AnalyserNode` 并暴露 `getWaveformData()`，`KeySoundResult` 补充 `noteIndex` 与 `label` 音名/打击乐标识；`startMoodLoop(mood, seedText)` 基于 FNV-1a + Mulberry32 确定性生成 8 套 Lo-Fi 和弦进行与轻主旋律并拆分 `vinyl / rain / tape` 三模式独立编曲织体） |
| `lib/vinylTypes.ts` | 黑胶唱片 `VinylRecord` 类型定义、三套主题“深夜电台兜底唱片”配置，以及严格的 JSON 字段/低饱和复古色值/`bpm` 与音频参数白名单校验工具 |

## 遗留问题 / Bug 记录
- 暂无
