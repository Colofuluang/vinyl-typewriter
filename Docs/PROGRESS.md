# 项目进度存档点 (PROGRESS.md)

## 当前状态
- **当前阶段**：已完成 **Step 19（v4.2：纯前端 `.mid` 乐谱本地导入与多轨智能折叠）** 并通过实机验收及 `npx tsc --noEmit` / `npm run build` 零报错构建（首页 `/` First Load JS 为 `139 kB`）。
- **下一步任务**：v4.2 路线图已全部闭环，等待后续迭代或部署指令。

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
- [x] Step 10（v2.0-A）：「键盘琴房」模式与精选曲库亮灯跟弹教学（顶部「写字 / 琴房」双模式切换与 `AnalogOscilloscope` / 暖光画布无缝复用、`playPianoNote` 十二平均律三音色钢琴单音、`Q~U / A~J / Z~M` 三排白键映射与 6 首 C 大调精选曲谱、琥珀提示灯跟弹与试听定时器安全清理、防长按连发，已验收通过）
- [x] Step 11（v2.0-B）：自由简谱解析与 AI 定制教学乐谱（琴房顶部极简输入框与焦点/IME 防冲突及自动失焦、纯前端零延迟简谱解析器 `lib/jianpuParser.ts` 支持 4~80 音符跨三八度映射、DeepSeek `json_object` 定制谱曲路由 `app/api/compose-score/route.ts` 复用完整网安护栏与 21 白键严格校验及兜底慢板降级，已全部验收通过，v2.0 闭环）
- [x] Step 12（v2.1）：完整十二平均律与左手和声曲库（解除白键限制支持真实黑键与左手伴奏和弦 `harmony`，`playPianoNote` 同步铺底温暖左手和弦并重构 6 首原汁原味带黑键/和声精选曲谱，已验收通过）
- [x] Step 13（v2.2）：黑胶星轨律动琴房 Vinyl Orbit（`playPianoNote` 支持 `gainScale` 漏拍 `0.45` 柔声代奏，新增 `playOrbitPulse` 复古节拍心跳轻点；居中 `260×260px` Retina 黑胶星轨唱盘与连续时间轴、`4→3→2→1` 预备拍、任意字母/数字/空格键与盘面点击 `±220ms` 治愈踩拍及 `+180ms` 柔声不断流衔接，已验收通过）
- [x] Step 14（v3.0-A）：全屏去框「穿越银河星空」星轨舞台与电影级星芒粒子渲染（模式视觉彻底解耦：琴房隐藏黑胶三主题胶囊、同心圆底纹、暖光画布与底部示波器，移除所有圆角卡片与硬边框，选曲/简谱输入/控制退为上下边缘极轻无框透明悬浮层；`100vw×100vh` Retina Canvas 离屏预渲染 `#050814~#0C1328` 深空渐变与克制星云雾光 + 3 层 `lighter` 视差星尘，Catmull-Rom 平滑样条铺展音高星轨与 32% 黄金位领航流星；命中 `±220ms` 触发多层次十字星芒耀斑 + 双层金/银蓝星环 + 24~36 颗带阻尼拖尾粒子（总上限 ≤ 180 颗）+ 星轨局部提亮与微呼吸光晕，漏拍 `+180ms` 仍保持 `0.45` 柔声不断流，写字模式与 `/api/press-vinyl` 零回归，已验收通过）
- [x] Step 15（v3.0-B）：3D 纵深向前飞驰星轨 + 两侧掠过夜色山湖风景（纯 HTML5 Canvas 3D 透视投影、不引入 Three.js、60fps：地平线设于 24%、近景发光判定带约 78%，离屏预渲染深邃星空、极淡斜向银河、层叠远山剪影与地平线柔雾基底，并以 `getDepthFogAlpha` 远景夜雾淡入与地平线薄纱平滑衔接远景；沿 Z 轴与 BPM 同步掠过暗夜湖泊与水面星光倒影、成片深色松林剪影、零星微暖远灯与低空浮游流萤；8 条平行微光纵深轨道与横向重拍节拍线迎面铺开，棱面晶莹光块/星辰由小变大滑向判定带；`±220ms` 命中同步触发十字星芒、与上一颗命中音符间的流光弧线 Chained Light Arc、向上飘散的发光音符 `♪ / ♫`、局部轨道暖金/星蓝辉光点亮、透视双层椭圆光环与总上限 ≤ 180 的阻尼星尘粒子，保留 4 拍预备拍、漏拍 `+180ms` `0.45` 柔声不断流与无框边缘悬浮 UI，写字模式与 `/api/press-vinyl` 零回归，已验收通过）
- [x] Step 16（v3.1）：电影写实夜谷 × 无轨道「探索光团」× 物理拖尾烟花绽放（彻底移除简笔画松林、8 条轨道网格与横条判定线；底层全屏铺设 `/images/valley-night.jpg` 与柔和深空渐变兜底，叠加 Ken Burns 呼吸缩放 `1.03~1.10`、随探索光团联动的 `±14px` 视差位移、电影边缘暗角 Vignette 与前景 5 颗失焦散景光斑 Bokeh；透明全屏 Retina Canvas 采用 `lighter` 光学混合将音符散落于屏幕中上部 `16%~68%` 夜谷星海并以极淡星尘引力丝隐约相连，暖白/香槟金探索光团拖曳连续丝绸渐变尾迹 Smooth Tapered Ribbon Trail 随真实 BPM 蜿蜒飞向目标星点并触发柔和共振收缩光环提示踩拍；`±220ms` 命中触发双阶段电影物理烟花——① 高光内核瞬间闪耀 + 底层夜谷云雾瞬时环境反光 Ambient Scene Flash，② 40~56 根带空气阻尼、轻微重力下垂、连续弯曲流光尾迹与末段二次微闪 Crackling Glitter 的香槟金/银蓝/暖珊瑚烟花束（同屏火花硬上限 260 保持 60fps），保留 4 拍预备拍、任意键或轻触踩拍、漏拍 `+180ms` `0.45` 柔和代奏不断流与无框边缘悬浮 UI，写字模式与 `/api/press-vinyl` 零回归，已验收通过）
- [x] Step 17（v4.0）：Three.js 真 3D 月夜弯曲峡谷古道飞行世界（安装原生 `three` 与 `@types/three` 并通过 `next/dynamic(..., { ssr: false })` 懒加载 `components/Starlight3DStage.tsx`，首屏 `/` First Load JS 维持 `137 kB`；采用 `SEGMENT_LENGTH = 300` 周期对齐 S 形弯道 `getRoadCenterX(z)` 与按 `baseSlot` 奇偶位固定接力消除循环闪跳，谷底铺设程序化青石板古道、两侧为 `flatShading` 雕塑感低多边形山谷并结合 `GLTFLoader` 加载 `public/models/` 三层 CC0 `.glb` 植被（`Bushes/Grass/Flowers/Rocks/Pine Trees/Trees/Maple Trees`，缓坡带下沉 `-0.8` 稳根）与奇幻建筑群（`Castle Gate/Stone Wall/Stone Wall Towers/Wodden Temple/Tower House/Windmill/House/Castle/Mountains`，平缓台地四角取低再下沉 `-1.2` 零悬空）；精简高空星空至 260 颗（`y >= 48`）+ 512px 月海明月 + 4 阶段旅途氛围渐变；探索光团与音符锁定古道安全走廊 `|dx| <= 5.5`，相机锁定绝对水平面 `camera.up.set(0, 1, 0)` 平稳过弯防晕 3D；命中绽放清晰 `THREE.LineSegments` 火花线束烟花与 3 盏复用 `PointLight` 灯池，卸载彻底 `dispose` 全部 WebGL/GLTF 资源，写字模式与 `/api/press-vinyl` 零回归，已阶段性收口）
- [x] Step 18（v4.1 + 小修）：AI 联网搜谱（Tavily）+ 长版十二平均律带和弦谱曲 + 长简谱升级（`.env.example` 新增仅服务端可选 `TAVILY_API_KEY=`；`app/api/compose-score/route.ts` 声明 `maxDuration = 30`，Tavily `≤5s` 与 DeepSeek 共用 `18s` 总预算，查询词去双引号改搜 `${queryText} 文本简谱 数字简谱` 并对清洗截断 `≤2500` 字的 `<web_reference>` 做轻量音符密度校验，检出真实简谱或音名序列才标为 `source: "web"`，否则诚实降级为 `source: "ai"`；DeepSeek 升级 `max_tokens: 1800` 产出 36~80 音十二平均律 `48~84` + 左手和弦 `harmony` `≤3` 音单点过滤 + `durationBeats ?? beats` 兼容，异常兜底 38 音和声慢板并保留 `isFallback` 与单 IP 每日限流；`lib/jianpuParser.ts` 放宽至 120 音，`components/PianoRoom.tsx` 输入 `maxLength` 放宽至 600、更新占位文案与联网编排加载/来源提示，写字模式、`/api/press-vinyl`、海报导出与 `Starlight3DStage.tsx` 零改动，已验收构建通过）
- [x] Step 19（v4.2）：纯前端 `.mid` 乐谱本地导入与多轨智能折叠（新增纯前端零依赖 `lib/midiParser.ts` 本地 `ArrayBuffer` 解析标准 SMF Type 0 / Type 1，校验 `.mid/.midi` 扩展名、`≤ 1 MB` 体积与 `MThd` 魔数，拦截非法 `division <= 0` 或 SMPTE 时间码；完整支持 Running Status，仅采集 `Note On (0x9n)` 且 `velocity > 0` 事件并跳过鼓组 Channel 10；VLQ 硬限 4 字节且全链路越界检查，有效音符 `< 4` 友好拦截；解析首段有效 Tempo 夹逼 `55~140 BPM`、首组归零去前导静音、按 `≤ 0.06` 拍折叠主旋律 `48~84` + 最多 3 音左手和弦 `36~67` 并截取前 `240` 音，文件名去后缀清洗控制字符截断 `≤ 18` 字；`components/PianoRoom.tsx` 顶部无框输入细线右侧新增「导入 MIDI」图标按钮与隐藏文件选择器，选完清空 `value` 并自动失焦防按键冲突，写字模式、`/api/press-vinyl`、`/api/compose-score` 与 `Starlight3DStage.tsx` 零改动，已实机验收通过）

