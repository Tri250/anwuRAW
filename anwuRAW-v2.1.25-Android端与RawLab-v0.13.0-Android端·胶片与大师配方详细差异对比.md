# anwuRAW v2.1.25（Android 端）与 RawLab v0.13.0（Android 端）· 胶片 与 大师配方 详细差异对比

> 分析对象：
> - anwuRAW（透影 Crystal）`release v2.1.25`（tag `9f461cbd`，"feat: P0-P1-P2 全量修复优化（12 项）+ release 工作流自检 + v2.1.25"），检出位于 `/tmp/anwuRAW-v2.1.25`
> - RawLab `release v0.13.0`（https://github.com/dancancer/RawLab/releases/tag/v0.13.0，build 25），检出位于 `/tmp/RawLab-v0.13.0`
>
> 域限定：**胶片（Film / Look / LUT）** 与 **大师配方（Master Recipes）** 两大功能域，Android 端优先，同时引用桌面/共享层证据。
> 所有引用均基于两仓库源码；行号对应该 release 检出。

---

## 0. 版本状态说明（先说清 v2.1.25 相对 v2.1.24）

- 远端仅有 `v2.1.15` 与 `v2.1.25` 两个 tag（`v2.1.24` 未打 tag）。`git log v2.1.15..v2.1.25` 显示：**没有任何提交触及** `src/utils/masterRecipes.*`、`src-tauri/src/lut_processing.rs`、`src-tauri/resources/film_luts`（60 cube）/ `master_luts`（14 cube）——数量与 v2.1.15 完全一致（`git ls-tree -r` 均为 61 / 14）。
- v2.1.25 tag 本身只 bump 版本号与 12 项 P0-P1-P2 修复（PTP/IP 导入、UltraHDR、线性 DNG、GPU 探测回退、HSL 探针、诊断记录器等），**不属于胶片/大师配方域**。
- 结论：**v2.1.25 的胶片与大师配方数据层与 v2.1.24 一致**；域内差异是 anwuRAW 与 RawLab 之间的架构差异，而非版本演进差异。RawLab 侧同理：v0.13.0 changelog 无胶片/配方新增（重点在曲线自由端点 X、Sony SSH、诊断），配方域最后一次大改在 v0.12.0（渲染性能优化）。

---

## 1. 结论速览（TL;DR）

| # | 维度 | anwuRAW v2.1.25（Android） | RawLab v0.13.0（Android） | 差异归属 |
|---|------|---------------------------|---------------------------|----------|
| 1 | 大师配方目录 | 14 个，settingsVersion 4 | 14 个，settingsVersion 4 | **逐字段 0 差异（同源移植）** |
| 2 | Android 端配方完整性 | 仅 14 个「大师 LUT」条区，**只有 LUT，无影调/HSL/曲线/分级参数** | 完整配方选择器，`applyRecipe` 覆盖 6 项基础 + v4 全量精修参数 | RawLab 完整，anwuRAW 移动端降级 |
| 3 | 配方强度语义 | 写入端缩放：`recipeToAdjustments()` 把缩放后的值写进 store + 快照/恢复开关 | 渲染端缩放：目录原值常驻 photo，`recipeScale=strength` 渲染时乘算，永不改写存储值 | 语义等价、实现相反 |
| 4 | 胶片内置数量 | 46 款胶片 LUT（RL·28 + 富士·12 + K·5 + F-Pro 400H）+ 14 大师 LUT | 10 款富士官方胶片模拟 + 29 BundledLooks（含 HDR Silver）+ 用户导入库 | anwuRAW 打包量大 |
| 5 | LUT 输入色彩空间 | **固定 V-Log 编码**（`linear_to_vlog`）供 scene-referred LUT | **双族自适应**：sRGB（display）/ F-Gamut→F-Log 或 F-Log2（`inputIsFLog`） | RawLab 保真更严谨 |
| 6 | 3D LUT 插值 | **四面体（tetrahedral）**，WGSL `sample_lut_tetrahedral` | **三线性（trilinear）**，GLES `lookup()`（大师 LUT 头注释即按 trilinear 下采样） | anwuRAW 精度更高 |
| 7 | 导入格式 | cube / 3dl / png·jpg·jpeg·tiff（HALD 图） | cube / VLT / RLOOK / **DCP→RLOOK 编译** + LUT 兼容性编译器 | 各有独占格式 |
| 8 | Look 库管理 | 内置只读删除保护 + 用户目录 + content:// 外存缓存 | 完整注册表（原子事务、坏条目隔离、重命名/删除、验证缓存、色彩契约） | RawLab 工程化更重 |
| 9 | 胶片浏览 UI | 平铺条区（内置/用户/大师三段）+ **当前图实时 GPU 缩略图** | 6 分类浏览（ALL/FUJI/KODAK/OTHER/CUSTOM/RECENT）+ 搜索 + 最近 12 + **静态 artwork PNG** | 预览思路相反 |
| 10 | 胶片附加质感 | 胶片颗粒（染料层逐通道噪声+密度响应曲线）+ **halation 光晕**（shader 内建） | 颗粒（grain size/roughness）+ 暗角；**无 halation/bloom**（架构文档明示"不做真 halation"） | anwuRAW 独有 halation |
| 11 | 场景推荐 | CLIP 场景识别（0.75 校准门控）→ 6 类参数配方补丁（非大师配方） | 无场景识别；配方经 Transfer（rawlab-transfer-v1）跨图复制 | 路线完全不同 |
| 12 | 版权/分发 | 直接把 RawLab 28 款三方 look 与富士官方 LUT 打进 APK | 28 款三方 look 标记 UNCONFIRMED，**二进制外部化**（build 时 `prepare.py` 拉取+sha256 校验） | anwuRAW 有合规敞口 |

