import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { useTranslation } from 'react-i18next';
import type { ParseKeys } from 'i18next';
import {
  Aperture,
  Check,
  Circle,
  ClipboardPaste,
  Contrast,
  Copy,
  CopyPlus,
  Crop,
  Eye,
  FlipHorizontal,
  FlipVertical,
  Hexagon,
  ImageOff,
  Loader2,
  LayoutTemplate,
  Maximize2,
  Octagon,
  Pipette,
  Plus,
  RotateCcw,
  RotateCw,
  ScanLine,
  Smile,
  Sparkles,
  Trash2,
  Upload,
  User,
  Wand2,
  Waves,
  X,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { v4 as uuidv4 } from 'uuid';
import { useEditorStore } from '../../store/useEditorStore';
import { useUIStore } from '../../store/useUIStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import {
  Adjustments,
  ColorCalibration,
  Coord,
  DEFAULT_PARAMETRIC_CURVE_SETTINGS,
  ParametricCurve,
  INITIAL_ADJUSTMENTS,
  INITIAL_MASK_CONTAINER,
  RelightLight,
  createRelightLight,
  getActiveTools,
  getDefaultCurves,
  getRelightLightColor,
  setToolActive,
} from '../../utils/adjustments';
import {
  CAMERA_PROFILES,
  DEFAULT_CAMERA_PROFILE_ID,
  getCameraProfileTools,
  getCameraProfileValues,
} from '../../utils/cameraProfiles';
import { resolveWhiteBalance } from '../../utils/whiteBalance';
import { calculateCenteredCrop, calculateAutoCropForRotation } from '../../utils/cropUtils';
import { buildParametricPoints, isDefaultParametricCurve } from '../../utils/parametricCurve';
import { createSubMask } from '../../utils/maskUtils';
import { getTransformAdjustments } from '../../hooks/useAiMasking';
import { useEditorActions } from '../../hooks/useEditorActions';
import { Invokes } from '../ui/AppProperties';
import { DepthRangePicker } from '../ui/DepthRangePicker';
import { selectAiModelDownloadStatus, useProcessStore } from '../../store/useProcessStore';
import {
  CxSliderRow,
  CxSubSection,
  CxSwitch,
  awaitImageReady,
  haptic,
  matchAspectChip,
  useCrystalAdjust,
  useCrystalAiMasks,
  useHslProbeStore,
  useImmersiveCropStore,
} from './crystalShared';
import { matchHslChannel } from '../../hooks/useTargetedAdjustment';
import { Mask } from '../panel/right/Masks';
import ConfirmModal from '../modals/ConfirmModal';
import { pushExitLayer, removeExitLayer } from '../../utils/androidBackRegistry';
import type { CrystalCategory } from './CrystalMobileApp';
import CrystalPresetsPanel from './CrystalPresetsPanel';
import CrystalAiToolsPanel from './CrystalAiToolsPanel';

/* 多样片聚合模式（与后端 color_transfer::AggregateMode 对应）：
 * bures = W2 重心（默认，几何意义正确）；robust-bures = 离群截尾后的重心；
 * mean-cov = 协方差直接平均（无迭代，最稳）。 */
type MatchAggregate = 'bures' | 'robust-bures' | 'mean-cov';

/* 本轮新增文案键受控宽化：en/zh-CN 词条由本地化流程并行补齐（键清单见变更报告），
 * ParseKeys 严格校验基于 en.json 现有键，词条入库后此助手引用即自然收敛为字面量类型。 */
const i18nKey = (key: string): ParseKeys => key as ParseKeys;

/* D-TN-03：robust-bures 的 MAD 软截尾需 ≥3 张样片才有统计意义，不足时 chip 置禁用 */
const ROBUST_BURES_MIN_SAMPLES = 3;
const ROBUST_GATE_KEY = i18nKey('crystal.tone.aggregation.robustGate');

const MATCH_AGGREGATES: ReadonlyArray<{
  id: MatchAggregate;
  labelKey: ParseKeys;
  /** 适用场景副标题（D-TN-03：原 chips 无场景说明） */
  hintKey: ParseKeys;
  minSamples: number;
}> = [
  {
    id: 'bures',
    labelKey: 'adjustments.color.aggregate.bures',
    hintKey: i18nKey('crystal.tone.aggregation.buresHint'),
    minSamples: 0,
  },
  {
    id: 'robust-bures',
    labelKey: 'adjustments.color.aggregate.robustBures',
    hintKey: i18nKey('crystal.tone.aggregation.robustBuresHint'),
    minSamples: ROBUST_BURES_MIN_SAMPLES,
  },
  {
    id: 'mean-cov',
    labelKey: 'adjustments.color.aggregate.meanCov',
    hintKey: i18nKey('crystal.tone.aggregation.meanCovHint'),
    minSamples: 0,
  },
];

/* D-TN-01：追色双载体结果卡文案键（参数模式 / 高保真 LUT） */
const TONE_MATCH_KEYS = {
  paramsMode: i18nKey('crystal.tone.match.paramsMode'),
  hybridMode: i18nKey('crystal.tone.match.hybridMode'),
  hybridBadge: i18nKey('crystal.tone.match.hybridBadge'),
  hybridConflict: i18nKey('crystal.tone.match.hybridConflict'),
  fitResidual: i18nKey('crystal.tone.match.fitResidual'),
  residualHint: i18nKey('crystal.tone.match.residualHint'),
  aspectHint: i18nKey('crystal.tone.match.aspectHint'),
} as const;

/* D-PT-03：一键人像分层反馈文案键（faceCount/containersApplied 可能缺失→按旧逻辑处理） */
const PORTRAIT_TOAST_KEYS = {
  globalOnly: i18nKey('crystal.portrait.toast.globalOnly'),
  failed: i18nKey('crystal.portrait.toast.failed'),
  multiFace: i18nKey('crystal.portrait.toast.multiFace'),
} as const;

/* D-PT-02：美型不适用 guidance（后端 Err 稳定前缀 face_not_applicable:<原因>） */
const LIQUIFY_GUIDANCE_PREFIX = 'face_not_applicable';
const LIQUIFY_GUIDANCE_KEY = i18nKey('crystal.portrait.faceNotApplicable');

/* D-FX-01：深度图生成 busy 共享文案（失败 crystal.fx.depthFailed 已在词条内，直接引用） */
const FX_DEPTH_BUSY_KEY = i18nKey('crystal.fx.depthBusy');
/** 人像背景虚化无内联 busy 槽位，以固定 id toast 展示共享 busy 文案，完成后 dismiss */
const DEPTH_BUSY_TOAST_ID = 'crystal.fx.depthBusy';

/* 沉浸裁剪入口文案键（词条由本地化流程并行补齐：zh-CN「沉浸裁剪」/ en "Immersive crop"） */
const COMPOSE_IMMERSIVE_KEY = i18nKey('crystal.compose.immersiveCrop');

/* D-TN-01：上次追色成功运行的上下文与指标（结果卡 / 双载体切换复用） */
interface MatchOutcome {
  samplePaths: string[];
  targetPath: string;
  aggregate: MatchAggregate;
  fitResidual: number | null;
  aspectMismatch: boolean;
  carrier: 'params' | 'hybrid';
  /** hybrid 载体写入的 LUT 路径（用于区分用户自选 LUT 的冲突门禁） */
  hybridLutPath: string | null;
}

/* D-PT-03：GenerateAiFaceMask 响应经 useAiMasking 合并进 subMask.parameters，
 * faceCount/containersApplied 为本轮后端新增（旧后端缺失 → null，按旧逻辑处理）。 */
const readFaceMeta = (container: { subMasks: Array<{ parameters?: Record<string, unknown> }> } | null) => {
  // PT-1 口径统一：meta 写在匹配 retouchKind 的子蒙版上，多子蒙版容器不能只读 [0]。
  const p =
    container?.subMasks.find((sm) => sm.parameters?.faceCount !== undefined)?.parameters ??
    container?.subMasks[0]?.parameters;
  return {
    faceCount: typeof p?.faceCount === 'number' && Number.isFinite(p.faceCount) ? p.faceCount : null,
    containersApplied: typeof p?.containersApplied === 'boolean' ? p.containersApplied : null,
  };
};

/* 美型值读写必须落在同一子蒙版上：宿主为多子蒙版容器（跨设备 sidecar）时，
 * 优先认领已承载 liquify 的子蒙版，否则回落 subMasks[0]，避免读写错位
 * （写 [0]、读别的子蒙版 → 滑杆显示与生效值不一致）。 */
type LiquifyCarrier = { id?: string; parameters?: Record<string, unknown> };

const liquifyParamsOf = (container: { subMasks: LiquifyCarrier[] } | null) => {
  const sm = container?.subMasks.find((s) => s.parameters?.liquify) ?? container?.subMasks[0];
  return {
    subMaskId: sm?.id,
    values: (sm?.parameters?.liquify ?? {}) as { slimFace?: number; jawline?: number },
  };
};

/* ---------------------------------------------------------------------------
 * 参数面板骨架：标题 + 滑杆组。所有值读写真实 store.adjustments。
 * 布局统一（以预设/滤镜/AI 工具面板为标准）：标题行与标准面板同规格——
 * 13px 分类图标 + 文案（预设/滤镜 = Wand2、AI = Sparkles，此处按分类导航
 * 同源图标），面板容器由路由层统一挂 .cx-panel（定高滚动卡片）。
 * ------------------------------------------------------------------------- */
function PanelShell({
  titleKey,
  icon: Icon,
  children,
}: {
  titleKey: ParseKeys;
  icon: typeof User;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="cx-panel-title">
        <Icon size={13} className="inline mr-1.5 -mt-0.5" />
        {t(titleKey)}
      </div>
      {children}
    </>
  );
}

/* ---------------------------- 调色：光效 / 颜色 / 曲线 ---------------------------- */
type ToneTab = 'light' | 'color' | 'curve';

const TONE_TABS: Array<{ id: ToneTab; labelKey: ParseKeys }> = [
  { id: 'light', labelKey: 'crystal.tone.tabLight' },
  { id: 'color', labelKey: 'crystal.tone.tabColor' },
  { id: 'curve', labelKey: 'crystal.tone.tabCurve' },
];

const HSL_BANDS: Array<{ id: keyof Adjustments['hsl']; labelKey: ParseKeys; swatch: string }> = [
  { id: 'reds', labelKey: 'crystal.tone.bandReds', swatch: '#ff6b6b' },
  { id: 'oranges', labelKey: 'crystal.tone.bandOranges', swatch: '#ffa94d' },
  { id: 'yellows', labelKey: 'crystal.tone.bandYellows', swatch: '#ffe066' },
  { id: 'greens', labelKey: 'crystal.tone.bandGreens', swatch: '#69db7c' },
  { id: 'aquas', labelKey: 'crystal.tone.bandAquas', swatch: '#38d9a9' },
  { id: 'blues', labelKey: 'crystal.tone.bandBlues', swatch: '#4dabf7' },
  { id: 'purples', labelKey: 'crystal.tone.bandPurples', swatch: '#b197fc' },
  { id: 'magentas', labelKey: 'crystal.tone.bandMagentas', swatch: '#f783ac' },
];

/* 分级调色 / 曲线通道 / 校准原色（复用桌面文案键，与 Color.tsx / Curves.tsx 同源） */
type GradingRegion = 'shadows' | 'midtones' | 'highlights' | 'global';
type CurveChannel = 'luma' | 'red' | 'green' | 'blue';

const GRADING_REGIONS: Array<{ id: GradingRegion; labelKey: ParseKeys; swatch: string }> = [
  { id: 'shadows', labelKey: 'adjustments.color.grading.shadows', swatch: '#4dabf7' },
  /* 自检优化：中间调色点遵循三向调色通用配色（达芬奇/LR：阴影蓝·中间调绿·高光橙），原紫色易误导为紫色调 */
  { id: 'midtones', labelKey: 'adjustments.color.grading.midtones', swatch: '#69db7c' },
  { id: 'highlights', labelKey: 'adjustments.color.grading.highlights', swatch: '#ffa94d' },
  { id: 'global', labelKey: 'adjustments.color.grading.global', swatch: '#868e96' },
];

const CURVE_CHANNELS: Array<{ id: CurveChannel; swatch: string }> = [
  { id: 'luma', swatch: '#adb5bd' },
  { id: 'red', swatch: '#ff6b6b' },
  { id: 'green', swatch: '#69db7c' },
  { id: 'blue', swatch: '#4dabf7' },
];

const CALIBRATION_PRIMARIES: Array<{ id: 'red' | 'green' | 'blue'; swatch: string }> = [
  { id: 'red', swatch: '#f87171' },
  { id: 'green', swatch: '#4ade80' },
  { id: 'blue', swatch: '#60a5fa' },
];

/* 调色 100% 修复：色调映射器 ×4（文案与桌面 Basic.tsx 同源键；toneMapper 属
 * 后端无条件消费键，无需工具激活门控）。 */
const TONE_MAPPERS: ReadonlyArray<{
  id: Adjustments['toneMapper'];
  labelKey: ParseKeys;
  descKey: ParseKeys;
}> = [
  { id: 'basic', labelKey: 'adjustments.basic.mappers.basic', descKey: 'adjustments.basic.mappers.basicDesc' },
  { id: 'agx', labelKey: 'adjustments.basic.mappers.agx', descKey: 'adjustments.basic.mappers.agxDesc' },
  {
    id: 'pbrNeutral',
    labelKey: 'adjustments.basic.mappers.pbrNeutral',
    descKey: 'adjustments.basic.mappers.pbrNeutralDesc',
  },
  { id: 'aces', labelKey: 'adjustments.basic.mappers.aces', descKey: 'adjustments.basic.mappers.acesDesc' },
];

/* 调色 100% 修复：相机配置文件 chips（与桌面 Color.tsx handleCameraProfileChange
 * 同语义——整组写受管键：中性基线 + 配置补丁，切换不残留上一档）。 */
const CAMERA_PROFILE_CHIPS: ReadonlyArray<{ id: string; name: string | null }> = [
  { id: DEFAULT_CAMERA_PROFILE_ID, name: null },
  ...CAMERA_PROFILES.map((p) => ({ id: p.id, name: p.name })),
];

/* 点/参数曲线通道剪贴板（模块级，与桌面 Curves.tsx 同形态；跨通道、应用会话内有效）。
 * convertParametricToPoints 与 buildParametricPoints 同一实现，直接复用。 */
let pointCurveClipboard: Coord[] | null = null;
let parametricCurveClipboard: ParametricCurve['luma'] | null = null;
/* 桌面同源常量：GPU 着色器固定 16 点数组；x 向最小间隔；触屏命中半径与长按删除时长 */
const MAX_CURVE_POINTS = 16;
const MIN_POINT_GAP_X = 1;
const CURVE_POINT_HIT_PX = 16;
const CURVE_LONGPRESS_MS = 500;