## 核心文件职责（开发过程中持续维护）
| 文件路径 | 职责说明 |
| :--- | :--- |
| `Docs/PRD.md` | 产品需求、视觉规范、AI JSON Schema 与安全护栏 |
| `Docs/PLAN.md` | 原子开发路线图（含 v1.1 ~ v4.2 迭代计划） |
| `Docs/PROGRESS.md` | 当前进度与文件地图（本文件） |
| `README.md` | 项目精炼说明文档（项目亮点、热/冷路径分层架构、本地运行步骤与 Vercel 环境变量及 Analytics 配置指引） |
| `.env.example` | 服务端环境变量模板（`DEEPSEEK_API_KEY` 与可选 `TAVILY_API_KEY`），`.gitignore` 忽略 `.env*` 并放行本模板 |
| `package.json` | 项目配置（`vinyl-typewriter`）与 Next.js / Tailwind / `lucide-react` / `html-to-image` / `@vercel/analytics` / `three` 依赖 |
| `app/layout.tsx` | 根布局、页面元信息、基础语言配置，以及 `@vercel/analytics/next` 的 `<Analytics />` 轻量埋点挂载 |
| `app/globals.css` | 复古胶片三套主题（`vinyl` / `rain` / `tape`）配色变量、系统衬线/等宽字体兜底、黑胶同心圆底纹、胶片颗粒层、黑胶旋转与弹窗升起动画，以及硬件音符键帽平滑衰减动效 |
| `app/page.tsx` | 主页面与顶部「写字 / 琴房」双模式视觉解耦调度（写字模式完整保留黑胶同心圆底纹、Canvas 暖光背景、三套主题胶囊与底噪/静音联动、`AnalogOscilloscope` 示波器、IME 防误触、节奏采集、12 句「深夜灵感签」、10 格五声音阶仪表条与「压制黑胶」`VinylCardModal` 流程；切入琴房模式自动隐藏三主题胶囊、黑胶底纹/颗粒/暖光层与底部示波器，将顶部导航化作无框透明悬浮层并全屏挂载 `PianoRoom`） |
| `app/api/compose-score/route.ts` | AI 联网搜谱与长版编曲服务端路由（`maxDuration = 30`，Tavily `≤5s` 与 DeepSeek 共用 `18s` 总预算；检索 `${queryText} 文本简谱 数字简谱` 并对 `<web_reference>` 做清洗、防注入转义与音符密度校验，仅命中真实音符线索且模型成功时返回 `source: "web"`，否则降级 `source: "ai"`；DeepSeek `max_tokens: 1800` 产出 36~80 音十二平均律 `48~84` + 左手和弦 `harmony` `≤3` 音 + `durationBeats ?? beats`，异常兜底 38 音和声慢板并保留 `isFallback` 与单 IP 每日限流） |
| `app/api/press-vinyl/route.ts` | AI 压片服务端路由（原生 `fetch` 对接 DeepSeek `deepseek-chat` + `json_object` + `max_tokens: 300`；实现 5~300 字与参数清洗、XML 标签隔离防 Prompt Injection、单 IP 每日 10 次限流、10 秒超时中断与异常兜底降级） |
| `components/AnalogOscilloscope.tsx` | Retina 适配低开销复古模拟示波器（从 `audioEngine.getWaveformData()` 读取 `fftSize=512` 时域波形并做 128 点下采样与二次贝塞尔/时域平滑，随三套主题呈现克制暖色微光波形，静音/无声或切后台时平滑归于细直线并降频轮询） |
| `components/PianoRoom.tsx` | 琴房控制器与无框悬浮 UI 容器（通过 `next/dynamic(..., { ssr: false })` 懒加载 `Starlight3DStage` 并配深午夜蓝黑渐变占位；管理曲库切换、长简谱/AI 联网搜谱输入（`maxLength={600}` + 加载/来源轻提示）、顶部无框本地「导入 MIDI」入口（选完清空 `value` 支持重复导入并自动失焦）、4 拍预备拍、任意键/轻触 `±220ms` 治愈踩拍与 `+180ms` `0.45` 柔声代奏不断流、示范试听与节拍心跳开关） |
| `components/Starlight3DStage.tsx` | 原生 Three.js 真 3D 月夜弯曲峡谷古道舞台（S 形周期弯道 + 奇偶位接力防闪跳、程序化青石板古道与 `flatShading` 雕塑感山谷、`GLTFLoader` 三层 CC0 `.glb` 植被与奇幻建筑群、260 颗高空星空与 512px 月海明月、4 阶段氛围渐变、水平防晕跟拍相机、`THREE.LineSegments` 火花线束烟花与 3 盏复用 `PointLight` 灯池，卸载彻底 `dispose` 全部 WebGL/GLTF 资源） |
| `public/models/` | 外部 CC0 `.glb` 3D 资产库（`Ultimate Stylized Nature Pack-glb/` 风格化林木草石与 `Ultimate Fantasy RTS-glb/` 奇幻古堡/城门/神庙/风车/山峰模型，按需异步加载） |
| `components/VinylCardModal.tsx` | 压片成功后的黑胶唱片卡片弹窗与一键高清海报导出（独立 `#vinyl-poster-card` 海报区与底部操作栏；透传 `seedText` 驱动确定性千人千曲重播；纯 CSS 渐变与内联 SVG 渲染音轨与 `palette` 双色封贴、禁用 `backdrop-filter`，支持原地定格暂停与 Esc 关闭；集成 `html-to-image` `toPng` 以 `pixelRatio: 2`、`backgroundColor: "#181614"`、`cacheBust: true` 导出高清 PNG，内置 `skipFonts: true` 降级兜底与状态反馈） |
| `components/VinylGlowCanvas.tsx` | 全屏 Retina 适配 HTML5 Canvas 背景层（`pointer-events-none`，按按键横向位置与音高渲染暖橙至奶油白胶片光晕与细圆环、退格反向收缩波纹，限制同屏 ≤ 25 光环并在卸载时清理动画帧与监听） |
| `lib/audioEngine.ts` | 纯前端 Web Audio API 敲字打碟、黑胶星轨琴房与千人千曲黑胶氛围引擎（物理键位五声音阶与三套主题音色/环境底噪；`playPianoNote(midi, normalizedX?, harmony?, gainScale?)` 支持完整十二平均律、柔和左手和弦铺底与漏拍 `0.45` 柔声缩放；新增 `playOrbitPulse(isDownbeat?)` 复古节拍心跳轻点；`masterGain` 后挂载 `AnalyserNode` 暴露 `getWaveformData()`；`startMoodLoop(mood, seedText)` 基于 FNV-1a + Mulberry32 确定性生成 8 套 Lo-Fi 和弦进行与轻主旋律并拆分 `vinyl / rain / tape` 三模式独立编曲织体） |
| `lib/jianpuParser.ts` | 纯前端零延迟自由简谱识别与解析器（0 Token，自动区分简谱与自然语言，支持 `1~7`、高音 `'`/`+`、低音 `.`/`-`、全角符号归一化、独立延音线 `-` 与休止符 `0`，精准映射至三排白键 `Z~M`/`A~J`/`Q~U` 并限制 4~120 音符产出 `PianoSong`） |
| `lib/midiParser.ts` | 纯前端零依赖标准 SMF（Type 0 / Type 1）`.mid/.midi` 本地二进制解析器（0 上传、0 额外体积负担；校验扩展名、`≤ 1 MB`、`MThd` 与非 SMPTE `division`，完整支持 Running Status、4 字节 VLQ 硬限与全链路越界检查，跳过鼓组 Channel 10 与 `velocity === 0` Note Off，首组归零去前导静音并按 `≤ 0.06` 拍折叠主旋律 `48~84` + 最多 3 音左手和弦 `36~67`，上限 240 音产出 `PianoSong`） |
| `lib/pianoSongs.ts` | 完整十二平均律（含真实黑键）与左手伴奏和声曲库（6 首原汁原味精选曲谱：《致爱丽丝》《卡农》《送别》《深夜雨滴》《欢乐颂》《小星星》，提供简谱/音名标签与向后兼容的 21 白键映射供自由简谱解析器与 AI 定制谱接口复用） |
| `lib/vinylTypes.ts` | 黑胶唱片 `VinylRecord` 类型定义、三套主题“深夜电台兜底唱片”配置，以及严格的 JSON 字段/低饱和复古色值/`bpm` 与音频参数白名单校验工具 |

## 遗留问题 / Bug 记录
- 暂无