---

## 2. 概念界定：两边「胶片」与「大师配方」各指什么

### 2.1 anwuRAW v2.1.25
- **胶片** = 特效域「LUT 滤镜」（`crystal.fx.lut` = "LUT 滤镜"）：内置 60 个 .cube（`src-tauri/resources/film_luts/`），前缀即分类——`RL·`×28（来自 RawLab BundledLooks）、`富士·`×12（富士官方 F-Log2 胶片模拟 LUT，33³ 下采样）、`K-`×5 与 `F-Pro 400H`×1（spektrafilm V-Log LUT，CC BY-SA 4.0）；外加用户导入与 Android content:// 外存缓存条区。另有 **14 个「大师 LUT」独立条区**（`crystal.fx.masterLuts`）。
  - 另有预设面板「滤镜」模式中一组参数化风格滤镜（`BUILTIN_FILTERS`，含 `film`/`goldBlack`/`cyber`/`vintage`/`faded` 5 个胶片组滤镜）——这是纯参数组合，不涉 LUT（CrystalPresetsPanel.tsx L48-134）。
- **大师配方** = 「配方」弹窗（桌面 PresetsPanel 按钮 L1326 打开 `MasterRecipesModal`，含「大师配方」+「胶片配方」两个 tab）：14 位摄影师风格配方 = **3D LUT + 6 项基础影调/色彩 + 8 通道 HSL +（v4）黑白点/自然饱和度/曲线/三区分级/清晰度/去雾**。数据在 `src/utils/masterRecipes.json`，逻辑在 `src/utils/masterRecipes.ts`。文件头明示 **"Master recipe catalog ported from RawLab (GPL-3.0-only)"**（masterRecipes.ts L5-9）。

### 2.2 RawLab v0.13.0
- **胶片（Film / Look）** = 编辑器 LOOKS 组的两个工具之一（工具 0 `film`）：内置 11 款 `Film.all`（中性 + 10 款富士官方模拟，文件名 `FLog2_to_<X>_65grid_V.1.00.cube`，EditSettings.kt L274-286）+ 29 款 `BundledLooks`（catalog.json：1 款 GPL 的 EKTAR 100 Phuket v2 + 5 款相机 look + 22 款 Kodak 系 + HDR Silver 独立目录）+ 用户 Look 库（CUBE/VLT/RLOOK/DCP）。
- **大师配方（Master Recipe）** = 工具 15 `master_recipes`：同一份 14 配方目录 `Shared/master-recipes.json`，规则由架构文档 `docs/architecture/master-recipes.md` 权威定义（v2/v3/v4 强度语义、传输、精修策略）。

> 直接结论：**anwuRAW 的大师配方目录就是 RawLab v0.13.0 目录的逐字节移植**（见 §3.1），其余一切差异都在「应用语义、渲染链路、UI 完整度」上。

---

## 3. 大师配方（Master Recipes）详细对比

### 3.1 目录数据：同源，0 字段差异

对两边 JSON 逐配方逐字段归一化 diff（对象键排序后 JSON 比较）：

```
total field diffs: 0    （14 个配方 × id/name/subtitle/summary/lutFileName/
                         contrastDelta/exposureDelta/highlightsDelta/shadowsDelta/
                         saturationDelta/tintDelta/hsl(3×8)/settingsVersion=4/
                         tone/atmosphere/curve/grading/legacyDefaults）
```