function TonePanel() {
  const { t } = useTranslation();
  const adjustments = useEditorStore((s) => s.adjustments);
  const { applyPatch, setAdjustments } = useCrystalAdjust();
  const [tab, setTab] = useState<ToneTab>('light');
  const [band, setBand] = useState<keyof Adjustments['hsl']>('reds');
  const [gradingRegion, setGradingRegion] = useState<GradingRegion>('shadows');
  const [primary, setPrimary] = useState<'red' | 'green' | 'blue'>('red');
  const [curveChannel, setCurveChannel] = useState<CurveChannel>('luma');

  const bandHsl = adjustments.hsl?.[band] ?? { hue: 0, saturation: 0, luminance: 0 };

  /* P1-3: HSL 取样探针 —— tone 面板 arm，CrystalPreview 下一次单击取样回填；
   * 结果出现后自动选中对应色相带（matchHslChannel 与桌面目标调整同源）。
   * 调色 100% 修复：mode 扩展 'wb' = 白平衡吸管（同链路换 sample_white_balance）。 */
  const probeArmed = useHslProbeStore((s) => s.armed);
  const probeSampling = useHslProbeStore((s) => s.sampling);
  const probeResult = useHslProbeStore((s) => s.result);
  const probeMode = useHslProbeStore((s) => s.mode);
  const hslArmed = probeArmed && probeMode === 'hsl';
  const wbArmed = probeArmed && probeMode === 'wb';
  useEffect(() => () => useHslProbeStore.getState().disarm(), []);
  useEffect(() => {
    if (probeResult) setBand(matchHslChannel(probeResult.hue));
  }, [probeResult]);

  /* 调色 100% 修复：白平衡 Kelvin 读数——as-shot 基线 + 当前相对滑杆解析出绝对
   * 色温（resolveWhiteBalance 与桌面同源）；无基线（部分 JPEG）时隐藏。 */
  const asShotWb = useEditorStore((s) => s.selectedImage?.asShotWhiteBalance);
  const kelvinNow = asShotWb
    ? Math.round(
        resolveWhiteBalance(asShotWb, {
          temperature: Number(adjustments.temperature ?? 0),
          tint: Number(adjustments.tint ?? 0),
          whiteBalance: adjustments.whiteBalance ?? null,
        }).temperature,
      )
    : null;
  const currentProfile = adjustments.cameraProfile ?? DEFAULT_CAMERA_PROFILE_ID;

  const grading = adjustments.colorGrading ?? INITIAL_ADJUSTMENTS.colorGrading;
  const gradingRegionHsl = grading[gradingRegion] ?? { hue: 0, saturation: 0, luminance: 0 };
  const calibration = adjustments.colorCalibration ?? INITIAL_ADJUSTMENTS.colorCalibration;
  // ParametricCurve 索引签名要求四通道齐备，缺省时以默认值补全
  const parametricBase: ParametricCurve =
    adjustments.parametricCurve ??
    ({
      blue: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
      green: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
      luma: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
      red: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
    } as ParametricCurve);
  const curveSettings = adjustments.parametricCurve?.[curveChannel] ?? DEFAULT_PARAMETRIC_CURVE_SETTINGS;
  const activeCurveMode = adjustments.curveMode ?? 'parametric';
  const defaultCurves = getDefaultCurves();
  /* 曲线通道辅助：点位序列（mode 感知：点曲线读 curves，参数化实时换算）+ 是否被
   * 修改过（激活通道外的曲线在图上淡显，与桌面 Curves 的 inactive 通道叠加一致） */
  const channelRawPoints = (ch: CurveChannel): Coord[] => {
    if (activeCurveMode === 'point') return adjustments.curves?.[ch] ?? defaultCurves[ch];
    return buildParametricPoints(adjustments.parametricCurve?.[ch] ?? DEFAULT_PARAMETRIC_CURVE_SETTINGS);
  };
  const channelPoints = (ch: CurveChannel) =>
    channelRawPoints(ch).map((p) => `${(p.x / 255) * 100},${100 - (p.y / 255) * 100}`);
  const channelModified = (ch: CurveChannel) =>
    activeCurveMode === 'point'
      ? channelRawPoints(ch).length > 2
      : !isDefaultParametricCurve(adjustments.parametricCurve?.[ch]);

  /* 审计修复（调色）：嵌套对象 patch 一律从 store 实时读取（而非渲染闭包），
   * 消除快速拖动时两个滑杆事件落在同一次重渲染前导致彼此覆盖的竞态。 */
  const setHsl = (key: 'hue' | 'saturation' | 'luminance', value: number) => {
    const hsl = useEditorStore.getState().adjustments.hsl ?? {};
    const cur = hsl[band] ?? { hue: 0, saturation: 0, luminance: 0 };
    applyPatch({ hsl: { ...hsl, [band]: { ...cur, [key]: value } } });
  };

  /* 分级调色：区域 hue/sat/lum + blending/balance（与桌面 ColorGradingPanel 同数据结构） */
  const setGradingHsl = (key: 'hue' | 'saturation' | 'luminance', value: number) => {
    const g = useEditorStore.getState().adjustments.colorGrading ?? INITIAL_ADJUSTMENTS.colorGrading;
    const region = g[gradingRegion] ?? { hue: 0, saturation: 0, luminance: 0 };
    applyPatch({ colorGrading: { ...g, [gradingRegion]: { ...region, [key]: value } } });
  };

  const setGradingMix = (key: 'blending' | 'balance', value: number) => {
    const g = useEditorStore.getState().adjustments.colorGrading ?? INITIAL_ADJUSTMENTS.colorGrading;
    applyPatch({ colorGrading: { ...g, [key]: value } });
  };

  /* 相机校准：红/绿/蓝原色 hue/sat + 阴影色调（与桌面 ColorCalibrationPanel 同源） */
  const setCalibration = (key: keyof ColorCalibration, value: number) => {
    const cal = useEditorStore.getState().adjustments.colorCalibration ?? INITIAL_ADJUSTMENTS.colorCalibration;
    applyPatch({ colorCalibration: { ...cal, [key]: value } });
  };

  /* 分级/校准整节重置（移动端闭环补充；桌面经由全局重置入口） */
  const resetGrading = () => {
    haptic(6);
    applyPatch({ colorGrading: { ...INITIAL_ADJUSTMENTS.colorGrading } });
  };
  const resetCalibration = () => {
    haptic(6);
    applyPatch({ colorCalibration: { ...INITIAL_ADJUSTMENTS.colorCalibration } });
  };

  /* 调色 100% 修复：相机配置文件——与桌面 handleCameraProfileChange 同语义：
   * 整组写受管键（中性基线 + 配置补丁，切换不残留上一档；故走 setAdjustments
   * 绕过 applyPatch 的「等于初值即过滤」，确保显式还原中性值），并按补丁键激活
   * owning tools；默认档清除选择。 */
  const applyCameraProfile = (profileId: string) => {
    haptic(6);
    const isDefault = profileId === DEFAULT_CAMERA_PROFILE_ID;
    const cur = useEditorStore.getState().adjustments;
    const values = getCameraProfileValues(isDefault ? null : profileId);
    const tools = getCameraProfileTools(isDefault ? null : profileId);
    const activeTools = tools.reduce((acc, id) => setToolActive(acc, id, true), getActiveTools(cur));
    setAdjustments({ ...cur, ...values, cameraProfile: isDefault ? null : profileId, activeTools });
  };

  /* ---------------- 调色 100% 修复：点曲线拖点编辑（桌面 Curves.tsx 同数学） ---------------- */
  const curveSvgRef = useRef<SVGSVGElement | null>(null);
  const curveDragRef = useRef<number | null>(null);
  const curveAccRef = useRef<Coord>({ x: 0, y: 0 });
  const curveLastPtrRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const curveLocalRef = useRef<Coord[] | null>(null);
  const curveLpTimerRef = useRef<number | null>(null);
  const curveLpStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [curveDragIndex, setCurveDragIndex] = useState<number | null>(null);

  /** 点曲线写入：每次事件从 store 实时读（嵌套 patch 竞态同源修复） */
  const writeCurvePoints = (pts: Coord[]) => {
    const fresh = useEditorStore.getState().adjustments;
    applyPatch({ curveMode: 'point', curves: { ...(fresh.curves ?? {}), [curveChannel]: pts } });
  };

  const endCurveDrag = () => {
    curveDragRef.current = null;
    curveLocalRef.current = null;
    if (curveLpTimerRef.current !== null) {
      window.clearTimeout(curveLpTimerRef.current);
      curveLpTimerRef.current = null;
    }
    setCurveDragIndex(null);
  };

  /** 删除非端点控制点（触屏等价于桌面右键菜单删除） */
  const removeCurvePoint = (index: number) => {
    const pts = channelRawPoints(curveChannel);
    if (index <= 0 || index >= pts.length - 1) return;
    haptic(8);
    writeCurvePoints(pts.filter((_, i) => i !== index));
  };

  /** 拖拽中的窗口级 pointermove/up（桌面同构）：点位累积钳制 + 邻点 x 间隔约束 + 0/255 吸附 */
  useEffect(() => {
    if (curveDragIndex === null) return;
    const handleMove = (e: PointerEvent) => {
      const index = curveDragRef.current;
      const pts = curveLocalRef.current;
      const svg = curveSvgRef.current;
      if (index === null || !pts || !svg) return;
      if (
        curveLpTimerRef.current !== null &&
        Math.hypot(e.clientX - curveLpStartRef.current.x, e.clientY - curveLpStartRef.current.y) > 8
      ) {
        window.clearTimeout(curveLpTimerRef.current);
        curveLpTimerRef.current = null;
      }
      const rect = svg.getBoundingClientRect();
      const dx = ((e.clientX - curveLastPtrRef.current.x) / rect.width) * 255;
      const dy = (-(e.clientY - curveLastPtrRef.current.y) / rect.height) * 255;
      curveLastPtrRef.current = { x: e.clientX, y: e.clientY };
      curveAccRef.current = {
        x: Math.max(0, Math.min(255, curveAccRef.current.x + dx)),
        y: Math.max(0, Math.min(255, curveAccRef.current.y + dy)),
      };
      const minX = index === 0 ? 0 : pts[index - 1].x + 0.01;
      const maxX = index === pts.length - 1 ? 255 : pts[index + 1].x - 0.01;
      let x = Math.max(minX, Math.min(maxX, curveAccRef.current.x));
      if (x < 5) x = 0;
      if (x > 255 - 5) x = 255;
      x = Math.max(minX, Math.min(maxX, x));
      const next = [...pts];
      next[index] = { x, y: curveAccRef.current.y };
      curveLocalRef.current = next;
      const fresh = useEditorStore.getState().adjustments;
      applyPatch({ curves: { ...(fresh.curves ?? {}), [curveChannel]: next } });
    };
    const handleUp = () => endCurveDrag();
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [curveDragIndex, curveChannel, applyPatch]);
  useEffect(
    () => () => {
      if (curveLpTimerRef.current !== null) window.clearTimeout(curveLpTimerRef.current);
    },
    [],
  );

  const onCurveSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (activeCurveMode !== 'point') return;
    const svg = curveSvgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const pts = channelRawPoints(curveChannel);
    let nearest = -1;
    let nearestDist = Infinity;
    pts.forEach((p, i) => {
      const px = rect.left + (p.x / 255) * rect.width;
      const py = rect.top + ((255 - p.y) / 255) * rect.height;
      const d = Math.hypot(e.clientX - px, e.clientY - py);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = i;
      }
    });
    let startIndex: number;
    let startPts = pts;
    if (nearest !== -1 && nearestDist <= CURVE_POINT_HIT_PX) {
      startIndex = nearest;
    } else {
      /* 空白处单击 = 新增控制点（排序插入；16 点上限 / 最小 x 间隔与桌面一致） */
      const x = Math.max(0, Math.min(255, ((e.clientX - rect.left) / rect.width) * 255));
      const y = Math.max(0, Math.min(255, 255 - ((e.clientY - rect.top) / rect.height) * 255));
      if (pts.length >= MAX_CURVE_POINTS) return;
      if (pts.some((p) => Math.abs(p.x - x) < MIN_POINT_GAP_X)) return;
      startPts = [...pts, { x, y }].sort((a, b) => a.x - b.x);
      startIndex = startPts.findIndex((p) => p.x === x && p.y === y);
      haptic(6);
      writeCurvePoints(startPts);
    }
    curveLastPtrRef.current = { x: e.clientX, y: e.clientY };
    curveAccRef.current = { ...startPts[startIndex] };
    curveLocalRef.current = startPts;
    curveDragRef.current = startIndex;
    setCurveDragIndex(startIndex);
    /* 长按删除计时（移动即取消）：仅非端点 */
    if (startIndex > 0 && startIndex < startPts.length - 1) {
      curveLpStartRef.current = { x: e.clientX, y: e.clientY };
      if (curveLpTimerRef.current !== null) window.clearTimeout(curveLpTimerRef.current);
      curveLpTimerRef.current = window.setTimeout(() => {
        removeCurvePoint(curveDragRef.current ?? -1);
        endCurveDrag();
      }, CURVE_LONGPRESS_MS);
    }
  };

  /* 曲线模式切换（与桌面 Curves.handleToggleMode 同语义：切参数化时把当前点曲线
   * 存入 pointCurves；切回点模式恢复上次点曲线，双模式互不覆盖） */
  const setCurveMode = (mode: 'point' | 'parametric') => {
    if (mode === activeCurveMode) return;
    haptic(6);
    endCurveDrag();
    const fresh = useEditorStore.getState().adjustments;
    if (mode === 'parametric') {
      const pC = fresh.parametricCurve ?? parametricBase;
      applyPatch({
        curveMode: 'parametric',
        pointCurves: fresh.curves,
        curves: {
          luma: buildParametricPoints(pC.luma),
          red: buildParametricPoints(pC.red),
          green: buildParametricPoints(pC.green),
          blue: buildParametricPoints(pC.blue),
        },
      });
    } else {
      applyPatch({ curveMode: 'point', curves: fresh.pointCurves ?? getDefaultCurves() });
    }
  };

  /* 通道曲线复制/粘贴（模块级剪贴板，与桌面同形态；点模式附「从参数曲线粘贴」） */
  const copyCurveChannel = () => {
    haptic(5);
    if (activeCurveMode === 'point') {
      pointCurveClipboard = channelRawPoints(curveChannel).map((p) => ({ ...p }));
    } else {
      parametricCurveClipboard = {
        ...(adjustments.parametricCurve?.[curveChannel] ?? DEFAULT_PARAMETRIC_CURVE_SETTINGS),
      };
    }
  };
  const pasteCurveChannel = () => {
    if (activeCurveMode === 'point') {
      if (!pointCurveClipboard) return;
      haptic(5);
      writeCurvePoints(pointCurveClipboard.slice(0, MAX_CURVE_POINTS).map((p) => ({ ...p })));
    } else {
      if (!parametricCurveClipboard) return;
      haptic(5);
      const fresh = useEditorStore.getState().adjustments;
      applyPatch({
        parametricCurve: {
          ...(fresh.parametricCurve ?? parametricBase),
          [curveChannel]: { ...parametricCurveClipboard },
        },
        curveMode: 'parametric',
        curves: { ...(fresh.curves ?? {}), [curveChannel]: buildParametricPoints(parametricCurveClipboard) },
      });
    }
  };
  const pasteCurveFromParametric = () => {
    if (activeCurveMode !== 'point' || !parametricCurveClipboard) return;
    haptic(5);
    writeCurvePoints(buildParametricPoints(parametricCurveClipboard));
  };

  /* 色彩匹配（AI 追色）：拾取样片（可多选）→ ComputeColorMatch → 合并
   * colorGrading/curves 补丁。与桌面 handleColorMatch 同链路；多样片时按
   * 聚合模式（默认 bures W2 重心）合并 Oklab 统计后传输（大师配方精修）。
   * Android 样片为 content:// URI，由后端 ContentResolver 读取。 */
  const [matchBusy, setMatchBusy] = useState(false);
  /** 上次追色实际使用的样片集合（UI 展示张数/聚合模式用） */
  const [matchSamples, setMatchSamples] = useState<string[]>([]);
  const [matchAggregate, setMatchAggregate] = useState<MatchAggregate>('bures');
  /** D-TN-01：上次成功追色的上下文与指标（结果卡双载体切换复用），换图即失效 */
  const [matchOutcome, setMatchOutcome] = useState<MatchOutcome | null>(null);
  const [hybridBusy, setHybridBusy] = useState(false);
  const selectedPath = useEditorStore((s) => s.selectedImage?.path);

  /* D-TN-03 门禁兜底：robust-bures 需 ≥3 张样片，样片被清除/替换后不足时自动回落默认聚合，
   * 避免「已选中的禁用 chip」把无效聚合静默带入下一次追色。 */
  useEffect(() => {
    if (matchAggregate === 'robust-bures' && matchSamples.length < ROBUST_BURES_MIN_SAMPLES) {
      setMatchAggregate('bures');
    }
  }, [matchAggregate, matchSamples.length]);
  const handleColorMatch = useCallback(async () => {
    const img = useEditorStore.getState().selectedImage;
    if (!img || matchBusy) return;
    setMatchBusy(true);
    try {
      const { osPlatform } = useSettingsStore.getState();
      const selected = await open({
        multiple: true,
        filters:
          osPlatform === 'android'
            ? []
            : [
                {
                  name: 'Images',
                  extensions: [
                    'jpg',
                    'jpeg',
                    'png',
                    'tif',
                    'tiff',
                    'webp',
                    'avif',
                    'jxl',
                    'heic',
                    'dng',
                    'cr2',
                    'cr3',
                    'nef',
                    'arw',
                    'raf',
                    'orf',
                    'rw2',
                  ],
                },
              ],
      });
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (paths.length === 0) return;
      setMatchSamples(paths);
      /* D-TN-01/D-PT-03 契约：响应新增 fitResidual / sampleAspectMismatch（旧后端缺省，
       * 可选字段按缺失处理）；outputMode 缺省即 params，此处不传。 */
      const result = await invoke<{
        adjustments?: { colorGrading?: Record<string, unknown>; curves?: Record<string, unknown> };
        metrics?: { deltaEReduction?: number };
        fitResidual?: number;
        sampleAspectMismatch?: boolean;
      }>(Invokes.ComputeColorMatch, {
        samplePaths: paths,
        targetPath: img.path,
        aggregate: matchAggregate,
      });
      const patch = result.adjustments || {};
      const cur = useEditorStore.getState().adjustments;
      const next: Partial<Adjustments> = {};
      if (patch.colorGrading) {
        next.colorGrading = {
          ...INITIAL_ADJUSTMENTS.colorGrading,
          ...(cur.colorGrading ?? {}),
          ...patch.colorGrading,
        } as Adjustments['colorGrading'];
      }
      if (patch.curves) {
        next.curves = {
          ...INITIAL_ADJUSTMENTS.curves,
          ...(cur.curves ?? {}),
          ...patch.curves,
        } as Adjustments['curves'];
      }
      /* 自检修复（调色-AI 追色）：与桌面 Color.tsx handleColorMatch 同源——追色只写
       * colorGrading/curves 两节，必须同时激活对应工具；否则 activeTools 中这两节
       * 为 false 时渲染端 is_tool_active 门控会忽略追色结果（按钮看似无效）。 */
      if (Object.keys(next).length > 0) {
        const activeTools = Object.keys(next).reduce(
          (tools, id) => setToolActive(tools, id, true),
          getActiveTools(cur),
        );
        applyPatch({ ...next, activeTools });
      }
      toast.success(
        paths.length > 1
          ? t('adjustments.color.colorMatchDoneMulti', {
              reduction: Math.round(result.metrics?.deltaEReduction ?? 0),
              count: paths.length,
            })
          : t('adjustments.color.colorMatchDone', {
              reduction: Math.round(result.metrics?.deltaEReduction ?? 0),
            }),
      );
      // D-TN-01：记录本次运行上下文与指标，供结果卡双载体切换（重算 hybrid）复用
      setMatchOutcome({
        samplePaths: paths,
        targetPath: img.path,
        aggregate: matchAggregate,
        fitResidual: typeof result.fitResidual === 'number' ? result.fitResidual : null,
        aspectMismatch: result.sampleAspectMismatch === true,
        carrier: 'params',
        hybridLutPath: null,
      });
    } catch (e) {
      console.error('Color match failed:', e);
      // 失败则上一张结果卡已失效（输入/后端状态不可信），避免残留旧指标误导
      setMatchOutcome(null);
      toast.error(t('adjustments.color.colorMatchFailed'));
    } finally {
      setMatchBusy(false);
    }
  }, [applyPatch, matchBusy, matchAggregate, t]);

  /* D-TN-01 双载体：切到「高保真 LUT」——同一样片集以 outputMode:'hybrid' 重算，
   * 后端产出混合 LUT 文件（hybridLutPath），用户当前无自选 LUT 时写入 lutPath
   * 并沿用现有 LUT 强度（applyPatch → setAdjustments + pushHistory，与 LUT 面板同链路）；
   * 参数分量（colorGrading/curves）保留不动，LUT 承载参数无法表达的高保真分量。
   * 期间切图或用户已选 LUT 时放弃写入，避免覆盖/错配。 */
  const applyHybridCarrier = useCallback(async () => {
    const meta = matchOutcome;
    if (!meta || hybridBusy) return;
    setHybridBusy(true);
    try {
      const result = await invoke<{ hybridLutPath?: string }>(Invokes.ComputeColorMatch, {
        samplePaths: meta.samplePaths,
        targetPath: meta.targetPath,
        aggregate: meta.aggregate,
        outputMode: 'hybrid',
      });
      const hybridLutPath = result.hybridLutPath;
      if (!hybridLutPath || useEditorStore.getState().selectedImage?.path !== meta.targetPath) return;
      const cur = useEditorStore.getState().adjustments;
      if (cur.lutPath) return; // 期间用户已选 LUT：与门禁一致，不覆盖
      applyPatch({ lutPath: hybridLutPath, lutIntensity: Number(cur.lutIntensity ?? 100) });
      setMatchOutcome({ ...meta, carrier: 'hybrid', hybridLutPath });
    } catch (e) {
      console.error('Hybrid LUT match failed:', e);
      toast.error(t('adjustments.color.colorMatchFailed'));
    } finally {
      setHybridBusy(false);
    }
  }, [applyPatch, hybridBusy, matchOutcome, t]);

  /* D-TN-01：切回「参数模式」——仅移除 LUT 载体（字段与 FxPanel clearLut 同源），
   * 参数分量保留，不留半开启状态。 */
  const applyParamsCarrier = useCallback(() => {
    const meta = matchOutcome;
    if (!meta || meta.carrier === 'params' || hybridBusy) return;
    applyPatch({
      lutPath: null,
      lutName: null,
      lutData: null,
      lutSize: 0,
      lutIntensity: 100,
      lutIsSceneReferred: false,
    });
    setMatchOutcome({ ...meta, carrier: 'params', hybridLutPath: null });
  }, [applyPatch, hybridBusy, matchOutcome]);

  /* 参数化曲线：按通道滑杆实时换算为点曲线（后端渲染 curves[channel]），与桌面 Curves 同一套数学。
   * 审计修复（调色-曲线）：嵌套 patch 一律从 store 实时读取——闭包旧值在快速拖动时
   * 会把上一事件的曲线段回滚（与 HSL/分级/校准修复同类竞态）。 */
  const setParametric = (key: keyof typeof DEFAULT_PARAMETRIC_CURVE_SETTINGS, value: number) => {
    const fresh = useEditorStore.getState().adjustments;
    const base: ParametricCurve =
      fresh.parametricCurve ??
      ({
        blue: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
        green: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
        luma: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
        red: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
      } as ParametricCurve);
    const cur = fresh.parametricCurve?.[curveChannel] ?? DEFAULT_PARAMETRIC_CURVE_SETTINGS;
    const next = { ...cur, [key]: value };
    applyPatch({
      parametricCurve: { ...base, [curveChannel]: next },
      curveMode: 'parametric',
      curves: { ...(fresh.curves ?? {}), [curveChannel]: buildParametricPoints(next) },
    });
  };

  const resetCurve = () => {
    haptic(6);
    endCurveDrag();
    const fresh = useEditorStore.getState().adjustments;
    if (activeCurveMode === 'point') {
      /* 点模式：恢复该通道默认对角线（与桌面双击重置同语义） */
      const defaults = getDefaultCurves();
      applyPatch({
        curveMode: 'point',
        curves: { ...(fresh.curves ?? {}), [curveChannel]: defaults[curveChannel].map((p) => ({ ...p })) },
      });
      return;
    }
    applyPatch({
      parametricCurve: {
        ...(fresh.parametricCurve ?? parametricBase),
        [curveChannel]: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
      },
      curveMode: 'parametric',
      curves: {
        ...(fresh.curves ?? {}),
        [curveChannel]: buildParametricPoints(DEFAULT_PARAMETRIC_CURVE_SETTINGS),
      },
    });
  };

  return (
    <PanelShell titleKey="crystal.categories.tone" icon={Waves}>
      <div className="cx-tone-tabs" role="tablist">
        {TONE_TABS.map((tabDef) => (
          <button
            key={tabDef.id}
            role="tab"
            aria-selected={tab === tabDef.id}
            className={`cx-tone-tab${tab === tabDef.id ? ' active' : ''}`}
            onClick={() => {
              haptic(6);
              setTab(tabDef.id);
            }}
          >
            {t(tabDef.labelKey)}
          </button>
        ))}
      </div>

      {tab === 'light' && (
        <>
          <CxSliderRow
            label={t('crystal.tone.exposure')}
            min={-5}
            max={5}
            step={0.05}
            value={Number(adjustments.exposure ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ exposure: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.brightness')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.brightness ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ brightness: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.contrast')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.contrast ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ contrast: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.highlights')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.highlights ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ highlights: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.shadows')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.shadows ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ shadows: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.whites')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.whites ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ whites: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.blacks')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.blacks ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ blacks: v })}
          />

          {/* 调色 100% 修复：色调映射器 ×4（与桌面 Basic 面板同源；toneMapper 由后端
              无条件消费，AgX/ACES 电影感、PBR Neutral 高动态保护一键切换） */}
          <CxSubSection labelKey="adjustments.basic.toneMapper">
            <div className="cx-hsl-bands">
              {TONE_MAPPERS.map((m) => {
                const active = (adjustments.toneMapper || 'basic') === m.id;
                return (
                  <button
                    key={m.id}
                    className={`cx-hsl-band${active ? ' active' : ''}`}
                    title={t(m.descKey)}
                    aria-pressed={active}
                    onClick={() => {
                      haptic(6);
                      applyPatch({ toneMapper: m.id });
                    }}
                  >
                    <span className="cx-hswatch" />
                    {t(m.labelKey)}
                  </button>
                );
              })}
            </div>
          </CxSubSection>
        </>
      )}

      {tab === 'color' && (
        <>
          {/* 调色 100% 修复：白平衡吸管——arm 后单击预览取样中性灰，反解色温/色调
              （sample_white_balance 与桌面同命令；P1-3 探针同链路 wb 模式） */}
          <div className="cx-hsl-title-row">
            <div className="cx-hsl-title">{t('adjustments.color.whiteBalance')}</div>
            <button
              className={`cx-probe-btn${wbArmed ? ' is-armed' : ''}`}
              onClick={() => {
                haptic(6);
                if (wbArmed) useHslProbeStore.getState().disarm();
                else useHslProbeStore.getState().arm('wb');
              }}
              disabled={probeSampling}
              aria-pressed={wbArmed}
              title={t('adjustments.color.wbPickerTooltip')}
            >
              {probeSampling && wbArmed ? <Loader2 size={13} className="animate-spin" /> : <Pipette size={13} />}
              {wbArmed ? t('crystal.tone.probeArmed') : t('adjustments.color.wbPickerTooltip')}
            </button>
          </div>
          <CxSliderRow
            label={t('crystal.tone.temperature')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.temperature ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ temperature: v })}
          />
          {/* Kelvin 读数：as-shot 基线 + 当前相对滑杆解析出的绝对色温 */}
          {kelvinNow !== null && (
            <div className="text-[10px] cx-text-dim -mt-1" title={t('adjustments.color.kelvinModeTooltip')}>
              ≈ {kelvinNow.toLocaleString()} K
            </div>
          )}
          <CxSliderRow
            label={t('crystal.tone.tint')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.tint ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ tint: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.vibrance')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.vibrance ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ vibrance: v })}
          />
          <CxSliderRow
            label={t('crystal.tone.saturation')}
            min={-100}
            max={100}
            step={1}
            value={Number(adjustments.saturation ?? 0)}
            defaultValue={0}
            onChange={(v) => applyPatch({ saturation: v })}
          />

          <div className="cx-hsl">
            <div className="cx-hsl-title-row">
              <div className="cx-hsl-title">{t('crystal.tone.hslTitle')}</div>
              <button
                className={`cx-probe-btn${hslArmed ? ' is-armed' : ''}`}
                onClick={() => {
                  haptic(6);
                  if (hslArmed) {
                    useHslProbeStore.getState().disarm();
                  } else {
                    useHslProbeStore.getState().arm('hsl');
                  }
                }}
                disabled={probeSampling}
                aria-pressed={hslArmed}
              >
                {probeSampling && hslArmed ? <Loader2 size={13} className="animate-spin" /> : <Pipette size={13} />}
                {hslArmed ? t('crystal.tone.probeArmed') : t('crystal.tone.probe')}
              </button>
            </div>
            {probeResult && (
              <div className="cx-probe-result" role="status">
                <span
                  className="cx-probe-swatch"
                  style={{ background: `rgb(${probeResult.r}, ${probeResult.g}, ${probeResult.b})` }}
                />
                <span className="cx-probe-nums">
                  {`${Math.round(probeResult.hue)}° · ${Math.round(probeResult.saturation)}% · ${Math.round(probeResult.lightness)}%`}
                </span>
              </div>
            )}
            <div className="cx-hsl-bands">
              {HSL_BANDS.map((bandDef) => (
                <button
                  key={bandDef.id}
                  className={`cx-hsl-band${band === bandDef.id ? ' active' : ''}`}
                  style={{ '--band-color': bandDef.swatch } as React.CSSProperties}
                  onClick={() => {
                    haptic(6);
                    setBand(bandDef.id);
                  }}
                  aria-pressed={band === bandDef.id}
                >
                  <span className="cx-hswatch" />
                  {t(bandDef.labelKey)}
                </button>
              ))}
            </div>
            <CxSliderRow
              label={t('crystal.tone.hslHue')}
              min={-100}
              max={100}
              step={1}
              value={Number(bandHsl.hue ?? 0)}
              defaultValue={0}
              onChange={(v) => setHsl('hue', v)}
            />
            <CxSliderRow
              label={t('crystal.tone.hslSaturation')}
              min={-100}
              max={100}
              step={1}
              value={Number(bandHsl.saturation ?? 0)}
              defaultValue={0}
              onChange={(v) => setHsl('saturation', v)}
            />
            <CxSliderRow
              label={t('crystal.tone.hslLuminance')}
              min={-100}
              max={100}
              step={1}
              value={Number(bandHsl.luminance ?? 0)}
              defaultValue={0}
              onChange={(v) => setHsl('luminance', v)}
            />
          </div>

          {/* UX-排版（v2.1.25）：AI 追色独立子分区——样片拾取 / 聚合模式 /
              双载体结果卡从分级调色中解耦，分级调色回归「选区 + 滑杆」的
              纯手工调色流，区块语义与滚动锚点更清晰 */}
          <CxSubSection labelKey="adjustments.color.colorMatch">
            <button
              className="cx-ai-apply mb-2 w-full"
              style={{ width: '100%' }}
              onClick={() => {
                haptic(6);
                void handleColorMatch();
              }}
              disabled={matchBusy}
            >
              {matchBusy ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} />}
              {t('adjustments.color.colorMatch')}
            </button>
            {/* 多样片（大师配方）：张数徽标 + 聚合模式切换（单张时模式无意义，隐藏） */}
            {matchSamples.length > 0 && (
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <span className="text-[10px] cx-text-dim">
                  {t('adjustments.color.matchSamples', { count: matchSamples.length })}
                </span>
                {/* D-TN-03：聚合 chips 加适用场景副标题；robust-bures 的 MAD 软截尾
                    需 ≥3 张样片，不足时置灰并以门禁文案替代副标题 */}
                {matchSamples.length > 1 &&
                  MATCH_AGGREGATES.map((m) => {
                    const gated = m.minSamples > 0 && matchSamples.length < m.minSamples;
                    const subText = gated ? t(ROBUST_GATE_KEY) : t(m.hintKey);
                    return (
                      <button
                        key={m.id}
                        className={`cx-chip shrink-0${matchAggregate === m.id ? ' is-active' : ''}`}
                        style={{ height: 'auto', padding: '5px 12px', textAlign: 'left' }}
                        onClick={() => {
                          haptic(5);
                          setMatchAggregate(m.id);
                        }}
                        disabled={gated}
                        aria-pressed={matchAggregate === m.id}
                        title={subText}
                      >
                        <span className="block leading-tight">{t(m.labelKey)}</span>
                        <span className="block text-[9px] font-normal leading-tight opacity-75">{subText}</span>
                      </button>
                    );
                  })}
                <button
                  className="cx-chip shrink-0"
                  title={t('adjustments.color.matchClearSamples')}
                  onClick={() => {
                    haptic(5);
                    setMatchSamples([]);
                  }}
                >
                  <X size={10} />
                </button>
              </div>
            )}
            {/* D-TN-01 追色结果卡（换图即失效）：双载体分段控件 + 拟合质量提示。
                hybrid 与用户自选 LUT 互斥（避免覆盖）；fitResidual>0.01 提示参数精度损失。 */}
            {matchOutcome && matchOutcome.targetPath === selectedPath && (
              <div className="cx-hsl">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    className={`cx-chip${matchOutcome.carrier === 'params' ? ' is-active' : ''}`}
                    disabled={hybridBusy}
                    onClick={() => {
                      haptic(5);
                      applyParamsCarrier();
                    }}
                    aria-pressed={matchOutcome.carrier === 'params'}
                  >
                    {t(TONE_MATCH_KEYS.paramsMode)}
                  </button>
                  <button
                    className={`cx-chip${matchOutcome.carrier === 'hybrid' ? ' is-active' : ''}`}
                    disabled={
                      hybridBusy || (Boolean(adjustments.lutPath) && adjustments.lutPath !== matchOutcome.hybridLutPath)
                    }
                    onClick={() => {
                      haptic(5);
                      void applyHybridCarrier();
                    }}
                    aria-pressed={matchOutcome.carrier === 'hybrid'}
                  >
                    {hybridBusy && <Loader2 size={11} className="animate-spin inline mr-1" />}
                    {t(TONE_MATCH_KEYS.hybridMode)}
                  </button>
                  {matchOutcome.carrier === 'hybrid' && (
                    <span
                      className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full"
                      style={{ background: 'var(--cx-accent-soft)', color: 'var(--cx-accent)' }}
                    >
                      {t(TONE_MATCH_KEYS.hybridBadge)}
                    </span>
                  )}
                </div>
                {Boolean(adjustments.lutPath) && adjustments.lutPath !== matchOutcome.hybridLutPath && (
                  <div className="text-[10px] cx-text-dim mt-1.5">{t(TONE_MATCH_KEYS.hybridConflict)}</div>
                )}
                {matchOutcome.fitResidual !== null && (
                  <div className="text-[10px] cx-text-dim mt-1.5">
                    {t(TONE_MATCH_KEYS.fitResidual, { v: matchOutcome.fitResidual.toFixed(4) })}
                    {matchOutcome.fitResidual > 0.01 && (
                      <span className="block mt-0.5" style={{ color: 'var(--cx-accent)' }}>
                        {t(TONE_MATCH_KEYS.residualHint)}
                      </span>
                    )}
                  </div>
                )}
                {matchOutcome.aspectMismatch && (
                  <div className="text-[10px] cx-text-dim mt-1.5">{t(TONE_MATCH_KEYS.aspectHint)}</div>
                )}
              </div>
            )}
          </CxSubSection>

          <CxSubSection labelKey="adjustments.color.colorGrading">
            <div className="cx-hsl-bands">
              {GRADING_REGIONS.map((region) => (
                <button
                  key={region.id}
                  className={`cx-hsl-band${gradingRegion === region.id ? ' active' : ''}`}
                  style={{ '--band-color': region.swatch } as React.CSSProperties}
                  onClick={() => {
                    haptic(6);
                    setGradingRegion(region.id);
                  }}
                  aria-pressed={gradingRegion === region.id}
                >
                  <span className="cx-hswatch" />
                  {t(region.labelKey)}
                </button>
              ))}
            </div>
            <CxSliderRow
              label={t('crystal.tone.hslHue')}
              min={0}
              max={360}
              step={1}
              value={Number(gradingRegionHsl.hue ?? 0)}
              defaultValue={0}
              onChange={(v) => setGradingHsl('hue', v)}
            />
            <CxSliderRow
              label={t('crystal.tone.hslSaturation')}
              min={0}
              max={100}
              step={1}
              value={Number(gradingRegionHsl.saturation ?? 0)}
              defaultValue={0}
              onChange={(v) => setGradingHsl('saturation', v)}
            />
            <CxSliderRow
              label={t('crystal.tone.hslLuminance')}
              min={-100}
              max={100}
              step={1}
              value={Number(gradingRegionHsl.luminance ?? 0)}
              defaultValue={0}
              onChange={(v) => setGradingHsl('luminance', v)}
            />
            <CxSliderRow
              label={t('adjustments.color.grading.blending')}
              min={0}
              max={100}
              step={1}
              value={Number(grading.blending ?? 0)}
              defaultValue={50}
              onChange={(v) => setGradingMix('blending', v)}
            />
            <CxSliderRow
              label={t('adjustments.color.grading.balance')}
              min={-100}
              max={100}
              step={1}
              value={Number(grading.balance ?? 0)}
              defaultValue={0}
              onChange={(v) => setGradingMix('balance', v)}
            />
            <button className="cx-mask-remove" onClick={resetGrading}>
              <RotateCcw size={11} />
              {t('adjustments.basic.reset')}
            </button>
          </CxSubSection>

          <CxSubSection labelKey="adjustments.color.calibration.title">
            <div className="cx-hsl-bands">
              {CALIBRATION_PRIMARIES.map((prim) => (
                <button
                  key={prim.id}
                  className={`cx-hsl-band${primary === prim.id ? ' active' : ''}`}
                  style={{ '--band-color': prim.swatch } as React.CSSProperties}
                  onClick={() => {
                    haptic(6);
                    setPrimary(prim.id);
                  }}
                  aria-pressed={primary === prim.id}
                >
                  <span className="cx-hswatch" />
                  {t(`adjustments.color.calibration.colors.${prim.id}`)}
                </button>
              ))}
            </div>
            <CxSliderRow
              label={t('adjustments.color.calibration.hue')}
              min={-100}
              max={100}
              step={1}
              value={Number(calibration[`${primary}Hue`] ?? 0)}
              defaultValue={0}
              onChange={(v) => setCalibration(`${primary}Hue`, v)}
            />
            <CxSliderRow
              label={t('adjustments.color.calibration.saturation')}
              min={-100}
              max={100}
              step={1}
              value={Number(calibration[`${primary}Saturation`] ?? 0)}
              defaultValue={0}
              onChange={(v) => setCalibration(`${primary}Saturation`, v)}
            />
            <CxSliderRow
              label={`${t('adjustments.color.calibration.shadows')} · ${t('adjustments.color.calibration.tint')}`}
              min={-100}
              max={100}
              step={1}
              value={Number(calibration.shadowsTint ?? 0)}
              defaultValue={0}
              onChange={(v) => setCalibration('shadowsTint', v)}
            />
            <button className="cx-mask-remove" onClick={resetCalibration}>
              <RotateCcw size={11} />
              {t('adjustments.basic.reset')}
            </button>
          </CxSubSection>

          {/* 调色 100% 修复：相机配置文件——整组写受管键（校准/饱和/鲜艳/HSL），
              与桌面 handleCameraProfileChange 同语义，切换不残留上一档 */}
          <CxSubSection labelKey="adjustments.color.cameraProfile">
            <div className="cx-hsl-bands">
              {CAMERA_PROFILE_CHIPS.map((p) => {
                const active = currentProfile === p.id;
                return (
                  <button
                    key={p.id}
                    className={`cx-hsl-band${active ? ' active' : ''}`}
                    aria-pressed={active}
                    onClick={() => applyCameraProfile(p.id)}
                  >
                    <span className="cx-hswatch" />
                    {p.name ?? t('adjustments.color.profileDefault')}
                  </button>
                );
              })}
            </div>
          </CxSubSection>
        </>
      )}

      {tab === 'curve' && (
        <>
          <div className="cx-hsl-bands">
            {CURVE_CHANNELS.map((ch) => (
              <button
                key={ch.id}
                className={`cx-hsl-band${curveChannel === ch.id ? ' active' : ''}`}
                style={{ '--band-color': ch.swatch } as React.CSSProperties}
                onClick={() => {
                  haptic(6);
                  endCurveDrag();
                  setCurveChannel(ch.id);
                }}
                aria-pressed={curveChannel === ch.id}
              >
                <span className="cx-hswatch" />
                {t(`adjustments.curves.channels.${ch.id}`)}
              </button>
            ))}
          </div>

          {/* 调色 100% 修复：参数/点双模式（与桌面 Curves.handleToggleMode 同语义，
              pointCurves 双向保护互不覆盖） */}
          <div className="cx-hsl-bands">
            <button
              className={`cx-chip${activeCurveMode === 'parametric' ? ' is-active' : ''}`}
              aria-pressed={activeCurveMode === 'parametric'}
              onClick={() => setCurveMode('parametric')}
            >
              {t('adjustments.curves.parametricCurve')}
            </button>
            <button
              className={`cx-chip${activeCurveMode === 'point' ? ' is-active' : ''}`}
              aria-pressed={activeCurveMode === 'point'}
              onClick={() => setCurveMode('point')}
            >
              {t('adjustments.curves.pointCurve')}
            </button>
          </div>

          <div className="cx-curve-card">
            <svg
              ref={curveSvgRef}
              className="cx-curve-svg"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              role="img"
              aria-label={t('adjustments.curves.channelTitle', {
                channel: t(`adjustments.curves.channels.${curveChannel}`),
              })}
              style={{ touchAction: activeCurveMode === 'point' ? 'none' : undefined }}
              onPointerDown={onCurveSvgPointerDown}
            >
              <line
                x1="0"
                y1="100"
                x2="100"
                y2="0"
                stroke="rgba(255,255,255,0.18)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
              {/* 未激活但已修改的通道淡显（与桌面 Curves.tsx inactive 通道叠加同构） */}
              {CURVE_CHANNELS.filter((ch) => ch.id !== curveChannel && channelModified(ch.id)).map((ch) => (
                <polyline
                  key={ch.id}
                  fill="none"
                  stroke={ch.swatch}
                  strokeWidth="1.5"
                  strokeOpacity="0.5"
                  vectorEffect="non-scaling-stroke"
                  points={channelPoints(ch.id).join(' ')}
                />
              ))}
              <polyline
                fill="none"
                stroke={CURVE_CHANNELS.find((ch) => ch.id === curveChannel)?.swatch ?? 'var(--color-accent)'}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
                points={channelPoints(curveChannel).join(' ')}
              />
              {/* 点模式控制点：可拖动（长按删除非端点） */}
              {activeCurveMode === 'point' &&
                channelRawPoints(curveChannel).map((p, i) => (
                  <circle
                    key={`${curveChannel}-${i}`}
                    cx={(p.x / 255) * 100}
                    cy={100 - (p.y / 255) * 100}
                    r={curveDragIndex === i ? 2.6 : 1.9}
                    fill="#ffffff"
                    stroke={CURVE_CHANNELS.find((ch) => ch.id === curveChannel)?.swatch ?? 'var(--color-accent)'}
                    strokeWidth="0.8"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
            </svg>
            <button className="cx-curve-reset" onClick={resetCurve}>
              <RotateCcw size={12} />
              {t('crystal.tone.curveReset')}
            </button>
          </div>

          {/* 点模式操作提示 + 通道复制/粘贴（剪贴板为模块级变量，与桌面同形态） */}
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[10px] cx-text-dim flex-1 min-w-0 truncate">
              {activeCurveMode === 'point' ? t('crystal.tone.pointCurveHint') : ''}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                className="cx-chip"
                aria-label={
                  activeCurveMode === 'point'
                    ? t('adjustments.curves.copyPoint', { channel: t(`adjustments.curves.channels.${curveChannel}`) })
                    : t('adjustments.curves.copyParametric', {
                        channel: t(`adjustments.curves.channels.${curveChannel}`),
                      })
                }
                onClick={copyCurveChannel}
              >
                <Copy size={11} />
              </button>
              <button
                className="cx-chip"
                aria-label={
                  activeCurveMode === 'point'
                    ? t('adjustments.curves.pastePoint', { channel: t(`adjustments.curves.channels.${curveChannel}`) })
                    : t('adjustments.curves.pasteParametric')
                }
                onClick={pasteCurveChannel}
              >
                <ClipboardPaste size={11} />
              </button>
              {activeCurveMode === 'point' && (
                <button
                  className="cx-chip"
                  aria-label={t('adjustments.curves.pasteFromParametric')}
                  title={t('adjustments.curves.pasteFromParametric')}
                  onClick={pasteCurveFromParametric}
                >
                  <CopyPlus size={11} />
                </button>
              )}
            </div>
          </div>

          {activeCurveMode === 'parametric' && (
            <>
              <CxSliderRow
                label={t('crystal.tone.curveDarks')}
                min={-100}
                max={100}
                step={1}
                value={Number(curveSettings.darks ?? 0)}
                defaultValue={0}
                onChange={(v) => setParametric('darks', v)}
              />
              <CxSliderRow
                label={t('crystal.tone.curveShadows')}
                min={-100}
                max={100}
                step={1}
                value={Number(curveSettings.shadows ?? 0)}
                defaultValue={0}
                onChange={(v) => setParametric('shadows', v)}
              />
              <CxSliderRow
                label={t('crystal.tone.curveHighlights')}
                min={-100}
                max={100}
                step={1}
                value={Number(curveSettings.highlights ?? 0)}
                defaultValue={0}
                onChange={(v) => setParametric('highlights', v)}
              />
              <CxSliderRow
                label={t('crystal.tone.curveLights')}
                min={-100}
                max={100}
                step={1}
                value={Number(curveSettings.lights ?? 0)}
                defaultValue={0}
                onChange={(v) => setParametric('lights', v)}
              />
              <CxSliderRow
                label={t('crystal.tone.curveBlack')}
                min={0}
                max={100}
                step={1}
                value={Number(curveSettings.blackLevel ?? 0)}
                defaultValue={0}
                onChange={(v) => setParametric('blackLevel', v)}
              />
              <CxSliderRow
                label={t('crystal.tone.curveWhite')}
                min={-100}
                max={0}
                step={1}
                value={Number(curveSettings.whiteLevel ?? 0)}
                defaultValue={0}
                onChange={(v) => setParametric('whiteLevel', v)}
              />
            </>
          )}
        </>
      )}
    </PanelShell>
  );
}

/* ---------------------------- 人像 ---------------------------- */
/* 人像精修算子：与桌面 MasksPanel RETOUCH_OPERATORS 同源（kind/parts/调整映射/激活分区）。
 * 每个算子一个独立 AiFace 容器（parameters.retouchKind 与桌面互相兼容），
 * 强度值由容器调整反推，滑杆 0 时移除容器（与桌面 handleRetouchChange 一致）。 */
interface RetouchOp {
  kind: 'smoothing' | 'teeth' | 'eyes';
  parts: string[];
  labelKey: ParseKeys;
  sections: [string, string];
  tileColor: string;
  map: (v: number) => Record<string, number>;
  inv: (adj: Record<string, unknown>) => number;
}

const RETOUCH_OPS: Array<RetouchOp> = [
  {
    kind: 'smoothing',
    parts: ['faceSkin', 'bodySkin'],
    labelKey: 'crystal.portrait.smoothSkin',
    sections: ['details', 'details'],
    tileColor: 'var(--cx-cat-tone)',
    map: (v) => ({ lumaNoiseReduction: v, sharpness: v * 0.3 }),
    inv: (adj) => Math.round(Number(adj.lumaNoiseReduction ?? 0)),
  },
  {
    kind: 'teeth',
    parts: ['teeth'],
    labelKey: 'crystal.portrait.teethWhiten',
    sections: ['basic', 'color'],
    tileColor: 'var(--cx-cat-portrait)',
    map: (v) => ({ exposure: v * 0.25, saturation: -v * 0.4 }),
    inv: (adj) => Math.round(Number(adj.exposure ?? 0) / 0.25),
  },
  {
    kind: 'eyes',
    parts: ['iris', 'eyeWhites'],
    labelKey: 'crystal.portrait.eyeEnhance',
    sections: ['basic', 'details'],
    tileColor: 'var(--cx-cat-ai)',
    map: (v) => ({ clarity: v * 0.4, exposure: v * 0.12 }),
    inv: (adj) => Math.round(Number(adj.clarity ?? 0) / 0.4),
  },
];
const RETOUCH_DEFAULT = 50;

function PortraitPanel() {
  const { t } = useTranslation();
  const adjustments = useEditorStore((s) => s.adjustments);
  const { applyPatch, setAdjustments } = useCrystalAdjust();
  const {
    handleGenerateAiFaceMask,
    findLiquifyHost,
    createLiquifyHost,
    findContainerByKind,
    removeContainerByKind,
    updateSubMaskParameters,
    setMaskAdjustments,
  } = useCrystalAiMasks();

  const [opBusy, setOpBusy] = useState<string | null>(null);
  const [unifyBusy, setUnifyBusy] = useState(false);
  const [blurBusy, setBlurBusy] = useState(false);
  const [oneTapBusy, setOneTapBusy] = useState(false);
  // 并发锁用 ref：state 只在事件之间 flush，快速连点（移动端低性能 WebView）
  // 在同一事件批次内会读到旧闭包值而重复进入——表现为重复建容器/重复推理。
  // state 保留用于 UI（转圈/禁用），锁本身以 ref 为准。
  const opBusyRef = useRef<string | null>(null);
  const unifyBusyRef = useRef(false);
  const blurBusyRef = useRef(false);
  const oneTapBusyRef = useRef(false);
  const liquifyTimerRef = useRef<number | null>(null);
  // PT-3：「图片未就绪」toast 节流（滑杆连续触发时避免刷屏）
  const notReadyToastAtRef = useRef(0);
  const liquifyGenRef = useRef(0);

  useEffect(
    () => () => {
      if (liquifyTimerRef.current) window.clearTimeout(liquifyTimerRef.current);
    },
    [],
  );

  const activateSections = (sections: [string, string]): Record<string, boolean> => {
    const at = { ...getActiveTools(INITIAL_MASK_CONTAINER.adjustments) } as Record<string, boolean>;
    at[sections[0]] = true;
    at[sections[1]] = true;
    return at;
  };

  /* 移除算子容器；若其承载美型（liquify）值，则同步清掉对应 aiPatch。 */
  const removeOperator = useCallback(
    (op: RetouchOp) => {
      const container = findContainerByKind(op.kind);
      removeContainerByKind(op.kind);
      const liq = container?.subMasks[0]?.parameters?.liquify as { slimFace?: number; jawline?: number } | undefined;
      if (container && liq && ((liq.slimFace ?? 0) > 0 || (liq.jawline ?? 0) > 0)) {
        const patchId = `face-liquify-${container.id}`;
        useEditorStore.getState().patchesSentToBackend.delete(patchId);
        setAdjustments((prev) => ({
          ...prev,
          aiPatches: (prev.aiPatches || []).filter((p) => p.id !== patchId),
        }));
      }
    },
    [findContainerByKind, removeContainerByKind, setAdjustments],
  );

  /* 算子开关：未开启 → 建独立 AiFace 容器（parts 限定作用域）并识别；已开启 → 移除。
   * D-PT-03：返回本次识别结果元信息（faceCount/containersApplied，旧后端缺省为 null）
   * 供一键人像分层反馈；suppressFailureToast 供一键链路单源提示（避免双 toast）。 */
  const runOperator = useCallback(
    async (
      op: RetouchOp,
      opts?: { suppressFailureToast?: boolean },
    ): Promise<{ ok: boolean; faceCount: number | null; containersApplied: boolean | null } | null> => {
      if (opBusyRef.current) return null;
      if (findContainerByKind(op.kind)) {
        // 自检修复（人像-切换关闭）：瓦片关闭此前直接 removeContainerByKind，
        // 不清理该容器承载的美型补丁——美型宿主选取兼容旧数据时可落到带
        // retouchKind 的容器（跨设备 sidecar 场景），残留补丁会继续生效。
        removeOperator(op);
        return null;
      }
      opBusyRef.current = op.kind;
      setOpBusy(op.kind);
      try {
        // 闭环修复（人像-激活）：人脸识别依赖后端已加载原图，图片未就绪时点击
        // 会立即失败并闪断激活态。先等待就绪（busy 转圈反馈），超时/切图则放弃。
        const startPath = useEditorStore.getState().selectedImage?.path;
        if (!startPath) return null;
        if (!useEditorStore.getState().selectedImage?.isReady && !(await awaitImageReady(startPath))) {
          // 自检修复（人像-反馈闭环）：静默 return 会被感知为死键（AI 面板同文案）
          toast.info(t('crystal.aiRecommend.notReady'));
          return null;
        }
        if (useEditorStore.getState().selectedImage?.path !== startPath) return null;
        const { selectedImage: img } = useEditorStore.getState();
        const subMask = createSubMask(Mask.AiFace, { width: img?.width ?? 1000, height: img?.height ?? 1000 });
        subMask.parameters = {
          ...subMask.parameters,
          parts: [...op.parts],
          retouchKind: op.kind,
          retouch: { [op.kind]: RETOUCH_DEFAULT },
        };
        const containerId = uuidv4();
        const container = {
          ...INITIAL_MASK_CONTAINER,
          id: containerId,
          name: t(`editor.masks.retouch.${op.kind}Container`),
          subMasks: [subMask],
          adjustments: {
            ...INITIAL_MASK_CONTAINER.adjustments,
            ...op.map(RETOUCH_DEFAULT),
            activeTools: activateSections(op.sections),
          },
        };
        setAdjustments((prev) => ({ ...prev, masks: [...(prev.masks || []), container] }));
        // silent：hook 不再自带错误提示，统一由下方「无 maskDataBase64」判定后
        // 单源提示（此前 hook + 面板双 toast，用户一次点击看到两条错误）。
        await handleGenerateAiFaceMask(subMask.id, op.parts, { silent: true });
        const latest = useEditorStore.getState().adjustments;
        const created = (latest.masks || []).find((c) => c.id === containerId);
        if (created && !created.subMasks.some((sm) => Boolean(sm.parameters?.maskDataBase64))) {
          // 审计修复（人像）：识别失败（无人脸/模型缺失/取消）时移除刚建的空容器，
          // 否则面板残留一个"无蒙版"的算子开关——开关看似生效、强度滑杆可拖但毫无效果。
          // 二轮补充：容器已被用户在生成期间手动移除（或已切图）时不误报失败、不重复清理。
          setAdjustments((prev) => ({
            ...prev,
            masks: (prev.masks || []).filter((c) => c.id !== containerId),
          }));
          if (!opts?.suppressFailureToast) toast.error(t('crystal.ai.maskFailed'));
          return { ok: false, ...readFaceMeta(created) };
        }
        if (!created) return null;
        return { ok: true, ...readFaceMeta(created) };
      } catch {
        // 异常路径同样清理可能已入库的容器（识别调用抛错时机不固定）
        const latest = useEditorStore.getState().adjustments;
        const created = (latest.masks || []).find((c) =>
          c.subMasks.some((sm) => sm.parameters?.retouchKind === op.kind),
        );
        if (created) {
          setAdjustments((prev) => ({
            ...prev,
            masks: (prev.masks || []).filter((c) => c.id !== created.id),
          }));
          if (!opts?.suppressFailureToast) toast.error(t('crystal.ai.maskFailed'));
          return { ok: false, ...readFaceMeta(created) };
        }
        toast.error(t('crystal.ai.maskFailed'));
        return null;
      } finally {
        opBusyRef.current = null;
        setOpBusy(null);
      }
    },
    [findContainerByKind, handleGenerateAiFaceMask, removeOperator, setAdjustments, t],
  );

  /* 统一肤色：复用桌面 ComputeSkinUnify，结果写入磨皮容器 colorGrading.global。 */
  const handleUnifySkin = useCallback(async () => {
    if (unifyBusyRef.current) return;
    const container = findContainerByKind('smoothing');
    if (!container) return;
    const img = useEditorStore.getState().selectedImage;
    // 自检修复（人像-反馈闭环）：容器存在但无选中图时静默 return 会被感知为死键
    if (!img) {
      toast.info(t('crystal.aiRecommend.notReady'));
      return;
    }
    unifyBusyRef.current = true;
    setUnifyBusy(true);
    try {
      // 闭环修复（人像-激活）：统一肤色读原图像素，图片未就绪时先等待，
      // 超时/切图放弃（与算子/虚化链路同一守卫）。
      if (!img.isReady && !(await awaitImageReady(img.path))) {
        // 自检修复（人像-反馈闭环）：静默 return 会被感知为死键
        toast.info(t('crystal.aiRecommend.notReady'));
        return;
      }
      if (useEditorStore.getState().selectedImage?.path !== img.path) return;
      const main = useEditorStore.getState();
      const result: { colorGrading?: { global?: Record<string, unknown> } } | null = await invoke(
        Invokes.ComputeSkinUnify,
        {
          jsAdjustments: getTransformAdjustments(main.adjustments),
          path: img.path,
          rotation: main.adjustments.rotation ?? 0,
          flipHorizontal: main.adjustments.flipHorizontal ?? false,
          flipVertical: main.adjustments.flipVertical ?? false,
          orientationSteps: main.adjustments.orientationSteps ?? 0,
        },
      );
      const global = result?.colorGrading?.global;
      if (global) {
        // 审计修复（人像-跨图）：统一肤色计算期间切图则丢弃结果，避免把旧图的
        // 肤色结果写进新图上下文并误报成功（容器 by-id 写入本身是 no-op，提示是错的）。
        if (useEditorStore.getState().selectedImage?.path !== img.path) return;
        setAdjustments((prev) => ({
          ...prev,
          masks: (prev.masks || []).map((c) =>
            c.id === container.id
              ? {
                  ...c,
                  adjustments: {
                    ...c.adjustments,
                    colorGrading: {
                      ...INITIAL_MASK_CONTAINER.adjustments.colorGrading,
                      ...(c.adjustments.colorGrading ?? {}),
                      global: {
                        ...INITIAL_MASK_CONTAINER.adjustments.colorGrading.global,
                        ...((c.adjustments.colorGrading ?? {}).global ?? {}),
                        ...global,
                      },
                    },
                    activeTools: setToolActive(getActiveTools(c.adjustments), 'color', true),
                  },
                }
              : c,
          ),
        }));
        toast.success(t('crystal.portrait.unifyDone'));
      }
    } catch (e) {
      console.error('Skin unify failed:', e);
      toast.error(t('crystal.portrait.unifyFailed'));
    } finally {
      unifyBusyRef.current = false;
      setUnifyBusy(false);
    }
  }, [findContainerByKind, setAdjustments, t]);

  /* 一键人像完整链路（三层，失败层级回退——全局参数始终生效）：
   * 1) 全局柔肤/通透/暖调：增量基准实时读 + clamp ±100（用户已调高值时
   *    一键不再把参数推出滑杆可表示域，避免滑杆饱和与导出域不一致）；
   * 2) AI 磨皮：未开启则自动识别人脸并建立磨皮容器（复用 runOperator 全链路）；
   * 3) 统一肤色：磨皮就绪后自动执行（复用 handleUnifySkin）。
   * 无人脸/识别失败时容器被清理并提示，全局层仍有效；美型/背景虚化属强主观
   * 与构图选择，不默认开启。
   * D-PT-03 分层反馈：读取识别响应 faceCount/containersApplied（旧后端缺失
   * → null，按旧逻辑只走统一肤色的成功/失败文案）：
   * faceCount===0（或仅全局生效）→ globalOnly；识别失败 → failed；
   * faceCount>=3 → multiFace；其余维持现有成功文案（unifyDone）。 */
  const oneTapPortrait = useCallback(async () => {
    if (oneTapBusyRef.current) return;
    oneTapBusyRef.current = true;
    setOneTapBusy(true);
    try {
      const adj = useEditorStore.getState().adjustments;
      applyPatch({
        // 下限保底 + 上限 clamp 100：与其余项同域，避免滑杆可表示域被推出
        lumaNoiseReduction: Math.min(100, Math.max(Number(adj.lumaNoiseReduction ?? 0), 22)),
        clarity: Math.max(-100, Math.min(100, Number(adj.clarity ?? 0) + 8)),
        dehaze: Math.max(-100, Math.min(100, Number(adj.dehaze ?? 0) + 6)),
        temperature: Math.max(-100, Math.min(100, Number(adj.temperature ?? 0) + 4)),
        vibrance: Math.max(-100, Math.min(100, Number(adj.vibrance ?? 0) + 8)),
        glowAmount: Math.min(100, Math.max(Number(adj.glowAmount ?? 0), 18)),
      });
      const smoothingOp = RETOUCH_OPS.find((op) => op.kind === 'smoothing');
      if (smoothingOp && !findContainerByKind('smoothing')) {
        const outcome = await runOperator(smoothingOp, { suppressFailureToast: true });
        if (outcome && !outcome.ok) {
          if (outcome.faceCount === 0 || (outcome.faceCount === null && outcome.containersApplied === false)) {
            // 后端明确「未检测到人脸」/仅应用全局层：全局调整已生效，非错误
            toast.info(t(PORTRAIT_TOAST_KEYS.globalOnly));
          } else {
            toast.error(t(PORTRAIT_TOAST_KEYS.failed));
          }
        } else if (outcome && outcome.faceCount !== null && outcome.faceCount >= 3) {
          toast.info(t(PORTRAIT_TOAST_KEYS.multiFace));
        }
      }
      if (findContainerByKind('smoothing')?.subMasks.some((sm) => Boolean(sm.parameters?.maskDataBase64))) {
        await handleUnifySkin();
      }
    } finally {
      oneTapBusyRef.current = false;
      setOneTapBusy(false);
    }
  }, [applyPatch, findContainerByKind, handleUnifySkin, runOperator, t]);

  /* 美型（瘦脸/下颌线）：值存宿主 AiFace 容器 submask.parameters.liquify（与桌面一致），
   * 防抖 600ms 调 GenerateFaceLiquifyPatch → aiPatches upsert；双 0 自动移除补丁。 */
  const runFaceLiquify = useCallback(async () => {
    const main = useEditorStore.getState();
    // 专用宿主（与算子容器隔离）：先取已承载 liquify 值的 AiFace 容器
    const host = findLiquifyHost();
    if (!host || !main.selectedImage) return;
    const imgPath = main.selectedImage.path;
    // 闭环修复（人像-激活）：液化补丁读原图，未就绪时先等待；跨图守卫与
    // 其它 AI 链路一致（生成期间切图则丢弃，避免补丁写错图上下文）。
    if (!main.selectedImage.isReady && !(await awaitImageReady(imgPath))) {
      // 自检修复（人像-反馈闭环）：静默 return 会被感知为死滑杆
      toast.info(t('crystal.aiRecommend.notReady'));
      return;
    }
    if (useEditorStore.getState().selectedImage?.path !== imgPath) return;
    const liq = liquifyParamsOf(host).values;
    const slim = liq.slimFace ?? 0;
    const jaw = liq.jawline ?? 0;
    const patchId = `face-liquify-${host.id}`;
    // 审计修复（人像-并发）：existing 此前取自 awaitImageReady 之前的快照，
    // 生成期间再次触发会判定「不存在」而 append 同 id 补丁（重复 isLoading
    // 残留、patchData 被覆盖）。判定一律走函数式 prev；双 0 清理改为幂等
    // filter，无需前置快照。
    if (slim <= 0 && jaw <= 0) {
      useEditorStore.getState().patchesSentToBackend.delete(patchId);
      setAdjustments((prev) => ({
        ...prev,
        aiPatches: (prev.aiPatches || []).filter((p) => p.id !== patchId),
      }));
      return;
    }
    const gen = ++liquifyGenRef.current;
    setAdjustments((prev) => {
      const patches = prev.aiPatches || [];
      const exists = patches.some((p) => p.id === patchId);
      const img = useEditorStore.getState().selectedImage;
      return {
        ...prev,
        aiPatches: exists
          ? patches.map((p) => (p.id === patchId ? { ...p, isLoading: true } : p))
          : [
              ...patches,
              {
                id: patchId,
                invert: false,
                isLoading: true,
                name: t('editor.masks.retouch.faceLiquify'),
                patchData: null,
                prompt: '',
                subMasks: [
                  {
                    ...createSubMask(Mask.Liquify, {
                      width: img?.width ?? 1000,
                      height: img?.height ?? 1000,
                    }),
                    parameters: { radiusX: 0, radiusY: 0 },
                  },
                ],
                visible: true,
              },
            ],
      };
    });
    try {
      const patchJson: string = await invoke(Invokes.GenerateFaceLiquifyPatch, {
        jsAdjustments: getTransformAdjustments(main.adjustments),
        path: main.selectedImage.path,
        rotation: main.adjustments.rotation ?? 0,
        flipHorizontal: main.adjustments.flipHorizontal ?? false,
        flipVertical: main.adjustments.flipVertical ?? false,
        orientationSteps: main.adjustments.orientationSteps ?? 0,
        patchId,
        slimFace: slim,
        jawline: jaw,
      });
      if (gen !== liquifyGenRef.current) return;
      // 生成期间切图：补丁按 patchId upsert 到新图 adjustments 会静默丢失，
      // 且旧图补丁的 isLoading 残留无意义——直接放弃本次写入。
      if (useEditorStore.getState().selectedImage?.path !== imgPath) return;
      const patchData = JSON.parse(patchJson);
      // 同 id 补丁内容已变化：清掉已发送标记，让下一次渲染载荷把新 patchData 发给后端
      useEditorStore.getState().patchesSentToBackend.delete(patchId);
      setAdjustments((prev) => ({
        ...prev,
        aiPatches: (prev.aiPatches || []).map((p) => (p.id === patchId ? { ...p, patchData, isLoading: false } : p)),
      }));
    } catch (e) {
      console.error('Face liquify failed:', e);
      setAdjustments((prev) => ({
        ...prev,
        aiPatches: (prev.aiPatches || []).map((p) => (p.id === patchId ? { ...p, isLoading: false } : p)),
      }));
      // D-PT-02：适用性 guidance（侧脸/俯仰过大）是明确反馈而非故障——单独文案
      const msg = typeof e === 'string' ? e : e instanceof Error ? e.message : String(e ?? '');
      if (msg.startsWith(LIQUIFY_GUIDANCE_PREFIX)) {
        toast.info(t(LIQUIFY_GUIDANCE_KEY));
      } else {
        toast.error(t('crystal.portrait.liquifyFailed'));
      }
    }
  }, [findLiquifyHost, setAdjustments, t]);

  const setLiquify = useCallback(
    (key: 'slimFace' | 'jawline', v: number) => {
      // 美型值存专用宿主（非算子容器）：移除磨皮/牙齿/眼部不会连带清掉美型
      let host = findLiquifyHost();
      if (!host) host = createLiquifyHost();
      // PT-3（v2.1.22 审计）：图片未就绪时拒绝创建 1000×1000 兜底宿主——
      // 滑杆值无处落地，节流提示一次，等图片就绪后拖动自然生效。
      if (!host) {
        const now = Date.now();
        if (now - notReadyToastAtRef.current > 2500) {
          notReadyToastAtRef.current = now;
          toast.info(t('crystal.aiRecommend.notReady'));
        }
        return;
      }
      const { subMaskId, values: liq } = liquifyParamsOf(host);
      if (!subMaskId) return;
      updateSubMaskParameters(host.id, subMaskId, { liquify: { ...liq, [key]: v } });
      if (liquifyTimerRef.current) window.clearTimeout(liquifyTimerRef.current);
      liquifyTimerRef.current = window.setTimeout(() => void runFaceLiquify(), 600);
    },
    [createLiquifyHost, findLiquifyHost, runFaceLiquify, updateSubMaskParameters, t],
  );

  /* 背景虚化 —— 复用桌面 Effects 链路（generate_full_image_depth_map
   * → lensBlurDepthMap + lensBlurEnabled/Amount），深度图驱动真实管线虚化。 */
  const runBgBlur = useCallback(async () => {
    const { adjustments: adj } = useEditorStore.getState();
    if (adj.lensBlurEnabled) {
      applyPatch({ lensBlurEnabled: false });
      return;
    }
    // 已识别过深度图：直接复用它开启，避免重复调用重推理。
    // amount 为 0 时回落默认 50：否则「开关已激活但强度 0」——激活态无任何效果。
    if (adj.lensBlurDepthMap) {
      applyPatch({ lensBlurEnabled: true, lensBlurAmount: adj.lensBlurAmount || 50 });
      return;
    }
    // 生成路径并发锁（ref）：快速连点不会并发推理同一张深度图。
    if (blurBusyRef.current) return;
    // 审计修复（人像-跨图）：深度图生成期间切图则丢弃结果，避免旧图的深度图
    // 写入新图 adjustments 后被「复用已识别深度图」路径误用（与特效面板同守卫）。
    // 守卫置于 busy 置位之前：早退不得跳过 finally 复位（否则瓦片永久禁用）。
    const startPath = useEditorStore.getState().selectedImage?.path;
    if (!startPath) return;
    blurBusyRef.current = true;
    setBlurBusy(true);
    // D-FX-01：深度图生成 busy 共享文案（无内联槽位，以固定 id toast 呈现，完成后 dismiss）
    toast.info(t(FX_DEPTH_BUSY_KEY), { toastId: DEPTH_BUSY_TOAST_ID, autoClose: false });
    try {
      // 闭环修复（人像-激活）：深度图推理依赖后端原图，未就绪时先等待。
      if (!useEditorStore.getState().selectedImage?.isReady && !(await awaitImageReady(startPath))) {
        // 自检修复（人像-反馈闭环）：静默 return 会被感知为死键
        toast.info(t('crystal.aiRecommend.notReady'));
        return;
      }
      if (useEditorStore.getState().selectedImage?.path !== startPath) return;
      const b64: string = await invoke('generate_full_image_depth_map', { jsAdjustments: adj });
      if (useEditorStore.getState().selectedImage?.path !== startPath) return;
      applyPatch({ lensBlurDepthMap: b64, lensBlurEnabled: true, lensBlurAmount: 50 });
    } catch {
      if (useEditorStore.getState().selectedImage?.path === startPath) {
        // D-FX-01：失败文案统一引用共享键（原 crystal.portrait.blurFailed 语义相同）
        toast.error(t('crystal.fx.depthFailed'));
      }
    } finally {
      toast.dismiss(DEPTH_BUSY_TOAST_ID);
      blurBusyRef.current = false;
      setBlurBusy(false);
    }
  }, [applyPatch, t]);

  const liquifyHost = findLiquifyHost();
  const liquifyValues = liquifyParamsOf(liquifyHost).values;

  return (
    <PanelShell titleKey="crystal.categories.portrait" icon={User}>
      <button
        className="cx-ai-apply mb-3 w-full"
        onClick={() => {
          haptic(8);
          void oneTapPortrait();
        }}
        disabled={oneTapBusy || Boolean(opBusy) || unifyBusy || blurBusy}
        style={{ width: '100%' }}
      >
        {oneTapBusy && <Loader2 size={13} className="animate-spin inline mr-1.5 -mt-0.5" />}
        {t('crystal.portrait.oneTap')}
      </button>

      <div className="cx-grid-tiles mb-2">
        {RETOUCH_OPS.map((op) => {
          const active = Boolean(findContainerByKind(op.kind));
          const busy = opBusy === op.kind;
          return (
            <button
              key={op.kind}
              className={`cx-tile ${active ? 'is-active' : ''}`}
              onClick={() => {
                haptic(6);
                void runOperator(op);
              }}
              disabled={Boolean(opBusy) || oneTapBusy}
            >
              {busy ? (
                <Loader2 size={20} className="animate-spin" style={{ color: 'var(--cx-accent)' }} />
              ) : (
                <span
                  className="cx-tile-color flex items-center justify-center"
                  style={{ ['--cx-tile-color' as string]: op.tileColor }}
                >
                  {op.kind === 'smoothing' ? (
                    <Sparkles size={13} />
                  ) : op.kind === 'teeth' ? (
                    <Smile size={13} />
                  ) : (
                    <Eye size={13} />
                  )}
                </span>
              )}
              {t(op.labelKey)}
            </button>
          );
        })}
        <button
          className={`cx-tile ${adjustments.lensBlurEnabled ? 'is-active' : ''}`}
          onClick={() => {
            haptic(6);
            runBgBlur();
          }}
          disabled={blurBusy}
        >
          {blurBusy ? (
            <Loader2 size={20} className="animate-spin" style={{ color: 'var(--cx-accent)' }} />
          ) : (
            <span
              className="cx-tile-color flex items-center justify-center"
              style={{ ['--cx-tile-color' as string]: 'var(--cx-cat-compose)' }}
            >
              <Aperture size={13} />
            </span>
          )}
          {t('crystal.portrait.bgBlur')}
        </button>
      </div>

      {RETOUCH_OPS.map((op) => {
        const container = findContainerByKind(op.kind);
        if (!container) return null;
        const ready = container.subMasks.some((sm) => Boolean(sm.parameters?.maskDataBase64));
        const strength = Math.max(0, Math.min(100, op.inv(container.adjustments as Record<string, unknown>)));
        return (
          <div key={`sec-${op.kind}`} className="mb-1">
            <CxSliderRow
              label={`${t(op.labelKey)} · ${t('crystal.portrait.opStrength')}`}
              min={0}
              max={100}
              step={1}
              value={strength}
              onChange={(v) => {
                if (v <= 0) {
                  removeOperator(op);
                  return;
                }
                setMaskAdjustments(container.id, op.map(v));
              }}
            />
            {op.kind === 'smoothing' && ready && (
              <button
                className="cx-mask-remove"
                onClick={() => {
                  haptic(6);
                  void handleUnifySkin();
                }}
                disabled={unifyBusy}
              >
                {unifyBusy ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                {t('crystal.portrait.unifySkin')}
              </button>
            )}
            <button
              className="cx-mask-remove"
              onClick={() => {
                haptic(6);
                removeOperator(op);
              }}
            >
              <X size={11} />
              {t('crystal.portrait.removeMask')}
            </button>
          </div>
        );
      })}

      <CxSubSection labelKey="crystal.portrait.faceShape">
        <CxSliderRow
          label={t('crystal.portrait.slimFace')}
          min={0}
          max={100}
          step={1}
          value={Number(liquifyValues.slimFace ?? 0)}
          onChange={(v) => setLiquify('slimFace', v)}
        />
        <CxSliderRow
          label={t('crystal.portrait.jawline')}
          min={0}
          max={100}
          step={1}
          value={Number(liquifyValues.jawline ?? 0)}
          onChange={(v) => setLiquify('jawline', v)}
        />
      </CxSubSection>

      {Boolean(adjustments.lensBlurEnabled) && (
        <CxSliderRow
          label={t('crystal.portrait.bgBlurStrength')}
          min={0}
          max={100}
          step={1}
          value={Number(adjustments.lensBlurAmount ?? 0)}
          onChange={(v) => applyPatch({ lensBlurAmount: v })}
        />
      )}

      {/* UX-排版（v2.1.25）：全局精修滑杆归组——此前 5 条滑杆无标题裸排在
          美型区块之后，层级不清；归入「全局精修」子分区（全图作用域，
          与上方蒙版作用域的算子/美型形成对照） */}
      <CxSubSection labelKey="crystal.portrait.refine">
        <CxSliderRow
          label={t('crystal.portrait.softSkin')}
          min={0}
          max={100}
          step={1}
          value={Number(adjustments.lumaNoiseReduction ?? 0)}
          onChange={(v) => applyPatch({ lumaNoiseReduction: v })}
        />
        <CxSliderRow
          label={t('crystal.portrait.contour')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.structure ?? 0)}
          onChange={(v) => applyPatch({ structure: v })}
        />
        <CxSliderRow
          label={t('crystal.portrait.clarity')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.clarity ?? 0)}
          onChange={(v) => applyPatch({ clarity: v })}
        />
        <CxSliderRow
          label={t('crystal.portrait.warmth')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.temperature ?? 0)}
          onChange={(v) => applyPatch({ temperature: v })}
        />
        <CxSliderRow
          label={t('crystal.portrait.glow')}
          min={0}
          max={100}
          step={1}
          value={Number(adjustments.glowAmount ?? 0)}
          onChange={(v) => applyPatch({ glowAmount: v })}
        />
      </CxSubSection>
    </PanelShell>
  );
}