- anwuRAW：`src/utils/masterRecipes.json`（14 项，全部 `settingsVersion: 4`，如 `hamada_daylight_v2 滨田英明`、`takashi_yasui_zen 保井崇志`、`cinestill_800t CineStill 800T` 等）。
- RawLab：`Shared/master-recipes.json`（同一 14 项）；Android 端 `MasterRecipe.load()` 强制 `recipes.size == 14` 且 id 唯一（MasterRecipe.kt L26-31），settingsVersion 仅接受 3..4（L22）。
- LUT 资产：anwuRAW `src-tauri/resources/master_luts/` 14 个 `大师·<名字>.cube`（33³，头注释 `Gamma:sRGB to sRGB` → display-referred；测试断言 14 × 33³ 全部可解析，lut_processing.rs L900-922）；RawLab Android 从 assets `MasterRecipes/<lutFileName>` 物化（PhotoStorage.kt L396-401）。
- anwuRAW 端 `resolveMasterLutEntry()`：先按 `大师·<name>` 精确匹配，再按名字模糊匹配，并保留后端检测的 `isSceneReferred`（masterRecipes.ts L201-228）；RawLab 无需此类解析（lutFileName 即 assets 路径）。

### 3.2 应用语义：RawLab"覆盖写入、渲染端缩放" vs anwuRAW"覆盖写入、快照恢复、写入端缩放"

**RawLab Android**（权威规则见 docs/architecture/master-recipes.md）：
- 选择配方 → `EditSettings.applyRecipe()`（MasterRecipe.kt L67-74）：
  - `film="neutral"`、`recipeID=recipe.id`、`strength=1f`；
  - **覆盖** 6 项基础（exposure/shadows/highlights/contrast/saturation/tint）+ HSL；
  - v4 额外覆盖 blackPoint/whitePoint/vibrance/clarity/dehaze/colorGrading/curve，并把 legacy S 曲线量清零（`toneCurve=0f`）；
  - 文档明示：**"A recipe is an editable starting point: applying it writes its visible controls once"**，渲染/重开/批量恢复都不得重新套目录默认值（master-recipes.md L4-6, L26-33）；温度、降噪、锐化、镜头、几何、颗粒、暗角等独立项保留。
- **取消选择**（选"无配方"）= `selectFilm("neutral")`（AdjustmentDock.kt L465-467）——**不恢复用户之前的调整值**，仅回到中性胶片；换胶片/导入 look 同样会"materialize 每个配方拥有的字段"（master-recipes.md L69-73）。
- 强度滑杆（0–200%，默认 100，工具 0/15 下方共用，AdjustmentDock.kt L493-497）：`recipeScale = strength`（EditSettings.kt L118）在**渲染时**缩放 exposure/highlights/shadows/contrast/saturation/HSL（v3+）与黑白点/vibrance/clarity/dehaze/colorGrading（v4 refinementScale）；曲线按 `y' = x + strength × (y − x)` 位移缩放、分级轮只缩放饱和度（master-recipes.md L35-53）。**目录原值与用户后续手动微调永不改写**。
- 与 RAW 白平衡的互锁：`tint × strength` 叠加到 As-Shot tint 并钳位 ±150；配方 WB 解析跨编辑/换文件保持稳定（EditSettings.kt L313-318，MasterRecipeNativeTest.kt 全测）。

**anwuRAW**（MasterRecipesModal.tsx）：
- 应用（`handleApplyRecipe` L164-222）：
  - 先 `snapshotAdjustments()` 快照当前 19 项相关字段（L55-77：6 基础 + blacks/whites/vibrance/clarity/dehaze + hsl/curves/pointCurves/curveMode/colorGrading + lutPath/lutName/lutIntensity/lutIsSceneReferred/activeTools）；
  - `recipeToAdjustments(recipe, intensity)` 把配方按强度**换算后写入 store**（写入端缩放：`scale = clamp(strength,0,200)/100`，曝光按 0.8 滑杆系数换算、tint 按 1.5 相对系数换算，HSL 逐通道钳位 ±100，曲线位移同款公式 `y' = x + scale × (y − x)`，分级轮只缩放饱和度——与 RawLab 语义逐条对应，masterRecipes.ts L120-187 + 注释 L146-148）；
  - **先验证后写入**：`load_and_parse_lut` 预解析 LUT 进后端缓存，失败则 toast 提示且不置 lutPath（L191-208）——防"配方后画面异常/全黑"回归；
  - 写入 `lutPath/lutName/lutSize/lutIntensity/lutIsSceneReferred` 并激活 8 个配方涉及的编辑工具分区（RECIPE_TOOL_IDS L41-53）。
- **再次点击同一配方 = 开关**：恢复快照、清 activeRecipeId、强度回 100（L169-177）。快照在"点击时从 store 现取"且**换图才复位**，避免悬停预览值污染 undo 基线（L120-131 注释）。
- 强度拖动：按当前配方**重新计算整组 patch 并同步 lutIntensity**（L247-261）。等价于 RawLab 的渲染端缩放效果，但每次都重写 store 值；RawLab 是"存储值不动、渲染乘算"。
- 非配方拥有的滑杆保持原值（recipeToAdjustments 只返回配方拥有的键，masterRecipes.ts L116-119 注释）——两边"部分覆盖"的粒度一致。

**差异点小结**：
1. 开关语义：anwuRAW 有显式快照恢复（toggle-off 还原到应用前）；RawLab 依赖其 Adjustment History/Reset 体系，取消配方=物化中性，不自动还原。
2. 强度缩放位置：渲染端（RawLab，天然支持"用户改值后再拖强度"的组合）vs 写入端（anwuRAW，拖强度=重算 patch，用户在配方字段上的手动微调会被覆盖）。
3. v4 语义对齐度：曲线位移公式、分级仅缩放饱和度、HSL v3/v4 版本门控——anwuRAW 均忠实移植（masterRecipes.ts L146-184 与 master-recipes.md L35-53 逐条对应）。

### 3.3 渲染链路：LUT 输入色彩空间与插值

**RawLab（GLES 后端，lutools/src/gpu/gles_photo_shader.h）**：
- `lookup()`（L68-82）：**三线性插值**（clamp→floor/high→三轴 mix）。
- 应用阶段（`evaluate()` L170-186）：`linear = toSrgb × inputColor × exposureWB` → `neutral()`（基调映射）→ LUT → 之后才是黑白/高光阴影/曲线/HSL。即 **LUT 位于基调映射之后、影调控制之前**。
- 输入色彩空间**双族自适应**：
  - `inputIsSRGB` → 直接用 display 像素（display-referred LUT）；
  - 否则 `toFGamut × linear` → `encodePhotoLog(..., inputIsFLog)` —— **区分 F-Log 与 F-Log2**；`outputIsLog` 时 LUT 输出再走 `decodePhotoLog`（L179-184）。富士官方模拟 LUT（F-Log2 输入）与其它 log LUT 都能精确喂入。
- 强度：`pixel = mix(pixel, look, strength)`（L185）——同一 strength 同时缩放 LUT 混合与配方参数（§3.2）。

**anwuRAW（WebGPU/wgpu，src-tauri/src/shaders/shader.wgsl）**：
- `sample_lut_tetrahedral()`（L1674）：**四面体插值**（testing/harness.rs L558-593 有 Rust 对齐 oracle，注释"faithful port of sample_lut_tetrahedral"）。
- 双阶段挂载（由 `lut_is_scene_referred` 门控）：
  - **scene-referred**（L2148-2157）：`composite_rgb_linear` → `linear_to_vlog()`（L312-318，**固定 V-Log 编码**）→ LUT → `mix(default_tonemapped, lut_color, lut_intensity)` —— LUT 结果替代默认基调映射，位于曝光/曲线之前；
  - **display-referred**（L2197-2200）：位于曲线、蒙版曲线、**胶片颗粒之后**（颗粒刻意在 display LUT 前"在色调尺度内生长"，注释 R2-4 L2171-2173），`mix(final_rgb, lut_color, lut_intensity)`。
- 检测逻辑：读 LUT 头 12 行注释，含 `Gamma:sRGBto` → display-referred，否则 scene-referred（lut_processing.rs L50-78）。大师 LUT 头注释 `Gamma:sRGB to sRGB` → 走 display 分支。
- 差异风险点：anwuRAW 的 scene-referred 输入编码是**单一 V-Log 曲线**，而内置 `富士·` 系列 LUT 头是 `Gamma:F-Log2 to ...`（F-Log2 输入）——V-Log ≠ F-Log2，若这些 LUT 未按 V-Log 输入重制，场景参考挂载点存在色彩映射偏差的理论敞口；RawLab 用 `inputIsFLog` 双族显式区分避免了这类问题。（spektrafilm `K-`/`F-Pro 400H` 系列为 `vlog_srgb` bundle，与固定 V-Log 编码正好匹配。）

### 3.4 UI 与交互：Android 端完整性差距（本域最大差异）

**RawLab Android**：
- LOOKS 组网格：`film`（工具 0）+ `recipe`（工具 15）两个入口（EditorLayoutPolicy.swift mobileEditorTools / EditorTools.kt L54-60，Android 侧 mobileEditorGroups L75-77）。
- 配方选择器（AdjustmentDock.kt L589-613）：LazyRow 卡片，静态图标 `MasterRecipeIcons/<id>.png`，名称+副标题（3 个日文原名走本地化表 L81-106），radio 选中态 + 对勾角标；"无配方"在最前。
- 配方应用后与胶片共用一条 **0–200% 强度滑杆**（工具 0/15 下方，L493-497）。
- 批量导出界面同步显示"配方名 · 强度%"（BatchExportScreen.kt L184-201）。
- 悬停/实时预览：无桌面式 hover 预览（移动端以选中即应用 + 滑杆实时渲染代替）。