/* ---------------------------- 构图 ---------------------------- */
const ASPECT_CHIPS: Array<{ labelKey: ParseKeys; value: number | null }> = [
  { labelKey: 'crystal.compose.free', value: null },
  { labelKey: 'crystal.compose.ratio11', value: 1 },
  { labelKey: 'crystal.compose.ratio43', value: 4 / 3 },
  { labelKey: 'crystal.compose.ratio32', value: 3 / 2 },
  { labelKey: 'crystal.compose.ratio169', value: 16 / 9 },
  { labelKey: 'crystal.compose.ratio916', value: 9 / 16 },
];

function ComposePanel() {
  const { t } = useTranslation();
  const adjustments = useEditorStore((s) => s.adjustments);
  const selectedImage = useEditorStore((s) => s.selectedImage);
  const isAutoStraightening = useEditorStore((s) => s.isAutoStraightening);
  const { applyPatch } = useCrystalAdjust();
  const { handleAutoStraighten, handleAutoLensCorrection, handleAutoAdjustments } = useEditorActions();
  /* 沉浸裁剪入口：active 时置灰（壳层浮层已展开，避免重复进入） */
  const immersiveCropActive = useImmersiveCropStore((s) => s.active);

  /* 旋转 90°：与桌面 handleRotate 同源 —— 比例取逆、裁剪按新朝向重算、拉直归零 */
  const rotate90 = useCallback(() => {
    const newSteps = ((adjustments.orientationSteps || 0) + 1) % 4;
    const newRatio = adjustments.aspectRatio ? 1 / adjustments.aspectRatio : adjustments.aspectRatio;
    const newCrop =
      newRatio && selectedImage?.width && selectedImage?.height
        ? calculateCenteredCrop(selectedImage.width, selectedImage.height, newSteps, newRatio, 0)
        : null;
    applyPatch(
      { orientationSteps: newSteps, rotation: 0, aspectRatio: newRatio, crop: newCrop },
      { enableTools: false },
    );
  }, [adjustments.orientationSteps, adjustments.aspectRatio, applyPatch, selectedImage]);

  const activeAspect = useMemo(() => {
    /* 审计 C-状态 / C-1（v2.1.22 审计）：旋转 90° 后比例取逆（4:3 → 3:4），
     * chip 高亮先精确、再倒数匹配（1:1 自倒数排除）——统一走共享 helper，
     * 修正旧实现「先扫倒数」导致 9:16 竖构图高亮跳到 16:9 的问题。 */
    return matchAspectChip(ASPECT_CHIPS, adjustments.aspectRatio);
  }, [adjustments.aspectRatio]);

  // 与桌面 CropPanel.applyAspectRatio 同源：面积保持的居中裁剪。
  const rotateChip = useCallback(
    (value: number | null) => {
      const newCrop =
        value && selectedImage?.width && selectedImage?.height
          ? calculateCenteredCrop(
              selectedImage.width,
              selectedImage.height,
              adjustments.orientationSteps || 0,
              value,
              adjustments.rotation || 0,
            )
          : null;
      applyPatch({ aspectRatio: value, crop: newCrop }, { enableTools: false });
    },
    [adjustments.orientationSteps, adjustments.rotation, applyPatch, selectedImage],
  );

  /* 拉直：裁剪窗口跟随旋转（calculateAutoCropForRotation 面积保持），无裁剪时仅改角度。
   * 审计修复（构图）：从 store 实时读取 rotation/crop 计算面积保持增量，
   * 避免快速拖动时闭包里的旧 rotation 使 delta 计算错位、裁剪窗抖动。 */
  const setRotation = useCallback(
    (v: number) => {
      const fresh = useEditorStore.getState().adjustments;
      const patch: Record<string, unknown> = { rotation: v };
      if (selectedImage?.width && selectedImage?.height && fresh.crop) {
        patch.crop = calculateAutoCropForRotation(
          selectedImage.width,
          selectedImage.height,
          fresh.orientationSteps || 0,
          fresh.aspectRatio,
          v,
          fresh.crop,
          v - (fresh.rotation || 0),
        );
      }
      applyPatch(patch, { enableTools: false });
    },
    [applyPatch, selectedImage],
  );

  /* 重置构图：与桌面 CropPanel.handleReset 同键集（几何变换 + 镜头校正档案/参数一并还原） */
  const resetCompose = useCallback(() => {
    applyPatch(
      {
        aspectRatio: INITIAL_ADJUSTMENTS.aspectRatio,
        crop: INITIAL_ADJUSTMENTS.crop,
        flipHorizontal: INITIAL_ADJUSTMENTS.flipHorizontal,
        flipVertical: INITIAL_ADJUSTMENTS.flipVertical,
        orientationSteps: INITIAL_ADJUSTMENTS.orientationSteps,
        rotation: INITIAL_ADJUSTMENTS.rotation,
        transformDistortion: INITIAL_ADJUSTMENTS.transformDistortion,
        transformVertical: INITIAL_ADJUSTMENTS.transformVertical,
        transformHorizontal: INITIAL_ADJUSTMENTS.transformHorizontal,
        transformRotate: INITIAL_ADJUSTMENTS.transformRotate,
        transformAspect: INITIAL_ADJUSTMENTS.transformAspect,
        transformScale: INITIAL_ADJUSTMENTS.transformScale,
        transformXOffset: INITIAL_ADJUSTMENTS.transformXOffset,
        transformYOffset: INITIAL_ADJUSTMENTS.transformYOffset,
        guidedPerspective: INITIAL_ADJUSTMENTS.guidedPerspective,
        lensMaker: INITIAL_ADJUSTMENTS.lensMaker,
        lensModel: INITIAL_ADJUSTMENTS.lensModel,
        lensDistortionAmount: INITIAL_ADJUSTMENTS.lensDistortionAmount,
        lensVignetteAmount: INITIAL_ADJUSTMENTS.lensVignetteAmount,
        lensTcaAmount: INITIAL_ADJUSTMENTS.lensTcaAmount,
        lensDistortionEnabled: INITIAL_ADJUSTMENTS.lensDistortionEnabled,
        lensTcaEnabled: INITIAL_ADJUSTMENTS.lensTcaEnabled,
        lensVignetteEnabled: INITIAL_ADJUSTMENTS.lensVignetteEnabled,
        lensDistortionParams: INITIAL_ADJUSTMENTS.lensDistortionParams,
        lensCorrectionMode: INITIAL_ADJUSTMENTS.lensCorrectionMode,
      },
      { enableTools: false },
    );
  }, [applyPatch]);

  return (
    <PanelShell titleKey="crystal.categories.compose" icon={Crop}>
      {/* UX-排版（v2.1.25）：比例宫格 3 列等宽——比例不再折行拥挤，触点更大 */}
      <div className="cx-aspect-grid">
        {ASPECT_CHIPS.map(({ labelKey, value }) => (
          <button
            key={labelKey}
            className={`cx-chip ${activeAspect === value ? 'is-active' : ''}`}
            onClick={() => {
              haptic(6);
              rotateChip(value);
            }}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>
      {/* 几何动作横滑单行（原 flex-wrap gap-8 折行两行、间距失控） */}
      <div className="cx-subtabs mb-2">
        <button
          className="cx-subtab"
          onClick={() => {
            haptic(6);
            rotate90();
          }}
        >
          <RotateCw size={14} />
          {t('crystal.compose.rotate90')}
        </button>
        <button
          className={`cx-subtab ${adjustments.flipHorizontal ? 'is-active' : ''}`}
          onClick={() => {
            haptic(6);
            applyPatch({ flipHorizontal: !adjustments.flipHorizontal }, { enableTools: false });
          }}
        >
          <FlipHorizontal size={14} />
          {t('crystal.compose.flipH')}
        </button>
        <button
          className={`cx-subtab ${adjustments.flipVertical ? 'is-active' : ''}`}
          onClick={() => {
            haptic(6);
            applyPatch({ flipVertical: !adjustments.flipVertical }, { enableTools: false });
          }}
        >
          <FlipVertical size={14} />
          {t('crystal.compose.flipV')}
        </button>
        {/* 自动拉直：与桌面旋转区同链路（CalculateAutoStraighten + 面积保持裁剪） */}
        <button
          className="cx-subtab"
          disabled={isAutoStraightening}
          onClick={() => {
            haptic(6);
            void handleAutoStraighten();
          }}
        >
          {isAutoStraightening ? <Loader2 size={14} className="animate-spin" /> : <ScanLine size={14} />}
          {t('contextMenus.editor.autoStraighten')}
        </button>
        {/* 自动镜头校正：与桌面工具栏同链路（EXIF → 镜头档案 → ApplyAutoLensCorrectionToPaths) */}
        <button
          className="cx-subtab"
          onClick={() => {
            haptic(6);
            handleAutoLensCorrection();
          }}
        >
          <Aperture size={14} />
          {t('contextMenus.editor.autoLensCorrection')}
        </button>
        {/* 自动调整：与桌面 handleAutoAdjustments 同链路（CalculateAutoAdjustments →
            setAdjustments 合并 activeTools，走移动壳同一撤销栈） */}
        <button
          className="cx-subtab"
          disabled={!selectedImage?.isReady}
          onClick={() => {
            haptic(6);
            void handleAutoAdjustments();
          }}
        >
          <Wand2 size={14} />
          {t('contextMenus.editor.autoAdjust')}
        </button>
        {/* 拼贴/边框：与桌面编辑器「边框」菜单项同链路（CollageModal，store 驱动；
            模态按钮/滑杆交互触屏可用，保存经 SaveCollage → Android 相册） */}
        <button
          className="cx-subtab"
          disabled={!selectedImage}
          onClick={() => {
            haptic(6);
            const img = useEditorStore.getState().selectedImage;
            if (!img) return;
            useUIStore.getState().setUI({
              collageModalState: { isOpen: true, sourceImages: [img] },
            });
          }}
        >
          <LayoutTemplate size={14} />
          {t('contextMenus.editor.frameImage')}
        </button>
        {/* 沉浸裁剪：转交壳层浮层（比例 chips/取消/重置/确认）与预览手柄手势；
            store.enter 自带 active 防重入，此处再按 active 置灰避免重复触发 */}
        <button
          className="cx-subtab"
          disabled={immersiveCropActive}
          onClick={() => {
            haptic(6);
            useImmersiveCropStore.getState().enter();
          }}
        >
          <Maximize2 size={14} />
          {t(COMPOSE_IMMERSIVE_KEY)}
        </button>
      </div>
      {/* UX-排版：透视 / 几何变换分组呈现（复用桌面变换弹窗文案键） */}
      <CxSubSection labelKey="modals.transform.perspective">
        <CxSliderRow
          label={t('crystal.compose.straighten')}
          min={-45}
          max={45}
          step={0.5}
          value={Number(adjustments.rotation ?? 0)}
          defaultValue={0}
          onChange={setRotation}
        />
        <CxSliderRow
          label={t('crystal.compose.perspectiveV')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.transformVertical ?? 0)}
          onChange={(v) => applyPatch({ transformVertical: v }, { enableTools: false })}
        />
        <CxSliderRow
          label={t('crystal.compose.perspectiveH')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.transformHorizontal ?? 0)}
          onChange={(v) => applyPatch({ transformHorizontal: v }, { enableTools: false })}
        />
      </CxSubSection>
      {/* 几何变换（与桌面 modals.transform 滑杆组同范围/同默认值） */}
      <CxSubSection labelKey="modals.transform.geometry">
        <CxSliderRow
          label={t('modals.transform.distortion')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.transformDistortion ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ transformDistortion: v }, { enableTools: false })}
        />
        <CxSliderRow
          label={t('modals.transform.rotate')}
          min={-45}
          max={45}
          step={0.1}
          value={Number(adjustments.transformRotate ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ transformRotate: v }, { enableTools: false })}
        />
        <CxSliderRow
          label={t('modals.transform.aspect')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.transformAspect ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ transformAspect: v }, { enableTools: false })}
        />
        <CxSliderRow
          label={t('modals.transform.scale')}
          min={50}
          max={150}
          step={1}
          value={Number(adjustments.transformScale ?? 100)}
          defaultValue={100}
          onChange={(v) => applyPatch({ transformScale: v }, { enableTools: false })}
        />
        <CxSliderRow
          label={t('modals.transform.xAxis')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.transformXOffset ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ transformXOffset: v }, { enableTools: false })}
        />
        <CxSliderRow
          label={t('modals.transform.yAxis')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.transformYOffset ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ transformYOffset: v }, { enableTools: false })}
        />
      </CxSubSection>
      <button
        className="cx-mask-remove mt-2 w-full"
        onClick={() => {
          haptic(6);
          resetCompose();
        }}
      >
        <RotateCcw size={11} />
        {t('adjustments.basic.reset')}
      </button>
    </PanelShell>
  );
}

/* ---------------------------- 特效（LUT + 真实管线参数） ---------------------------- */
interface LutEntry {
  name: string;
  path: string;
  isBuiltIn: boolean;
  isSceneReferred: boolean;
}
interface LutPreviewResult {
  path: string;
  thumb: string | null;
}
const LUT_PREVIEW_SIZE = 96;

/* Spatial AI 散景形状 / 重打光光源类型（与桌面 Effects.tsx 同枚举） */
type BokehShape = 'circle' | 'hexagon' | 'octagon' | 'ring';
type RelightLightType = 'point' | 'spot' | 'directional';

const BOKEH_SHAPES: Array<{ id: BokehShape; Icon: typeof Circle; labelKey: ParseKeys }> = [
  { id: 'circle', Icon: Circle, labelKey: 'adjustments.effects.bokehCircular' },
  { id: 'hexagon', Icon: Hexagon, labelKey: 'adjustments.effects.bokehHexagonal' },
  { id: 'octagon', Icon: Octagon, labelKey: 'adjustments.effects.bokehOctagonal' },
  { id: 'ring', Icon: Aperture, labelKey: 'adjustments.effects.bokehRing' },
];

const RELIGHT_TYPES: Array<{ id: RelightLightType; labelKey: ParseKeys }> = [
  { id: 'point', labelKey: 'adjustments.effects.relightTypes.point' },
  { id: 'spot', labelKey: 'adjustments.effects.relightTypes.spot' },
  { id: 'directional', labelKey: 'adjustments.effects.relightTypes.directional' },
];