**anwuRAW Android（Crystal 移动端）**：
- **没有配方弹窗/选择器**：`MASTER_RECIPES` 仅被桌面 `MasterRecipesModal` 消费（全仓引用仅 masterRecipes.ts + MasterRecipesModal.tsx）。
- 移动端在特效域以「大师 LUT」独立条区开放**仅 LUT 部分**：`list_master_luts` → 14 个缩略图，点选 = `handleLutSelect`（与胶片 LUT 同链路），强度 0-200 + 清除（CrystalCategoryPanel.tsx L2095-2108 注释自述"桌面在大师配方弹窗消费，移动端此前从未调用……此处以独立条区展示，选择/强度/清除与胶片 LUT 同链路"，条区渲染 L2397-2427）。
- 即：**移动端应用大师配方 = 只应用 LUT，丢失 6 项影调/HSL/曲线/分级/氛围参数**；这些参数只有桌面配方弹窗会写入。
- 桌面弹窗能力（Android 上不可达）：静态 artwork 卡片（public/master-recipes/<id>.png）、hover 预览（previewOverride 渲染不提交）、双 tab（大师配方/胶片配方）、强度滑杆联动重算。
- 缩略图思路相反：anwuRAW 用 `generate_lut_previews` 在 Rust GPU 管线上**用当前图实时渲出每个 LUT 的缩略图**（lut_processing.rs L797-857：基底小图 + 单 LUT + lutIntensity=100 渲染，JPEG base64 返回；按图缓存、保留最近 6 组，CrystalCategoryPanel.tsx L2110-2156）；RawLab 用**静态 artwork PNG**（当前图无关）。

### 3.5 跨图/批量：传输语义 vs 无

- RawLab：`EditorAdjustmentTransfer`（EditorAdjustmentTransfer.kt L115-200）+ rawlab-transfer-v1.json：完整/部分配方传输、`recipe:<id>` 快速预设、传输上下文求解与"不可表示即拒绝"（master-recipes.md L61-73）；配方参与批量冻结设置（BatchJournal.kt L99 校验 settingsVersion ≤4）。
- anwuRAW：无配方级传输；但独有 **参考图追色**（ComputeColorMatch，Lab/Oklab 统计 → colorGrading/曲线补丁，多样片 Bures W2/robust-bures 聚合，CrystalCategoryPanel.tsx L319-338）——用像素统计达成"配方感"迁移，路线不同。

---

## 4. 胶片（Film / Look / LUT）详细对比

### 4.1 内置资产清单

**anwuRAW v2.1.25**（`src-tauri/resources/film_luts/`，60 cube + 1 许可证）：
| 前缀 | 数量 | 来源 | 格式特征 |
|------|------|------|----------|
| `RL·` | 28 | RawLab BundledLooks（Kodak 系 G'MIC 模拟 22 + 相机 look 5 + 影院拷贝 2383/2393 等） | 13³（G'MIC 件）/ 33³，`Gamma:sRGB to sRGB`（display） |
| `富士·` | 12 | 富士官方 F-Log2 胶片模拟（PROVIA/Velvia/ASTIA/经典负片/经典正片/ACROS/ETERNA×2/PRO Neg/WDR/EKTAR Phuket 强/F-Log2→Rec.709） | 33³（"Downsampled to 33 grid (trilinear) for size optimization"），`Gamma:F-Log2 to …`（scene） |
| `K-`/`F-Pro 400H` | 6 | spektrafilm v034（Andrea Volpato，CC BY-SA 4.0，SPEKTRAFILM_LICENSE.txt） | 25³，`vlog_srgb`（V-Log 输入 → sRGB 输出） |
| `大师·` | 14 | RawLab master LUT（33³ 下采样） | `Gamma:sRGB to sRGB`（display） |
- Android 分发：构建期生成清单（build.rs），APK assets 无法枚举 → 运行时 `ensure_bundled_luts_materialized()` 逐文件复制到 `app_data/resources/film_luts|master_luts`，含**空文件残损自愈**（上次写入中断留下 0 字节文件会删除重写，lut_processing.rs L96-137）；内置 LUT 删除保护（`Cannot delete built-in film emulations`，L729-732）。

**RawLab v0.13.0（Android）**：
- `Film.all` 11 款（中性 + PROVIA/Velvia/ASTIA/CLASSIC CHROME/CLASSIC Neg./REALA ACE/PRO Neg. Std/ETERNA/ETERNA BLEACH BYPASS/ACROS），文件 `FLog2_to_<X>_65grid_V.1.00.cube`——**65³ 官方网格**（anwuRAW 同源 LUT 被下采样到 33³）。
- `BundledLooks.load()` 29 款（assets `bundled-looks.json` ← catalog.json 改名，build.gradle.kts L112-118）：EKTAR 100 Phuket v2（GPL，自产自销 `experiments/ektar100-phuket-v2/generate.py`）+ 5 相机 look + 22 Kodak 系 + `HDR Silver.cube`（HDR 专用 look，含 `HDR Silver Master.json`，HDR 编辑器独立条区，AdjustmentDock.kt L244-270）。
- **二进制外部化**：仓库不含这 28 款三方 cube；gradle 构建先跑 `scripts/assets/prepare.py --group luts`（fetch→sha256 校验→缓存→物化，缺失即构建失败，build.gradle.kts L89-98）。`REDISTRIBUTION_BLOCKED.md` 明确 28 款三方衍生 LUT **重分发权限未确认（UNCONFIRMED）**，catalog.json 每项都带 license 字段。
-富士系 + BundledLooks 合并成 `LookChoice.builtIns`；用户导入库进 `state.looks`（PhotoStorage.kt L252-262）。

### 4.2 导入管线：格式、校验、兼容性

| | anwuRAW | RawLab |
|---|---|---|
| 支持格式 | `cube`、`3dl`、`png/jpg/jpeg/tiff`（按 HALD 图解析） | `cube`、`vlt`、`rlook`、`dcp`（**编译成 RLOOK**，最大 128MB 源/64MB 产物，LookLibrary.kt L374-376） |
| 入口 | `import_luts`（桌面文件对话框 + Android content://）；移动端按解析文件名后缀过滤（CrystalCategoryPanel.tsx L2158-2212） | `LookLibrary.importLook`（两段式 stage→原子改名，格式嗅探 RLOOK magic，LookLibrary.kt L107-163） |
| Android 存储 | 导入件写**外存缓存目录**（`get_android_cached_lut_path`，content:// 源按 URI 缓存），与用户 LUT 目录并列列出（lut_processing.rs L272-297, L637-645, L656-703） | 应用私有 Look 库目录 + `registry.properties` 注册表 |
| 校验 | `parse_lut_file` 语法级解析（尺寸/三元组数校验），损坏文件 import 时 warn 跳过；`load_and_parse_lut` 应用前再验证 | `NativeProcessor.validateLook`：格式/版本契约（cube v0、vlt v1、rlook v1/2）、`colorState` 色彩契约——7/8 态直接抛 `LUTColorContractException` 或标记 `compatibilityMode` + `appearanceUnverified` 外观未验证徽标（L144-153） |
| 兼容性处理 | 仅 `isSceneReferred` 头注释自动检测（决定渲染阶段） | **LUT 兼容性编译器** `prepareLutCompatibility(file, draft)`：导入时可按草稿改写 LUT 以适配目标色彩状态（mode 7/8 徽标在 UI 上标注"近似/提示"，AdjustmentDock.kt L306-314） |
| 管理 | 删除（右键/仅用户 LUT）、改名无 | 重命名、删除、坏条目（unreadable）原样保留+逐条删除、进程内文件锁 + 崩溃恢复（recoverInterruptedImports）——注册表工程化完整（LookLibrary.kt L165-259） |

### 4.3 浏览与预览 UI

**RawLab Android**（AdjustmentDock.kt L272-340 + LookBrowser.kt + FilmGrouping.kt）：
- 6 分类 chip：`ALL / FUJI / KODAK / OTHER / CUSTOM / RECENT` + 展开式搜索框（音译归一化匹配 NFD 去重音，LookBrowser.kt L10-12）。
- 分组规则：富士官方模拟→FUJI；`RawLab_look_*` 与 EKTAR Phuket→KODAK；相机 look 与用户导入→OTHER（FilmGrouping.kt L10-16）；胶片条带带分组分隔条。
- 最近使用 `RecentLooks`（去重、剔除中性、最多 12、可用性剪枝）。
- 卡片：静态 artwork PNG（`artwork/<name>.png`，80dp）+ 名称 + **兼容性/未验证徽标**；用户 look 有"更多"菜单（重命名/删除）+ 不可读条目告警行。
- 强度：工具 0 下方 0–200% 滑杆（film ≠ neutral 时启用）。