function FxPanel() {
  const { t } = useTranslation();
  const adjustments = useEditorStore((s) => s.adjustments);
  const selectedPath = useEditorStore((s) => s.selectedImage?.path);
  const isImageReady = useEditorStore((s) => s.selectedImage?.isReady ?? false);
  const { applyPatch } = useCrystalAdjust();
  const { handleLutSelect, setAdjustments } = useEditorActions();
  const [lutEntries, setLutEntries] = useState<LutEntry[]>([]);
  const [masterEntries, setMasterEntries] = useState<LutEntry[]>([]);
  const [lutPreviews, setLutPreviews] = useState<Record<string, string | null>>({});
  const lutCache = useRef<Map<string, Record<string, string | null>>>(new Map());

  /* LUT 列表（list_luts） */
  const refreshLuts = useCallback(async () => {
    try {
      const list = await invoke<LutEntry[]>('list_luts');
      setLutEntries(list);
    } catch (e) {
      console.error('Failed to list LUTs:', e);
    }
  }, []);

  /* 自检修复（特效-大师 LUT）：14 款内置大师 LUT 走独立命令 list_master_luts
   *（桌面在大师配方弹窗消费），移动端此前从未调用——大师 LUT 在 Android 端
   * 完全不可见。此处拉取并以独立条区展示，选择/强度/清除与胶片 LUT 同链路。 */
  useEffect(() => {
    let active = true;
    invoke<LutEntry[]>('list_master_luts')
      .then((entries) => {
        if (active) setMasterEntries(entries);
      })
      .catch((e) => console.error('Failed to list master LUTs:', e));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    void refreshLuts();
  }, [refreshLuts]);

  /* LUT 缩略图（generate_lut_previews），按图片缓存（胶片/用户/大师合并一次生成） */
  useEffect(() => {
    const allEntries = [...lutEntries, ...masterEntries];
    if (!selectedPath || !isImageReady || allEntries.length === 0) {
      setLutPreviews({});
      return;
    }
    const cacheKey = `${selectedPath}|${allEntries
      .map((e) => `${e.path}:${e.isBuiltIn ? 1 : 0}:${e.isSceneReferred ? 1 : 0}`)
      .join(',')}`;
    const cached = lutCache.current.get(cacheKey);
    if (cached) {
      setLutPreviews(cached);
      return;
    }
    let active = true;
    invoke<LutPreviewResult[]>('generate_lut_previews', {
      luts: allEntries.map((e) => ({
        path: e.path,
        isBuiltIn: e.isBuiltIn,
        isSceneReferred: e.isSceneReferred,
      })),
      size: LUT_PREVIEW_SIZE,
    })
      .then((results) => {
        if (!active) return;
        const map: Record<string, string | null> = {};
        results.forEach((r) => {
          map[r.path] = r.thumb;
        });
        lutCache.current.set(cacheKey, map);
        /* 审计 FX-内存：缩略图缓存按图累积，限制保留最近 6 组，防长会话内存增长 */
        if (lutCache.current.size > 6) {
          const oldest = lutCache.current.keys().next().value;
          if (oldest !== undefined) lutCache.current.delete(oldest);
        }
        setLutPreviews(map);
      })
      .catch((e) => console.error('Failed to generate LUT previews:', e));
    return () => {
      active = false;
    };
  }, [selectedPath, isImageReady, lutEntries, masterEntries]);

  /* LUT 导入：Android content URI 需解析名称并按扩展名过滤（与桌面同链路）。
     审计 FX-反馈：导入期间按钮忙碌态防重复触发，成功后给出数量反馈。 */
  const [lutImporting, setLutImporting] = useState(false);
  const importLuts = async () => {
    if (lutImporting) return;
    setLutImporting(true);
    try {
      const { osPlatform } = useSettingsStore.getState();
      const isAndroid = osPlatform === 'android';
      const selected = await open({
        multiple: true,
        filters: isAndroid
          ? []
          : [
              {
                name: t('ui.lut.filterLabel'),
                // 与桌面 LUTControl 一致：附带大写扩展名，.CUBE 等文件不被过滤
                extensions: ['cube', '3dl', 'png', 'jpg', 'jpeg', 'tiff', 'CUBE', '3DL', 'PNG', 'JPG', 'JPEG', 'TIFF'],
              },
            ],
      });
      const sourcePaths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (sourcePaths.length === 0) return;
      let validPaths = sourcePaths;
      if (isAndroid) {
        const resolvedNames = await Promise.all(
          sourcePaths.map(async (path) => {
            try {
              return await invoke<string>('resolve_android_content_uri_name', { uriStr: path });
            } catch (e) {
              console.error('Failed to resolve Android URI:', e);
              return path;
            }
          }),
        );
        const allowed = new Set(['cube', '3dl', 'png', 'jpg', 'jpeg', 'tiff']);
        validPaths = sourcePaths.filter((_, i) => allowed.has(resolvedNames[i].split('.').pop()?.toLowerCase() || ''));
        if (validPaths.length === 0) {
          toast.error(t('ui.lut.importFailed'));
          return;
        }
      }
      // 自检修复（滤镜-LUT 导入计数）：import_luts 返回的是导入后的全库列表
      // （内置+用户+缓存），此前把全库总数直接当「已导入 N」播报——导 2 个
      // 会误报成十几个。改为按 path 集合 diff 出本次真实新增数。
      const before = new Set(lutEntries.map((entry) => entry.path));
      const list = await invoke<LutEntry[]>('import_luts', { sourcePaths: validPaths });
      lutCache.current.clear();
      setLutEntries(list);
      setLutPreviews({});
      toast.success(t('crystal.fx.lutImported', { n: list.filter((entry) => !before.has(entry.path)).length }));
    } catch (e) {
      console.error('Failed to import LUTs:', e);
      toast.error(t('ui.lut.importFailed'));
    } finally {
      setLutImporting(false);
    }
  };

  const clearLut = () => {
    haptic(6);
    applyPatch({
      lutPath: null,
      lutName: null,
      lutData: null,
      lutSize: 0,
      lutIntensity: 100,
      lutIsSceneReferred: false,
    });
  };

  /* LUT 长按动作面板（v2.1.27 补齐 Android 删除闭环）：与预设/滤镜面板同交互——
   * 450ms 长按弹 sheet（应用 / 移除），横滑视为滚动取消；长按派生的 click 吞掉防误应用。
   * 仅用户导入 LUT 可删（isBuiltIn 前端守卫 + 后端 remove_lut 内置保护/目录守卫双保险），
   * 内置（胶片/大师）删除行给出保护提示（release-checklist §8「内置 LUT 删除保护提示」）。 */
  const [lutSheet, setLutSheet] = useState<LutEntry | null>(null);
  const [lutDeleteTarget, setLutDeleteTarget] = useState<LutEntry | null>(null);
  const lutPressTimer = useRef<number | null>(null);
  const lutPressStart = useRef<{ x: number; y: number } | null>(null);
  const lutLongPressFired = useRef(false);

  const clearLutPress = useCallback(() => {
    if (lutPressTimer.current !== null) {
      window.clearTimeout(lutPressTimer.current);
      lutPressTimer.current = null;
    }
    lutPressStart.current = null;
  }, []);

  const startLutPress = useCallback((entry: LutEntry, e: React.PointerEvent) => {
    lutLongPressFired.current = false;
    clearLutPress();
    lutPressStart.current = { x: e.clientX, y: e.clientY };
    lutPressTimer.current = window.setTimeout(() => {
      lutPressTimer.current = null;
      lutLongPressFired.current = true;
      setLutSheet(entry);
    }, 450);
  }, [clearLutPress]);

  const moveLutPress = useCallback((e: React.PointerEvent) => {
    const start = lutPressStart.current;
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearLutPress();
  }, [clearLutPress]);

  useEffect(
    () => () => {
      if (lutPressTimer.current !== null) window.clearTimeout(lutPressTimer.current);
    },
    [],
  );

  /* 缩略块点击 = 应用/清除；长按弹出的动作面板会派生 click，此处吞掉避免误应用 */
  const handleLutThumbActivate = (entry: LutEntry) => {
    if (lutLongPressFired.current) {
      lutLongPressFired.current = false;
      return;
    }
    haptic(6);
    if (entry.path === adjustments.lutPath) clearLut();
    else void handleLutSelect(entry.path, entry.isSceneReferred);
  };

  /* 删除用户 LUT：remove_lut 返回导入后全库列表（与导入同刷新链路）；
   * 激活中的 LUT 一并清除；预览缓存整体失效，由 effect 按新集合重建。 */
  const handleLutRemove = async (entry: LutEntry) => {
    try {
      const list = await invoke<LutEntry[]>('remove_lut', { path: entry.path });
      lutCache.current.clear();
      setLutEntries(list);
      setLutPreviews({});
      if (useEditorStore.getState().adjustments.lutPath === entry.path) clearLut();
      toast.success(t('crystal.fx.lutDeleted', { name: entry.name }));
    } catch (e) {
      console.error('Failed to remove LUT:', e);
      toast.error(t('crystal.fx.lutDeleteFailed'));
    }
  };

  /* Android 返回键：动作面板/删除确认打开时先关闭浮层 */
  useEffect(() => {
    if (!lutSheet && !lutDeleteTarget) return;
    const handler = () => {
      setLutSheet(null);
      setLutDeleteTarget(null);
    };
    pushExitLayer(handler);
    return () => removeExitLayer(handler);
  }, [lutSheet, lutDeleteTarget]);

  /* ---------------- Spatial AI 三件套（与桌面 Effects 同链路） ----------------
   * 镜头模糊/雾化共用 generate_full_image_depth_map，重打光走 generate_relight_normal_map；
   * 生成失败按桌面语义回退开关，避免半开启状态；模型下载进度复用全局下载状态。 */
  const aiProvider = useSettingsStore((s) => s.appSettings?.aiProvider);
  const showSpatial = aiProvider !== 'ai-free';
  const aiDownloadStatus = useProcessStore(selectAiModelDownloadStatus);
  const [genBusy, setGenBusy] = useState<'lensBlur' | 'fog' | 'relight' | null>(null);

  const generateEffectMap = useCallback(
    async (kind: 'lensBlur' | 'fog' | 'relight') => {
      if (genBusy) return;
      /* 审计 FX-串扰：记录生成发起时的图片，完成后若已切图则丢弃结果，
         避免旧图深度/法线图写入新图 adjustments（再次开启会误用错误数据）。 */
      const startPath = useEditorStore.getState().selectedImage?.path;
      setGenBusy(kind);
      try {
        const { adjustments: adj } = useEditorStore.getState();
        if (kind === 'relight') {
          const b64 = await invoke<string>('generate_relight_normal_map', { jsAdjustments: adj });
          if (useEditorStore.getState().selectedImage?.path !== startPath) return;
          applyPatch({ relightNormalMap: b64 });
        } else {
          const b64 = await invoke<string>('generate_full_image_depth_map', { jsAdjustments: adj });
          if (useEditorStore.getState().selectedImage?.path !== startPath) return;
          applyPatch(kind === 'lensBlur' ? { lensBlurDepthMap: b64 } : { fogDepthMap: b64 });
        }
      } catch (e) {
        console.error('Effect map generation failed:', e);
        toast.error(t(kind === 'relight' ? 'crystal.fx.normalFailed' : 'crystal.fx.depthFailed'));
        if (useEditorStore.getState().selectedImage?.path === startPath) {
          applyPatch(
            kind === 'lensBlur'
              ? { lensBlurEnabled: false }
              : kind === 'fog'
                ? { fogEnabled: false }
                : { relightEnabled: false },
          );
        }
      } finally {
        setGenBusy(null);
      }
    },
    [applyPatch, genBusy, t],
  );

  const toggleLensBlur = (on: boolean) => {
    applyPatch({ lensBlurEnabled: on });
    if (on && !adjustments.lensBlurDepthMap) void generateEffectMap('lensBlur');
  };

  const toggleFog = (on: boolean) => {
    applyPatch({ fogEnabled: on });
    if (on && !adjustments.fogDepthMap) void generateEffectMap('fog');
  };

  const toggleRelight = (on: boolean) => {
    applyPatch({ relightEnabled: on });
    if (on && !adjustments.relightNormalMap) void generateEffectMap('relight');
  };

  /* 重打光光源管理：添加/复制/删除/选中 + 参数与位置（移动端以 X/Y 滑杆
   * 替代桌面画布拾取，同样写 relightLights[].x/y，渲染管线无差别）。 */
  const relightLights: Array<RelightLight> = adjustments.relightLights || [];
  const [activeLightId, setActiveLightId] = useState<string | null>(null);
  const activeLight = relightLights.find((l) => l.id === activeLightId) ?? null;

  /* 审计修复（特效-重打光）：光源参数从 store 实时读取后合并——闭包旧数组在快速拖动时
   * 会让两个滑杆事件落在同一次重渲染前互相覆盖（如 intensity 与 temperature 丢一方）。 */
  const updateLight = (id: string, patch: Partial<RelightLight>) => {
    const lights = useEditorStore.getState().adjustments.relightLights || [];
    applyPatch({ relightLights: lights.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
  };

  const addLight = () => {
    const light = createRelightLight(0.5, 0.5);
    applyPatch({ relightLights: [...relightLights, light] });
    setActiveLightId(light.id);
  };

  const removeLight = (id: string) => {
    applyPatch({ relightLights: relightLights.filter((l) => l.id !== id) });
    if (id === activeLightId) setActiveLightId(null);
  };

  const duplicateLight = (id: string) => {
    const src = relightLights.find((l) => l.id === id);
    if (!src) return;
    const copy: RelightLight = { ...src, id: uuidv4() };
    const idx = relightLights.findIndex((l) => l.id === id);
    applyPatch({ relightLights: [...relightLights.slice(0, idx + 1), copy, ...relightLights.slice(idx + 1)] });
    setActiveLightId(copy.id);
  };

  const vignetteOn = Number(adjustments.vignetteAmount ?? 0) !== 0;
  const grainOn = Number(adjustments.grainAmount ?? 0) > 0;

  /* ---------------- 蒙版局部化特效（v2.1.27 补齐 Android 闭环） ----------------
   * 桌面在选中蒙版后经 Effects 创意组滑杆写容器级 glow/halation/flare；
   * 移动端此前无逐蒙版特效 UI。此处列出当前图的全部蒙版容器（AI 蒙版为主，
   * 与 AI 工具面板同源），选中后以同参数滑杆写入容器 adjustments——
   * 后端 get_mask_adjustments_from_json 的 creative 组原生读取这三键
   * （image_processing.rs L3169-L3171），WGSL 按蒙版影响度局部合成。 */
  const maskContainers = useMemo(() => adjustments.masks ?? [], [adjustments.masks]);
  const [activeMaskFxId, setActiveMaskFxId] = useState<string | null>(null);
  const activeMaskFx = maskContainers.find((c) => String(c.id) === activeMaskFxId) ?? null;
  const maskFxDot = (c: (typeof maskContainers)[number]) =>
    Number(c.adjustments.glowAmount ?? 0) > 0 ||
    Number(c.adjustments.halationAmount ?? 0) > 0 ||
    Number(c.adjustments.flareAmount ?? 0) > 0;

  const updateMaskFx = (containerId: string, patch: Record<string, number>) => {
    setAdjustments((prev) => ({
      ...prev,
      masks: (prev.masks || []).map((c) =>
        String(c.id) === containerId
          ? {
              ...c,
              adjustments: {
                ...c.adjustments,
                ...patch,
                /* 写值即激活创意组：后端 is_tool_active 默认 true，这里显式声明
                 * 防容器自带 activeTools.creative=false 的旧数据静默失效 */
                activeTools: setToolActive(c.adjustments.activeTools ?? {}, 'creative', true),
              },
            }
          : c,
      ),
    }));
  };

  const clearMaskFx = (containerId: string) => {
    updateMaskFx(containerId, { glowAmount: 0, halationAmount: 0, flareAmount: 0 });
  };

  return (
    <PanelShell titleKey="crystal.categories.fx" icon={Contrast}>
      <div className="cx-lut">
        <div className="cx-lut-head">
          <span className="cx-lut-title">{t('crystal.fx.lut')}</span>
          <button
            className="cx-lut-import"
            disabled={lutImporting}
            onClick={() => {
              haptic(6);
              void importLuts();
            }}
          >
            {lutImporting ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}
            {t('crystal.fx.lutImport')}
          </button>
        </div>
        <div className="cx-lut-strip">
          {lutEntries.map((entry) => (
            <button
              key={entry.path}
              className={`cx-lut-thumb${adjustments.lutPath === entry.path ? ' active' : ''}`}
              onClick={() => handleLutThumbActivate(entry)}
              onPointerDown={(e) => startLutPress(entry, e)}
              onPointerMove={moveLutPress}
              onPointerUp={clearLutPress}
              onPointerCancel={clearLutPress}
              onContextMenu={(e) => {
                e.preventDefault();
                clearLutPress();
                setLutSheet(entry);
              }}
            >
              <span className="cx-lut-img">
                {lutPreviews[entry.path] ? (
                  <img src={lutPreviews[entry.path] as string} alt={entry.name} draggable={false} />
                ) : (
                  <ImageOff size={14} />
                )}
              </span>
              <span className="cx-lut-name">{entry.name}</span>
            </button>
          ))}
          {lutEntries.length === 0 && (
            /* UX：文案为「点击导入」，空态本身须可点，与导入按钮等价 */
            <button
              type="button"
              className="cx-lut-empty"
              disabled={lutImporting}
              onClick={() => {
                haptic(6);
                void importLuts();
              }}
            >
              {t('crystal.fx.lutEmpty')}
            </button>
          )}
        </div>
        {adjustments.lutPath && (
          <>
            <CxSliderRow
              label={t('crystal.fx.lutIntensity')}
              min={0}
              max={200}
              step={1}
              value={Number(adjustments.lutIntensity ?? 100)}
              defaultValue={100}
              onChange={(v) => applyPatch({ lutIntensity: v })}
            />
            <button className="cx-mask-remove" onClick={clearLut}>
              <X size={11} />
              {t('crystal.fx.lutClear')}
            </button>
          </>
        )}
      </div>

      {/* 自检修复（特效-大师 LUT）：内置大师配方 LUT 独立条区（桌面为大师配方
          弹窗入口；移动端以原生 LUT 链路等价开放——同 handleLutSelect/强度/清除） */}
      {masterEntries.length > 0 && (
        <div className="cx-lut">
          <div className="cx-lut-head">
            <span className="cx-lut-title">{t('crystal.fx.masterLuts')}</span>
          </div>
          <div className="cx-lut-strip">
            {masterEntries.map((entry) => (
              <button
                key={entry.path}
                className={`cx-lut-thumb${adjustments.lutPath === entry.path ? ' active' : ''}`}
                onClick={() => handleLutThumbActivate(entry)}
                onPointerDown={(e) => startLutPress(entry, e)}
                onPointerMove={moveLutPress}
                onPointerUp={clearLutPress}
                onPointerCancel={clearLutPress}
                onContextMenu={(e) => {
                  e.preventDefault();
                  clearLutPress();
                  setLutSheet(entry);
                }}
              >
                <span className="cx-lut-img">
                  {lutPreviews[entry.path] ? (
                    <img src={lutPreviews[entry.path] as string} alt={entry.name} draggable={false} />
                  ) : (
                    <ImageOff size={14} />
                  )}
                </span>
                <span className="cx-lut-name">{entry.name.replace(/^大师·/, '')}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <CxSubSection labelKey="crystal.fx.groupVignette">
        <CxSliderRow
          label={t('crystal.fx.vignette')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.vignetteAmount ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ vignetteAmount: v })}
        />
        {vignetteOn && (
          <>
            <CxSliderRow
              label={t('crystal.fx.vignetteMidpoint')}
              min={0}
              max={100}
              step={1}
              value={Number(adjustments.vignetteMidpoint ?? 50)}
              defaultValue={50}
              onChange={(v) => applyPatch({ vignetteMidpoint: v })}
            />
            <CxSliderRow
              label={t('crystal.fx.vignetteRoundness')}
              min={-100}
              max={100}
              step={1}
              value={Number(adjustments.vignetteRoundness ?? 0)}
              defaultValue={0}
              onChange={(v) => applyPatch({ vignetteRoundness: v })}
            />
            <CxSliderRow
              label={t('crystal.fx.vignetteFeather')}
              min={0}
              max={100}
              step={1}
              value={Number(adjustments.vignetteFeather ?? 50)}
              defaultValue={50}
              onChange={(v) => applyPatch({ vignetteFeather: v })}
            />
            {/* 中心点位置：桌面为画布拖拽标记，移动端以 X/Y 滑杆闭环（0-100 → 0-1） */}
            <CxSliderRow
              label={t('crystal.fx.centerX')}
              min={0}
              max={100}
              step={1}
              suffix="%"
              value={Math.round(Number(adjustments.vignetteCenterX ?? 0.5) * 100)}
              defaultValue={50}
              onChange={(v) => applyPatch({ vignetteCenterX: v / 100 })}
            />
            <CxSliderRow
              label={t('crystal.fx.centerY')}
              min={0}
              max={100}
              step={1}
              suffix="%"
              value={Math.round(Number(adjustments.vignetteCenterY ?? 0.5) * 100)}
              defaultValue={50}
              onChange={(v) => applyPatch({ vignetteCenterY: v / 100 })}
            />
          </>
        )}
      </CxSubSection>

      <CxSubSection labelKey="crystal.fx.groupGrain">
        <CxSliderRow
          label={t('crystal.fx.grain')}
          min={0}
          max={100}
          step={1}
          value={Number(adjustments.grainAmount ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ grainAmount: v })}
        />
        {grainOn && (
          <>
            <CxSliderRow
              label={t('crystal.fx.grainSize')}
              min={0}
              max={100}
              step={1}
              value={Number(adjustments.grainSize ?? 25)}
              defaultValue={25}
              onChange={(v) => applyPatch({ grainSize: v })}
            />
            <CxSliderRow
              label={t('crystal.fx.grainRoughness')}
              min={0}
              max={100}
              step={1}
              value={Number(adjustments.grainRoughness ?? 50)}
              defaultValue={50}
              onChange={(v) => applyPatch({ grainRoughness: v })}
            />
          </>
        )}
      </CxSubSection>

      <CxSubSection labelKey="crystal.fx.groupGlow">
        <CxSliderRow
          label={t('crystal.fx.glow')}
          min={0}
          max={100}
          step={1}
          value={Number(adjustments.glowAmount ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ glowAmount: v })}
        />
        <CxSliderRow
          label={t('crystal.fx.halation')}
          min={0}
          max={100}
          step={1}
          value={Number(adjustments.halationAmount ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ halationAmount: v })}
        />
        <CxSliderRow
          label={t('crystal.fx.flare')}
          min={0}
          max={100}
          step={1}
          value={Number(adjustments.flareAmount ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ flareAmount: v })}
        />
      </CxSubSection>

      {/* ------- Spatial AI：镜头模糊 / 重打光 / 雾化（ai-free 档隐藏，与桌面一致） ------- */}
      {showSpatial && (
        <>
          <CxSubSection labelKey="adjustments.effects.lensBlur">
            <CxSwitch
              checked={!!adjustments.lensBlurEnabled}
              onChange={toggleLensBlur}
              disabled={genBusy !== null && genBusy !== 'lensBlur'}
              label={t('adjustments.effects.lensBlur')}
            />
            {genBusy === 'lensBlur' ? (
              <div className="cx-gen-busy">
                <Loader2 size={13} className="animate-spin" />
                <span className={aiDownloadStatus ? 'gen-status' : undefined}>
                  {/* D-FX-01：busy 文案统一引用共享键（原 editor.ai.generatingDepthMap 语义相同） */}
                  {aiDownloadStatus || t(FX_DEPTH_BUSY_KEY)}
                </span>
              </div>
            ) : adjustments.lensBlurEnabled ? (
              <>
                <CxSliderRow
                  label={t('adjustments.effects.amount')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.lensBlurAmount ?? 40)}
                  defaultValue={40}
                  onChange={(v) => applyPatch({ lensBlurAmount: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.lensDiffusion')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.lensBlurDiffusion ?? 0)}
                  defaultValue={0}
                  onChange={(v) => applyPatch({ lensBlurDiffusion: v })}
                />
                <div className="cx-grid-tiles mb-2" role="radiogroup" aria-label={t('adjustments.effects.bokehShape')}>
                  {BOKEH_SHAPES.map((shape) => (
                    <button
                      key={shape.id}
                      className={`cx-tile${(adjustments.lensBlurShape || 'circle') === shape.id ? ' is-active' : ''}`}
                      onClick={() => {
                        haptic(6);
                        applyPatch({ lensBlurShape: shape.id });
                      }}
                    >
                      <span className="cx-tile-color flex items-center justify-center">
                        <shape.Icon size={13} />
                      </span>
                      {t(shape.labelKey)}
                    </button>
                  ))}
                </div>
                <DepthRangePicker
                  minDepth={100 - (adjustments.lensBlurMaxDepth ?? 100)}
                  maxDepth={100 - (adjustments.lensBlurMinDepth ?? 20)}
                  minFade={adjustments.lensBlurMaxFade ?? 20}
                  maxFade={adjustments.lensBlurMinFade ?? 20}
                  defaultMinDepth={0}
                  defaultMaxDepth={80}
                  defaultMinFade={20}
                  defaultMaxFade={20}
                  onChange={(values) =>
                    applyPatch({
                      lensBlurMinDepth: 100 - values.maxDepth,
                      lensBlurMaxDepth: 100 - values.minDepth,
                      lensBlurMinFade: values.maxFade,
                      lensBlurMaxFade: values.minFade,
                    })
                  }
                />
              </>
            ) : null}
          </CxSubSection>

          <CxSubSection labelKey="adjustments.effects.relight">
            <CxSwitch
              checked={!!adjustments.relightEnabled}
              onChange={toggleRelight}
              disabled={genBusy !== null && genBusy !== 'relight'}
              label={t('adjustments.effects.relight')}
            />
            {genBusy === 'relight' ? (
              <div className="cx-gen-busy">
                <Loader2 size={13} className="animate-spin" />
                <span className={aiDownloadStatus ? 'gen-status' : undefined}>
                  {aiDownloadStatus || t('editor.ai.generatingNormalMap')}
                </span>
              </div>
            ) : adjustments.relightEnabled ? (
              <>
                <CxSliderRow
                  label={t('adjustments.effects.relightAmbient')}
                  min={-100}
                  max={100}
                  step={1}
                  value={Number(adjustments.relightAmbient ?? 0)}
                  defaultValue={0}
                  onChange={(v) => applyPatch({ relightAmbient: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.relightSoftness')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.relightSoftness ?? 25)}
                  defaultValue={25}
                  onChange={(v) => applyPatch({ relightSoftness: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.relightShine')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.relightShine ?? 0)}
                  defaultValue={0}
                  onChange={(v) => applyPatch({ relightShine: v })}
                />
                <CxSwitch
                  checked={!!adjustments.relightShadows}
                  onChange={(on) => applyPatch({ relightShadows: on })}
                  label={t('adjustments.effects.relightShadows')}
                />
                {adjustments.relightShadows && (
                  <CxSliderRow
                    label={t('adjustments.effects.relightShadowSoftness')}
                    min={0}
                    max={100}
                    step={1}
                    value={Number(adjustments.relightShadowSoftness ?? 15)}
                    defaultValue={15}
                    onChange={(v) => applyPatch({ relightShadowSoftness: v })}
                  />
                )}
                <div className="cx-light-strip">
                  {relightLights.map((light) => (
                    <button
                      key={light.id}
                      className={`cx-light-swatch${light.id === activeLightId ? ' is-active' : ''}`}
                      style={{ background: getRelightLightColor(light) }}
                      onClick={() => {
                        haptic(6);
                        setActiveLightId(light.id === activeLightId ? null : light.id);
                      }}
                      aria-label={t('adjustments.effects.relightLight', {
                        index: relightLights.indexOf(light) + 1,
                      })}
                    />
                  ))}
                  <button
                    className="cx-light-add"
                    onClick={() => {
                      haptic(6);
                      addLight();
                    }}
                    aria-label={t('adjustments.effects.relightAddLight')}
                  >
                    <Plus size={13} />
                  </button>
                </div>
                {activeLight ? (
                  <>
                    <div className="cx-light-actions">
                      <button
                        className="cx-mask-remove"
                        onClick={() => {
                          haptic(6);
                          duplicateLight(activeLight.id);
                        }}
                      >
                        <CopyPlus size={11} />
                        {t('adjustments.effects.relightDuplicateLight')}
                      </button>
                      <button
                        className="cx-mask-remove"
                        onClick={() => {
                          haptic(6);
                          removeLight(activeLight.id);
                        }}
                      >
                        <Trash2 size={11} />
                        {t('adjustments.effects.relightRemoveLight')}
                      </button>
                    </div>
                    <div className="cx-fx-label mb-1">{t('adjustments.effects.relightType')}</div>
                    <div className="cx-tone-tabs mb-2" role="tablist">
                      {RELIGHT_TYPES.map((tp) => (
                        <button
                          key={tp.id}
                          role="tab"
                          aria-selected={activeLight.type === tp.id}
                          className={`cx-tone-tab${activeLight.type === tp.id ? ' active' : ''}`}
                          onClick={() => {
                            haptic(6);
                            updateLight(activeLight.id, { type: tp.id });
                          }}
                        >
                          {t(tp.labelKey)}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="cx-fx-label">{t('adjustments.effects.relightColor')}</span>
                      <input
                        className="cx-color-input"
                        type="color"
                        value={activeLight.color || '#ffffff'}
                        onChange={(e) => updateLight(activeLight.id, { color: e.target.value })}
                        aria-label={t('adjustments.effects.relightColor')}
                      />
                    </div>
                    <CxSliderRow
                      label={t('adjustments.effects.relightIntensity')}
                      min={0}
                      max={100}
                      step={1}
                      value={activeLight.intensity}
                      defaultValue={60}
                      onChange={(v) => updateLight(activeLight.id, { intensity: v })}
                    />
                    {activeLight.type !== 'directional' && (
                      <>
                        <CxSliderRow
                          label={t('adjustments.effects.relightDepth')}
                          min={0}
                          max={100}
                          step={1}
                          value={activeLight.depth}
                          defaultValue={0}
                          onChange={(v) => updateLight(activeLight.id, { depth: v })}
                        />
                        <CxSliderRow
                          label={t('adjustments.effects.relightFalloff')}
                          min={0}
                          max={100}
                          step={1}
                          value={activeLight.radius}
                          defaultValue={30}
                          onChange={(v) => updateLight(activeLight.id, { radius: v })}
                        />
                      </>
                    )}
                    {activeLight.type !== 'point' && (
                      <>
                        <CxSliderRow
                          label={t('adjustments.effects.relightAngle')}
                          min={0}
                          max={360}
                          step={1}
                          suffix="°"
                          value={activeLight.angle}
                          defaultValue={135}
                          onChange={(v) => updateLight(activeLight.id, { angle: v })}
                        />
                        <CxSliderRow
                          label={t('adjustments.effects.relightElevation')}
                          min={-180}
                          max={180}
                          step={1}
                          suffix="°"
                          value={activeLight.elevation}
                          defaultValue={60}
                          onChange={(v) => updateLight(activeLight.id, { elevation: v })}
                        />
                      </>
                    )}
                    {activeLight.type === 'spot' && (
                      <>
                        <CxSliderRow
                          label={t('adjustments.effects.relightCone')}
                          min={0}
                          max={100}
                          step={1}
                          value={activeLight.cone}
                          defaultValue={40}
                          onChange={(v) => updateLight(activeLight.id, { cone: v })}
                        />
                        <CxSliderRow
                          label={t('adjustments.effects.feather')}
                          min={0}
                          max={100}
                          step={1}
                          value={activeLight.feather}
                          defaultValue={50}
                          onChange={(v) => updateLight(activeLight.id, { feather: v })}
                        />
                      </>
                    )}
                    <CxSliderRow
                      label={t('adjustments.color.temperature')}
                      min={-100}
                      max={100}
                      step={1}
                      value={activeLight.temperature}
                      defaultValue={0}
                      onChange={(v) => updateLight(activeLight.id, { temperature: v })}
                    />
                    <CxSliderRow
                      label={t('adjustments.color.tint')}
                      min={-100}
                      max={100}
                      step={1}
                      value={activeLight.tint}
                      defaultValue={0}
                      onChange={(v) => updateLight(activeLight.id, { tint: v })}
                    />
                    {/* 光源定位：桌面为画布点选/拖拽，移动端以 X/Y 滑杆等价闭环 */}
                    <CxSliderRow
                      label={t('crystal.fx.lightPosX')}
                      min={0}
                      max={100}
                      step={1}
                      suffix="%"
                      value={Math.round(activeLight.x * 100)}
                      defaultValue={50}
                      onChange={(v) => updateLight(activeLight.id, { x: v / 100 })}
                    />
                    <CxSliderRow
                      label={t('crystal.fx.lightPosY')}
                      min={0}
                      max={100}
                      step={1}
                      suffix="%"
                      value={Math.round(activeLight.y * 100)}
                      defaultValue={50}
                      onChange={(v) => updateLight(activeLight.id, { y: v / 100 })}
                    />
                  </>
                ) : (
                  <div className="cx-fx-hint">{t('crystal.fx.relightHint')}</div>
                )}
              </>
            ) : null}
          </CxSubSection>

          <CxSubSection labelKey="adjustments.effects.fog">
            <CxSwitch
              checked={!!adjustments.fogEnabled}
              onChange={toggleFog}
              disabled={genBusy !== null && genBusy !== 'fog'}
              label={t('adjustments.effects.fog')}
            />
            {genBusy === 'fog' ? (
              <div className="cx-gen-busy">
                <Loader2 size={13} className="animate-spin" />
                <span className={aiDownloadStatus ? 'gen-status' : undefined}>
                  {/* D-FX-01：busy 文案统一引用共享键（原 editor.ai.generatingDepthMap 语义相同） */}
                  {aiDownloadStatus || t(FX_DEPTH_BUSY_KEY)}
                </span>
              </div>
            ) : adjustments.fogEnabled ? (
              <>
                <CxSliderRow
                  label={t('adjustments.effects.amount')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogAmount ?? 50)}
                  defaultValue={50}
                  onChange={(v) => applyPatch({ fogAmount: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.fogStart')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogStart ?? 0)}
                  defaultValue={0}
                  onChange={(v) => applyPatch({ fogStart: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.fogDensity')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogDensity ?? 50)}
                  defaultValue={50}
                  onChange={(v) => applyPatch({ fogDensity: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.fogHeight')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogHeight ?? 0)}
                  defaultValue={0}
                  onChange={(v) => applyPatch({ fogHeight: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.fogVariation')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogVariation ?? 25)}
                  defaultValue={25}
                  onChange={(v) => applyPatch({ fogVariation: v })}
                />
                <CxSliderRow
                  label={t('adjustments.effects.glow')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogGlow ?? 25)}
                  defaultValue={25}
                  onChange={(v) => applyPatch({ fogGlow: v })}
                />
                <CxSliderRow
                  label={t('adjustments.color.temperature')}
                  min={-100}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogTemperature ?? 0)}
                  defaultValue={0}
                  onChange={(v) => applyPatch({ fogTemperature: v })}
                />
                <CxSliderRow
                  label={t('adjustments.color.tint')}
                  min={-100}
                  max={100}
                  step={1}
                  value={Number(adjustments.fogTint ?? 0)}
                  defaultValue={0}
                  onChange={(v) => applyPatch({ fogTint: v })}
                />
              </>
            ) : null}
          </CxSubSection>
        </>
      )}

      <CxSubSection labelKey="crystal.fx.groupClarity">
        <CxSliderRow
          label={t('crystal.fx.dehaze')}
          min={-100}
          max={100}
          step={1}
          value={Number(adjustments.dehaze ?? 0)}
          defaultValue={0}
          onChange={(v) => applyPatch({ dehaze: v })}
        />
      </CxSubSection>

      {/* 蒙版局部化特效：容器 chip 行 + 逐容器 glow/halation/flare（与桌面
          Effects 创意组同一数据位与参数域，经蒙版影响度局部合成） */}
      <CxSubSection labelKey="crystal.fx.maskFx">
        {maskContainers.length === 0 ? (
          <div className="cx-fx-hint">{t('crystal.fx.maskFxEmpty')}</div>
        ) : (
          <>
            <div className="cx-tone-tabs mb-2" role="tablist" aria-label={t('crystal.fx.maskFx')}>
              {maskContainers.map((c) => (
                <button
                  key={String(c.id)}
                  role="tab"
                  aria-selected={String(c.id) === activeMaskFxId}
                  className={`cx-tone-tab${String(c.id) === activeMaskFxId ? ' active' : ''}`}
                  onClick={() => {
                    haptic(6);
                    setActiveMaskFxId(String(c.id) === activeMaskFxId ? null : String(c.id));
                  }}
                >
                  {maskFxDot(c) && <span className="cx-fx-dot" aria-hidden="true" />}
                  {c.name}
                </button>
              ))}
            </div>
            {activeMaskFx ? (
              <>
                <CxSliderRow
                  label={t('crystal.fx.glow')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(activeMaskFx.adjustments.glowAmount ?? 0)}
                  defaultValue={0}
                  onChange={(v) => updateMaskFx(String(activeMaskFx.id), { glowAmount: v })}
                />
                <CxSliderRow
                  label={t('crystal.fx.halation')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(activeMaskFx.adjustments.halationAmount ?? 0)}
                  defaultValue={0}
                  onChange={(v) => updateMaskFx(String(activeMaskFx.id), { halationAmount: v })}
                />
                <CxSliderRow
                  label={t('crystal.fx.flare')}
                  min={0}
                  max={100}
                  step={1}
                  value={Number(activeMaskFx.adjustments.flareAmount ?? 0)}
                  defaultValue={0}
                  onChange={(v) => updateMaskFx(String(activeMaskFx.id), { flareAmount: v })}
                />
                {maskFxDot(activeMaskFx) && (
                  <button className="cx-mask-remove" onClick={() => clearMaskFx(String(activeMaskFx.id))}>
                    <X size={11} />
                    {t('crystal.fx.maskFxClear')}
                  </button>
                )}
              </>
            ) : (
              <div className="cx-fx-hint">{t('crystal.fx.maskFxPick')}</div>
            )}
          </>
        )}
      </CxSubSection>

      {/* LUT 长按动作面板：应用 / 移除（用户 LUT 走确认删除，内置走保护提示） */}
      {lutSheet &&
        createPortal(
          <div className="cx-sheet-backdrop" onClick={() => setLutSheet(null)}>
            <div className="cx-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="cx-sheet-title">{lutSheet.name}</div>
              <button
                className="cx-sheet-row"
                style={lutSheet.path === adjustments.lutPath ? { color: 'var(--cx-accent)' } : undefined}
                onClick={() => {
                  if (lutSheet.path === adjustments.lutPath) clearLut();
                  else void handleLutSelect(lutSheet.path, lutSheet.isSceneReferred);
                  setLutSheet(null);
                }}
              >
                <Check size={15} />
                {t('crystal.presets.menuApply')}
              </button>
              <button
                className="cx-sheet-row cx-danger"
                onClick={() => {
                  haptic(6);
                  const entry = lutSheet;
                  setLutSheet(null);
                  if (entry.isBuiltIn) toast.info(t('crystal.fx.lutProtected'));
                  else setLutDeleteTarget(entry);
                }}
              >
                <Trash2 size={15} />
                {t('ui.lut.removeLut')}
              </button>
              <button className="cx-sheet-row cx-sheet-cancel" onClick={() => setLutSheet(null)}>
                {t('modals.confirm.cancel')}
              </button>
            </div>
          </div>,
          document.body,
        )}

      <ConfirmModal
        isOpen={lutDeleteTarget !== null}
        title={t('crystal.fx.lutDeleteTitle')}
        message={t('crystal.fx.lutDeleteMessage', { name: lutDeleteTarget?.name ?? '' })}
        confirmVariant="danger"
        onClose={() => setLutDeleteTarget(null)}
        onConfirm={() => {
          if (lutDeleteTarget) void handleLutRemove(lutDeleteTarget);
        }}
      />
    </PanelShell>
  );
}

/* ---------------------------- 路由容器 ----------------------------
 * 布局统一（以预设/滤镜/AI 工具面板为标准）：七个分类一律挂同一个
 * .cx-panel 容器——定高滚动卡片（clamp 216-268px）、统一内边距与卡片
 * 背景/边框、横屏左栏 grid 布局。此前人像/调色/构图/特效四面板为裸
 * fragment 直入 flex column，无定高无滚动无卡片视觉，与标准面板比例
 * 完全脱节（预览被挤压、内容贴边、横屏 grid-area 丢失）。 */
export default function CrystalCategoryPanel({ category }: { category: CrystalCategory }) {
  switch (category) {
    case 'presets':
      return (
        <div className="cx-panel">
          <CrystalPresetsPanel mode="presets" />
        </div>
      );
    case 'filter':
      return (
        <div className="cx-panel">
          <CrystalPresetsPanel mode="filter" />
        </div>
      );
    case 'ai':
      return (
        <div className="cx-panel">
          <CrystalAiToolsPanel />
        </div>
      );
    case 'tone':
      return (
        <div className="cx-panel">
          <TonePanel />
        </div>
      );
    case 'portrait':
      return (
        <div className="cx-panel">
          <PortraitPanel />
        </div>
      );
    case 'compose':
      return (
        <div className="cx-panel">
          <ComposePanel />
        </div>
      );
    case 'fx':
      return (
        <div className="cx-panel">
          <FxPanel />
        </div>
      );
    default:
      return null;
  }
}