**anwuRAW Android（特效域）**：
- 三段平铺条区：LUT 滤镜（内置 60 + 用户 + 外存缓存合并列出）→ 大师 LUT（14）→ 暗角/颗粒/halation 等效果滑杆。
- **实时像素级缩略图**：每张图首次展开时后端 GPU 批量渲染全部 LUT 的 swatch（当前图 + 单 LUT + 100% 强度），按 `图路径|条目集` 键缓存、LRU 保留 6 组（CrystalCategoryPanel.tsx L2114-2156）；桌面 LUTControl 同链路且分"内置/自定义"两组 + hover 预览 + 右键删除（LUTControl.tsx L107-146, L214-246）。
- 强度：0–200 滑杆 + 一键清除（L2378-2394）。
- 无分类浏览/搜索/最近使用——60+ LUT 在移动端是一条横向长条。

### 4.4 渲染与质感

- **应用阶段**（详见 §3.3）：RawLab LUT 在基调映射后、影调控制前；anwuRAW display-LUT 在曲线+颗粒后（管线末端），scene-LUT 在曝光/曲线前。对同一 LUT，anwuRAW 的 display 路径会让颗粒"长在 LUT 里"，RawLab 是 LUT 后再进影调控制——混合同一 LUT 与手调参数时两者的可叠加行为不同。
- **胶片颗粒**：anwuRAW shader 内建（amount/size/roughness，逐通道染料层噪声去相关 0.35、中间调密度响应曲线，shader.wgsl L2174-2195）；RawLab 同样有 grain（size/roughness，PhotoEffectParameter），颗粒属 Effects 组。
- **Halation**：anwuRAW 独有 `halationAmount`（高光暖色光晕，cyber 滤镜即用），shader/管线内建；RawLab 架构文档明示当前控制"不产生局部布光、光学模糊或真实 halation"（master-recipes.md L103-107），lutools 全仓 grep 无 halation/bloom。
- **HDR look**：RawLab 有 HDR 专用 look 通道（HDR Silver / HDR Silver Master + 0–200% 强度，HDR 编辑时替换 film 工具内容）；anwuRAW 无 HDR 专用 look（但独有 UltraHDR 增益图导入，属 v2.1.25 修复项）。
- **相机/镜头侧胶片感**：RawLab 的"胶片"体系与 RAW 解码一体（F-Log2/F-Gamut 原生、X3F bridge 等）；anwuRAW 侧胶片感完全落在后期 LUT 层。

---

## 5. 场景推荐与配方的联动（Adjacent 差异）

- anwuRAW：预设面板 AI 推荐卡 → `scene_classify`（CLIP 零样本通道 + 校准概率 + `source/calibrated` 证据分级）→ 0.75 门控 → 6 类场景（landscape/portrait/night/food/street/macro）**参数补丁**（CrystalPresetsPanel.tsx L268-423）。识别失败/低置信度静默降级、换图跨图守卫、isReady 门控。**它推荐的"场景配方"不是大师配方**，而是真实管线参数组合。
- RawLab：无场景识别；配方的"复用"走 AdjustmentTransfer（把包括配方在内的调整结构化复制到另一张图）。
- 结论：两边都没有"场景→大师配方"的直接映射；v2.1.24 审计文档中"scene_classify→大师配方推荐卡"的表述在 v2.1.25 代码里应读作"场景→参数配方补丁"。

---

## 6. 差异点清单（按影响排序）

**P0（产品能力差距）**
1. ~~**Android 端大师配方不完整**~~ → **已修复（本次实施）**：移动端特效域「大师 LUT」条区升级为完整配方应用——点选 = 桌面弹窗同语义（`snapshotRecipeAdjustments` 快照 → `recipeToAdjustments` 参数补丁 + `load_and_parse_lut` 先验证再写入 → 再点同一配方恢复快照），并新增 0–200% 配方强度滑杆（联动重算补丁 + 同步 lutIntensity）与配方摘要展示。
2. ~~**LUT 输入色彩空间单一化**~~ → **已修复（本次实施）**：`detect_lut_color_path` 头注释检测三族（display / V-Log / F-Log2），`LutEntry.lutLogType` 全链路透传（列表/导入/预览 swatch/渲染），shader 新增 `linear_to_flog2`（公式与 RawLab `photo_log_shader.h` 一致），scene-referred 分支按 `lut_log_type` uniform 选择编码；新增资产族级回归测试（富士·→FLog2、K-/F-Pro→VLog、RL·/大师·→Display，196/196 通过）。
3. **三方 LUT 重分发合规**：RawLab 自己都把 28 款三方 look 标 UNCONFIRMED 并外部化二进制；anwuRAW 将同批 LUT（RL·）直接打进 APK 分发。建议至少保留来源清单与授权状态跟踪（现有 RawLab-GPL-3.0.txt 只覆盖 GPL 部分）。

**P1（工程与体验）**
4. 强度缩放实现路线：RawLab 渲染端缩放（存储值不动、支持"用户微调后再拖强度"）vs anwuRAW 写入端缩放（拖强度会重算并覆盖配方字段上的手动微调，靠快照恢复开关）。长看建议向"逻辑值常驻 + 渲染乘算"迁移。
5. 移动端胶片浏览缺失分类/搜索/最近使用（RawLab 6 分类 + 搜索 + Recent 12）；anwuRAW 需要横向滚过长条找 LUT。
6. Look 库管理：anwuRAW 无用户 look 重命名；导入无 RawLab 式色彩契约校验/兼容性编译/外观未验证徽标——`isSceneReferred` 检测是唯一防线。
7. 导入格式互补：anwuRAW 支持 3dl + HALD 图片（RawLab 无），RawLab 支持 VLT + DCP 编译 + RLOOK（anwuRAW 无）。

**P2（细节与优势项）**
8. 插值精度：anwuRAW 四面体 > RawLab 三线性（且大师 LUT 头注释本身按 trilinear 下采样，两者混合精度的实际差可忽略，但导出链路一致性测试上 anwuRAW 有 Rust oracle 对齐）。
9. anwuRAW 实时像素缩略图（当前图渲染）直观性优于 RawLab 静态 artwork；代价是后端 GPU 批量渲染开销与缓存管理（已做 LRU 6 组）。
10. anwuRAW 独有：halation、颗粒染料层模型、CLIP 场景推荐、参考图追色；RawLab 独有：HDR look 通道、配方跨图传输、Look 注册表工程化、EKTAR Phuket 自研胶片模拟实验线（experiments/ektar100-phuket-v1/v2 方法论）。
11. anwuRAW 大师 LUT 解析对"一行多三元组"排版做了兼容（33 像素/行，lut_processing.rs L348-352 + 回归测试）——这是从 RawLab 资产适配中踩出来的独有修复。

---

## 7. 关键证据索引

**anwuRAW v2.1.25**（`/tmp/anwuRAW-v2.1.25`）
- 配方移植声明/类型/强度常量：`src/utils/masterRecipes.ts` L5-9, L52-81, L120-187, L189-228
- 配方目录：`src/utils/masterRecipes.json`（14 × v4）
- 配方应用/快照/hover/强度：`src/components/modals/MasterRecipesModal.tsx` L41-77, L120-131, L164-261, L328-420
- LUT 解析/枚举/导入/物化/预览：`src-tauri/src/lut_processing.rs` L50-78, L96-137, L192-297, L299-478, L621-758, L797-868, L900-922
- 渲染：`src-tauri/src/shaders/shader.wgsl` L312-318, L1674, L2148-2200, L2174-2195；强度读取 `src-tauri/src/image_processing.rs` L2880-2887
- 移动端：`src/components/mobile/CrystalCategoryPanel.tsx` L2095-2212, L2325-2427；`CrystalPresetsPanel.tsx` L48-134, L268-423
- 桌面入口/控件：`src/components/panel/right/PresetsPanel.tsx` L1326-1327, L1491；`src/components/ui/LUTControl.tsx` L36-39, L107-246
- 资产：`src-tauri/resources/film_luts/`（60 cube + SPEKTRAFILM_LICENSE.txt）、`master_luts/`（14）、`master_recipes/`、`public/master-recipes/*.png`、`resources/licenses/RawLab-GPL-3.0.txt`

**RawLab v0.13.0**（`/tmp/RawLab-v0.13.0`）
- 配方规则（权威）：`docs/architecture/master-recipes.md` L4-33, L35-59, L61-73, L79-107
- 配方目录/应用：`Shared/master-recipes.json`；`RawLabAndroid/.../looks/MasterRecipe.kt` L15-74, L81-106
- 胶片定义：`RawLabAndroid/.../settings/EditSettings.kt` L33-39, L118-125, L274-295
- Look 库：`RawLabAndroid/.../looks/LookLibrary.kt` L15-163, L165-259, L360-377；`BundledLooks.kt`、`LookBrowser.kt`、`FilmGrouping.kt`
- 编辑器 UI：`RawLabAndroid/.../editor/ui/AdjustmentDock.kt` L154-181, L272-342, L465-467, L493-497, L589-613；`EditorTools.kt` L54-60
- 渲染：`lutools/src/gpu/gles_photo_shader.h` L68-82, L170-200
- 资产/许可：`Shared/BundledLooks/catalog.json`、`REDISTRIBUTION_BLOCKED.md`、`NOTICE.md`；`RawLabAndroid/app/build.gradle.kts` L89-118；`scripts/assets/prepare.py`
- 版本史：`CHANGELOG.md`（v0.13.0 / v0.12.0 / v0.12.1）
