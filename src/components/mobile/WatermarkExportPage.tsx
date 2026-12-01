import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { BookmarkPlus, ChevronLeft, Heart, Images, Loader2, Star, Wand2, X } from 'lucide-react';
import { toast } from 'react-toastify';
import { useEditorStore } from '../../store/useEditorStore';
import { useProcessStore } from '../../store/useProcessStore';
import { useLibraryStore } from '../../store/useLibraryStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useShallow } from 'zustand/react/shallow';
import { BorderBasis, ExportSettings, Status, WatermarkAnchor } from '../ui/ExportImportProperties';
import { Invokes } from '../ui/AppProperties';
import {
  WATERMARK_TEMPLATES,
  WatermarkTemplate,
  CrystalWatermarkPrefs,
  CrystalExportFormat,
  haptic,
  summarizeExif,
  useWmPrefs,
  CxSwitch,
} from './crystalShared';
import { getOriginalAdjustments } from '../../hooks/useEditorActions';
import { pushExitLayer, removeExitLayer } from '../../utils/androidBackRegistry';

/* ---------------------------------------------------------------------------
 * Crystal 水印导出域（青绿主题，图4）。
 * 模板 → 真实导出参数映射：textWatermark（签名）+ border（相框）+
 * exif_frame（白底 EXIF 信息栏，后端增量；旧后端 serde 会忽略该字段）。
 * 导出调用与桌面 ExportPanel Android 单图路径同源（SAF/MediaStore 落盘）。
 * ------------------------------------------------------------------------- */

type CrystalExportSettings = ExportSettings & {
  /** 白底 EXIF 信息栏（Rust export_processing 增量字段；旧后端忽略） */
  exif_frame?: { enabled: boolean; brand: string; showExif: boolean } | null;
};

/* G18: 画质三档映射到真实 JPEG 质量 100/80/60。 */
const QUALITIES = [100, 80, 60];

/* P1-1: 导出格式全量放开（后端 encode_image_to_bytes 均已支持）。
 * ext=输出文件扩展名，backend=ExportImages 的 outputFormat。 */
const EXPORT_FORMATS: Array<{ id: CrystalExportFormat; label: string; ext: string; backend: string }> = [
  { id: 'jpeg', label: 'JPEG', ext: 'jpg', backend: 'jpg' },
  { id: 'png', label: 'PNG', ext: 'png', backend: 'png' },
  { id: 'webp', label: 'WebP', ext: 'webp', backend: 'webp' },
  { id: 'avif', label: 'AVIF', ext: 'avif', backend: 'avif' },
  { id: 'jxl', label: 'JXL', ext: 'jxl', backend: 'jxl' },
  { id: 'tiff', label: 'TIFF', ext: 'tiff', backend: 'tiff' },
  { id: 'dng', label: 'DNG', ext: 'dng', backend: 'dng' },
];
/** 无损格式：画质档不参与压缩（PNG/TIFF/线性 DNG） */
const LOSSLESS_FORMATS: CrystalExportFormat[] = ['png', 'tiff', 'dng'];

/* v2.1.27 高级输出：AI 放大仅支持这四种编码（后端 upscale_export_lanczos 编码分支）；
 * 广色域 ICC 仅 JPEG/PNG/TIFF 承载（encode_image_to_bytes space_capable）。 */
const UPSCALE_FORMATS: CrystalExportFormat[] = ['jpeg', 'png', 'webp', 'tiff'];
const WIDE_GAMUT_BACKENDS: string[] = ['jpg', 'png', 'tiff'];

/* 签名定制：锚点（null = 跟随模板）/ 不透明度 / 颜色档位 */
const ANCHOR_CHIPS: Array<{ value: string | null; key: string }> = [
  { value: null, key: 'crystal.export.anchorFollow' },
  { value: 'topLeft', key: 'export.watermark.anchors.topLeft' },
  { value: 'topCenter', key: 'export.watermark.anchors.topCenter' },
  { value: 'topRight', key: 'export.watermark.anchors.topRight' },
  { value: 'centerLeft', key: 'export.watermark.anchors.centerLeft' },
  { value: 'center', key: 'export.watermark.anchors.center' },
  { value: 'centerRight', key: 'export.watermark.anchors.centerRight' },
  { value: 'bottomLeft', key: 'export.watermark.anchors.bottomLeft' },
  { value: 'bottomCenter', key: 'export.watermark.anchors.bottomCenter' },
  { value: 'bottomRight', key: 'export.watermark.anchors.bottomRight' },
];
const OPACITY_CHIPS = [100, 85, 70, 50];
const COLOR_CHIPS = ['#FFFFFF', '#1A1A1A', '#C9A24B', '#6FD8D2'];
/* 高级输出档位 */
const RESIZE_MODES: Array<{ value: string; key: string }> = [
  { value: 'longEdge', key: 'export.resize.modes.longEdge' },
  { value: 'shortEdge', key: 'export.resize.modes.shortEdge' },
  { value: 'width', key: 'export.resize.modes.width' },
  { value: 'height', key: 'export.resize.modes.height' },
];
const COLOR_SPACES: Array<{ value: string; key: string }> = [
  { value: 'srgb', key: 'export.file.colorSpaceSrgb' },
  { value: 'display-p3', key: 'export.file.colorSpaceDisplayP3' },
  { value: 'prophoto-rgb', key: 'export.file.colorSpaceProPhoto' },
  { value: 'rec2020', key: 'export.file.colorSpaceRec2020' },
];
const DPI_CHIPS = [72, 150, 300];

/** 9 锚点 → 预览叠加定位（与 Rust watermark_anchor_position 同语义，margin = 短边 2.5%） */
function anchorOverlayStyle(anchor: string, margin: number): CSSProperties {
  switch (anchor) {
    case 'topLeft':
      return { top: margin, left: margin };
    case 'topCenter':
      return { top: margin, left: '50%', transform: 'translateX(-50%)' };
    case 'topRight':
      return { top: margin, right: margin };
    case 'centerLeft':
      return { top: '50%', left: margin, transform: 'translateY(-50%)' };
    case 'center':
      return { top: '50%', left: '50%', transform: 'translate(-50%, -50%)' };
    case 'centerRight':
      return { top: '50%', right: margin, transform: 'translateY(-50%)' };
    case 'bottomLeft':
      return { bottom: margin, left: margin };
    case 'bottomCenter':
      return { bottom: margin, left: '50%', transform: 'translateX(-50%)' };
    default:
      return { bottom: margin, right: margin };
  }
}

function TemplateDemo({ tpl }: { tpl: WatermarkTemplate }) {
  return (
    <span className="cx-tpl-demo relative">
      {tpl.frame && (
        <span
          className="absolute inset-[3px] rounded-[4px] pointer-events-none"
          style={{ border: '1.5px solid rgba(255,255,255,0.85)' }}
        />
      )}
      {tpl.exifBar && (
        <span className="block h-[14px] w-full bg-white flex items-center gap-1 px-1">
          <span className="rounded-[1px]" style={{ width: 8, height: 4, background: 'var(--cx-exif-brand)' }} />
          <span
            className="rounded-[1px]"
            style={{ width: 22, height: 3, background: 'var(--cx-exif-text)', opacity: 0.75 }}
          />
        </span>
      )}
      {tpl.signatureAnchor && (
        <span
          className="absolute rounded-full bg-white/80"
          style={{
            width: 4,
            height: 4,
            bottom: tpl.exifBar ? 18 : 5,
            right: tpl.signatureAnchor === 'bottomRight' ? 6 : tpl.signatureAnchor === 'bottomLeft' ? undefined : '50%',
            left: tpl.signatureAnchor === 'bottomLeft' ? 6 : undefined,
          }}
        />
      )}
    </span>
  );
}

export default function WatermarkExportPage({
  onBackToEdit,
  onBackToLibrary,
}: {
  onBackToEdit: () => void;
  onBackToLibrary: () => void;
}) {
  const { t } = useTranslation();
  const [prefs, updatePrefs] = useWmPrefs();
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(prefs.defaultTemplateId ?? 'pro');
  // E-5（v2.1.22 审计）：信息栏描边 / 导出格式 / 画质此前是纯内存态，重进导出页
  // 即丢——现随 CrystalWatermarkPrefs 持久化（settings.json + localStorage 镜像）。
  const [showInfoBarFrame, setShowInfoBarFrame] = useState(prefs.showInfoBarFrame ?? true);
  const [format, setFormat] = useState<CrystalExportFormat>(prefs.exportFormat ?? 'jpeg');
  const [quality, setQuality] = useState(prefs.exportQuality ?? 100);
  const [signatureDraft, setSignatureDraft] = useState(prefs.signature);
  // v2.1.27 高级输出/批量：导出范围（当前照片 / 当前文件夹）、AI 放大倍率
  const [scope, setScope] = useState<'current' | 'folder'>('current');
  const [upscaleFactor, setUpscaleFactor] = useState(0);
  // 数字输入草稿（缩放目标值 / 填充宽高比）：输入态即时回显，提交时校验落盘
  const [resizeValueDraft, setResizeValueDraft] = useState(String(prefs.exportResize?.value ?? 2048));
  const [padWidthDraft, setPadWidthDraft] = useState(String(prefs.exportPad?.ratioWidth ?? 3));
  const [padHeightDraft, setPadHeightDraft] = useState(String(prefs.exportPad?.ratioHeight ?? 2));

  const { finalPreviewUrl, originalPreview, adjustments } = useEditorStore(
    useShallow((s) => ({
      finalPreviewUrl: s.finalPreviewUrl,
      originalPreview: s.originalPreview?.url,
      adjustments: s.adjustments,
    })),
  );
  const selectedImage = useEditorStore((s) => s.selectedImage);
  const setExportState = useProcessStore((s) => s.setExportState);
  const exportState = useProcessStore((s) => s.exportState);
  // G5 断点续传：全局监听器在启动/导出结束后刷新未完成任务，页面内提供继续/放弃入口
  const unfinishedExportJob = useProcessStore((s) => s.unfinishedExportJob);
  // 批量导出范围：当前文件夹全部照片（含各自已保存的编辑参数）
  const folderPaths = useLibraryStore(useShallow((s) => s.imageList.map((img) => img.path)));

  const tpl = WATERMARK_TEMPLATES.find((w) => w.id === selectedTemplateId) ?? WATERMARK_TEMPLATES[0];
  const exif = useMemo(
    () => summarizeExif((selectedImage?.exif ?? null) as Record<string, unknown> | null),
    [selectedImage?.exif],
  );
  const exifParams = [exif.focal, exif.aperture, exif.shutter, exif.iso ? `ISO ${exif.iso}` : '']
    .filter(Boolean)
    .join(' ');
  const isExporting = [Status.Exporting, Status.Cancelling].includes(exportState.status);

  // v2.1.27 高级输出派生值
  const fmt = EXPORT_FORMATS.find((f) => f.id === format) ?? EXPORT_FORMATS[0];
  const isFolderScope = scope === 'folder' && folderPaths.length > 0;
  const resize = prefs.exportResize ?? null;
  const pad = prefs.exportPad ?? null;
  const resizeValid = !!resize && Number.isFinite(resize.value) && resize.value >= 64;
  const padValid =
    !!pad &&
    Number.isFinite(pad.ratioWidth) &&
    pad.ratioWidth > 0 &&
    Number.isFinite(pad.ratioHeight) &&
    pad.ratioHeight > 0;
  const colorSpace = prefs.exportColorSpace ?? 'srgb';
  // 广色域 ICC 仅 JPEG/PNG/TIFF 承载，其余格式后端自动回落 sRGB（与桌面同语义）
  const wideGamutSupported = WIDE_GAMUT_BACKENDS.includes(fmt.backend);
  const upscaleSupportedFormat = UPSCALE_FORMATS.includes(format);
  const upscaleFormat = upscaleSupportedFormat ? fmt.backend : 'jpeg';
  const effectiveAnchor = prefs.signatureAnchor ?? tpl.signatureAnchor ?? 'bottomRight';
  const signatureOpacity = prefs.signatureOpacity ?? 85;
  const signatureColor = prefs.signatureColor ?? '#FFFFFF';

  // F12: 测量预览图实际显示区域（object-fit contain 时元素盒与图像区可能不一致），
  // 用于签名叠加的字号（fontScale 为图像高度百分比，与 Rust font_size 语义一致）
  // 与锚点边距（Rust 为短边 2.5%）。
  const previewImgRef = useRef<HTMLImageElement | null>(null);
  const [imgRect, setImgRect] = useState<{ left: number; top: number; w: number; h: number } | null>(null);
  useEffect(() => {
    const el = previewImgRef.current;
    if (!el) {
      setImgRect(null);
      return;
    }
    const measure = () => {
      const nw = el.naturalWidth;
      const nh = el.naturalHeight;
      const ew = el.clientWidth;
      const eh = el.clientHeight;
      if (!nw || !nh || !ew || !eh) {
        setImgRect(null);
        return;
      }
      const scale = Math.min(ew / nw, eh / nh);
      const w = nw * scale;
      const h = nh * scale;
      setImgRect({ left: (ew - w) / 2, top: (eh - h) / 2, w, h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener('load', measure);
    return () => {
      ro.disconnect();
      el.removeEventListener('load', measure);
    };
  }, [finalPreviewUrl]);

  // F9: 导出成功全局 toast —— 仅对「非 Success → Success」的状态迁移弹一次；
  // 重挂载时（如成功后 5 秒窗口内重进导出页，store 仍滞留 Success）不会误判为新成功。
  // LUT 导出落 Downloads 而非相册：发起时置 lutPendingRef，成功后改弹 LUT 专属文案。
  const prevExportStatusRef = useRef<Status | null>(null);
  const lutPendingRef = useRef(false);
  useEffect(() => {
    const prev = prevExportStatusRef.current;
    prevExportStatusRef.current = exportState.status;
    if (exportState.status === Status.Success && prev !== null && prev !== Status.Success) {
      haptic([10, 40, 10]);
      if (lutPendingRef.current) {
        lutPendingRef.current = false;
        toast.success(t('crystal.export.lutDone'));
      } else {
        toast.success(t('crystal.export.done'));
      }
    }
  }, [exportState.status, t]);

  // 审计自检（导出闭环）：页面内返回胶囊在导出中已禁用，但 Android 硬件/
  // 手势系统返回不走胶囊——注册退出层消费返回事件并提示导出进行中，
  // 防止中途离开丢失进度反馈（与胶囊禁用同一产品策略）。导出结束
  // （完成/取消/失败）自动注销，恢复正常返回行为。
  useEffect(() => {
    if (!isExporting) return;
    const handler = () => toast.info(t('crystal.export.exporting'));
    pushExitLayer(handler);
    return () => removeExitLayer(handler);
  }, [isExporting, t]);

  // OC-2: 按住预览图对照原图（松开恢复效果图）。
  // 审计修复：此前仅翻本地 holdOriginal，而 originalPreview 在移动端恒为 null
  // （renderOriginal 依赖 compareView!=='off'），按住时徽章变「原图」但画面仍是
  // 效果图。现与底栏原图键同机制：按住写 previewOverride=getOriginalAdjustments，
  // 主管线把原图参数渲染进 finalPreviewUrl；松手清除并恢复效果图渲染。
  const [holdOriginal, setHoldOriginal] = useState(false);
  const setEditor = useEditorStore((s) => s.setEditor);

  const startHoldOriginal = () => {
    if (!finalPreviewUrl) return;
    setHoldOriginal(true);
    setEditor({
      showOriginal: true,
      previewOverride: getOriginalAdjustments(useEditorStore.getState().adjustments),
    });
  };
  const endHoldOriginal = () => {
    if (!holdOriginal) return;
    setHoldOriginal(false);
    setEditor({ showOriginal: false, previewOverride: null });
  };
  // 卸载兜底：防止多点触控切换流程导致 store 残留 previewOverride
  useEffect(
    () => () => {
      useEditorStore.getState().setEditor({ showOriginal: false, previewOverride: null });
    },
    [],
  );

  // v2.1.27 模板元操作真实化：选中模板时若存在「保存模板」配置快照则整体恢复
  // （签名/字体/字号/锚点/透明度/颜色/信息栏开关），收藏标记在模板卡上显示心形徽章。
  const handleSelectTemplate = (id: string) => {
    setSelectedTemplateId(id);
    const snap = prefs.templateSnapshots?.[id];
    if (snap) {
      if (typeof snap.signature === 'string') setSignatureDraft(snap.signature);
      if (typeof snap.showInfoBarFrame === 'boolean') setShowInfoBarFrame(snap.showInfoBarFrame);
      updatePrefs(snap);
    }
  };

  // 「保存模板」：把当前水印配置快照到所选模板（仅水印维度，不含格式/画质等全局项）
  const handleSaveTemplate = () => {
    const snapshot: Partial<CrystalWatermarkPrefs> = {
      signature: signatureText,
      fontFamily: prefs.fontFamily,
      fontScale: prefs.fontScale,
      signatureAnchor: prefs.signatureAnchor ?? null,
      signatureOpacity,
      signatureColor,
      showInfoBarFrame,
    };
    updatePrefs({
      templateSnapshots: { ...(prefs.templateSnapshots ?? {}), [tpl.id]: snapshot },
      savedTemplateId: tpl.id,
    });
    toast.success(t('crystal.export.templateSaved'));
  };

  const signatureText = (signatureDraft || prefs.signature).trim();
  const sigMargin = imgRect ? Math.round(0.025 * Math.min(imgRect.w, imgRect.h)) : 8;

  // E-4（v2.1.22 审计）：签名/后缀输入此前每个按键都同步写偏好（localStorage，
  // 现为 settings.json 落盘），长文本输入会造成密集 IPC/序列化，低端机输入卡顿。
  // 改为：输入态即时回显，落盘防抖 400ms，卸载时冲刷最后值。
  const pendingPrefsRef = useRef<Partial<CrystalWatermarkPrefs> | null>(null);
  const prefsSaveTimerRef = useRef<number | null>(null);
  const flushPendingPrefs = useCallback(() => {
    if (prefsSaveTimerRef.current !== null) {
      window.clearTimeout(prefsSaveTimerRef.current);
      prefsSaveTimerRef.current = null;
    }
    if (pendingPrefsRef.current) {
      updatePrefs(pendingPrefsRef.current);
      pendingPrefsRef.current = null;
    }
  }, [updatePrefs]);
  useEffect(
    () => () => {
      if (prefsSaveTimerRef.current !== null) window.clearTimeout(prefsSaveTimerRef.current);
      if (pendingPrefsRef.current) {
        const { appSettings, handleSettingsChange } = useSettingsStore.getState();
        if (appSettings && handleSettingsChange) {
          // 卸载冲刷：直接走 settings 管线，避免闭包里的 updatePrefs 已失效
          const next = { ...appSettings.crystalWatermarkPrefs, ...pendingPrefsRef.current } as Record<string, unknown>;
          void handleSettingsChange({ ...appSettings, crystalWatermarkPrefs: next }).catch(() => {});
        }
      }
    },
    // 仅卸载时执行
    [],
  );
  const queuePrefsWrite = useCallback(
    (patch: Partial<CrystalWatermarkPrefs>) => {
      pendingPrefsRef.current = { ...(pendingPrefsRef.current ?? {}), ...patch };
      if (prefsSaveTimerRef.current !== null) window.clearTimeout(prefsSaveTimerRef.current);
      prefsSaveTimerRef.current = window.setTimeout(flushPendingPrefs, 400);
    },
    [flushPendingPrefs],
  );

  const commitSignature = (value: string) => {
    setSignatureDraft(value);
    queuePrefsWrite({ signature: value });
  };
  // 后缀输入为受控（value=prefs.filenameSuffix），同样需要本地草稿即时回显，
  // 落盘走 400ms 防抖（与签名同一队列）。
  const [suffixDraft, setSuffixDraft] = useState(prefs.filenameSuffix);
  const commitSuffix = (value: string) => {
    setSuffixDraft(value);
    queuePrefsWrite({ filenameSuffix: value });
  };

  // E-2（v2.1.22 审计）：成功/失败/取消横幅只在「本次挂载内发起过导出」时显示。
  // store 的结果状态会跨页面滞留（导出成功后回编辑域再进导出页，旧实现仍显示
  // "已完成"），与用户当下状态矛盾。
  const didExportThisMountRef = useRef(false);

  /** 组装导出参数：模板映射 + v2.1.27 高级输出（缩放/填充/色彩空间/DPI/位深/元数据/蒙版） */
  const buildExportSettings = (): CrystalExportSettings => {
    const signature = (signatureDraft || prefs.signature).trim();
    return {
      filenameTemplate: `{original_filename}${(suffixDraft || prefs.filenameSuffix || '_crystal').replace(/[\\/:*?"<>|]/g, '')}`,
      jpegQuality: quality,
      tiffBitDepth: prefs.exportTiffBitDepth ?? 16,
      keepMetadata: prefs.keepMetadata ?? true,
      preserveTimestamps: false,
      preserveFolders: false,
      destinationType: 'customFolder',
      subfolder: '',
      resize:
        resizeValid && resize
          ? { mode: resize.mode, value: Math.round(resize.value), dontEnlarge: resize.dontEnlarge }
          : null,
      pad: padValid && pad ? { ratioWidth: pad.ratioWidth, ratioHeight: pad.ratioHeight, color: pad.color } : null,
      stripGps: prefs.stripGps ?? true,
      exportMasks: prefs.exportMasks ?? false,
      colorSpace,
      watermark: null,
      border:
        showInfoBarFrame && tpl.frame
          ? { basis: BorderBasis.LongEdge, horizontalPercent: 2.5, verticalPercent: 5, color: '#FFFFFF' }
          : null,
      textWatermark:
        tpl.signatureAnchor && signature
          ? {
              content: signature,
              anchor: effectiveAnchor as WatermarkAnchor,
              fontSize: prefs.fontScale,
              opacity: signatureOpacity,
              color: signatureColor,
              fontFamily: prefs.fontFamily,
            }
          : null,
      exif_frame: showInfoBarFrame && tpl.exifBar ? { enabled: true, brand: tpl.brand, showExif: true } : null,
      dpi: prefs.exportDpi ?? 300,
    };
  };

  /** E-1（v2.1.22 审计）：content:// URI 经系统解析真实显示名再取词干，防乱码文件名 */
  const resolveStem = async (path: string): Promise<string> => {
    let originalFilename = path.split(/[\\/]/).pop() || '';
    if (path.startsWith('content://')) {
      try {
        originalFilename =
          (await invoke<string>('resolve_android_content_uri_name', { uriStr: path })) || originalFilename;
      } catch (e) {
        console.warn('[crystal] resolve content uri display name failed, fallback to uri tail:', e);
      }
    }
    return originalFilename.substring(0, originalFilename.lastIndexOf('.')) || originalFilename;
  };

  const startExportState = (total = 1) => {
    didExportThisMountRef.current = true;
    setExportState({
      destination: null,
      errorMessage: '',
      progress: { current: 0, total },
      status: Status.Exporting,
    });
  };

  const failExportState = (error: unknown) => {
    setExportState({
      errorMessage: typeof error === 'string' ? error : t('export.status.failed'),
      status: Status.Error,
    });
    toast.error(t('export.status.failed'));
  };

  // AI 放大导出：走后端专用 Lanczos 管线（Android 经 MediaStore 落相册，与桌面单图路径一致）。
  // 仅单图可用；格式限制为 JPEG/PNG/WebP/TIFF（其余格式按 JPEG 编码）。
  const handleUpscaleExport = async () => {
    if (!selectedImage || isExporting) return;
    const suffix = (suffixDraft || prefs.filenameSuffix || '_crystal').replace(/[\\/:*?"<>|]/g, '');
    const stem = await resolveStem(selectedImage.path);
    const outputFileName = `${stem}${suffix}_${upscaleFactor}x.${upscaleFormat === 'jpg' ? 'jpg' : upscaleFormat}`;
    try {
      startExportState();
      await invoke(Invokes.UpscaleExportLanczos, {
        imagePath: selectedImage.path,
        jsAdjustments: adjustments || {},
        scaleFactor: upscaleFactor,
        outputPath: outputFileName,
        fileFormat: upscaleFormat,
        jpegQuality: quality,
      });
      setExportState({
        destination: outputFileName,
        errorMessage: '',
        progress: { current: 1, total: 1 },
        status: Status.Success,
      });
    } catch (error) {
      failExportState(error);
    }
  };

  // LUT 导出：同一 ExportImages 命令，outputFormat='cube' 触发后端 LUT 分支
  // （Android 落 Download/Crystal，桌面落所选目录）。成功 toast 由 F9 经 lutPendingRef 区分。
  const handleLutExport = async () => {
    if (!selectedImage || isExporting) return;
    const suffix = (suffixDraft || prefs.filenameSuffix || '_crystal').replace(/[\\/:*?"<>|]/g, '');
    const stem = await resolveStem(selectedImage.path);
    try {
      lutPendingRef.current = true;
      startExportState();
      await invoke(Invokes.ExportImages, {
        paths: [selectedImage.path],
        outputFolderOrFile: `${stem}${suffix}.cube`,
        isExplicitFilePath: true,
        baseOriginFolders: useLibraryStore.getState().rootPaths,
        exportSettings: buildExportSettings(),
        outputFormat: 'cube',
        currentEditPath: selectedImage.path,
        currentEditAdjustments: adjustments || null,
      });
    } catch (error) {
      lutPendingRef.current = false;
      failExportState(error);
    }
  };

  // G5 断点续传：仅重跑上次任务 pending/failed 项（设置沿用 journal 存档）
  const handleResumeExport = async () => {
    if (!unfinishedExportJob || isExporting) return;
    const remaining = unfinishedExportJob.pendingCount + unfinishedExportJob.failedCount;
    didExportThisMountRef.current = true;
    setExportState({
      destination: null,
      errorMessage: '',
      progress: { current: 0, total: remaining },
      status: Status.Exporting,
    });
    try {
      await invoke(Invokes.ResumeExportJob, { jobId: unfinishedExportJob.jobId });
    } catch (error) {
      failExportState(error);
    }
  };

  const handleDiscardExportJob = async () => {
    if (!unfinishedExportJob) return;
    try {
      await invoke(Invokes.DiscardExportJob, { jobId: unfinishedExportJob.jobId });
    } catch (error) {
      console.error('Failed to discard export job:', error);
    }
    useProcessStore.getState().setProcess({ unfinishedExportJob: null });
  };

  const handleExport = async () => {
    if (!selectedImage || isExporting) return;
    flushPendingPrefs();

    // AI 放大：专用管线（仅当前照片）
    if (upscaleFactor > 0 && !isFolderScope) {
      await handleUpscaleExport();
      return;
    }

    const exportSettings = buildExportSettings();
    const suffix = (suffixDraft || prefs.filenameSuffix || '_crystal').replace(/[\\/:*?"<>|]/g, '');
    // 批量（文件夹）：paths=当前文件夹全部照片，逐张按各自 sidecar 编辑参数导出；
    // 当前编辑图以实时 adjustments 覆盖。outputFolderOrFile 置空 + 非显式路径，
    // Android 端逐张按文件名落相册（MediaStore 重名自动去重）。
    const isBatch = isFolderScope;
    const stem = isBatch ? '' : await resolveStem(selectedImage.path);
    const outputFileName = isBatch ? '' : `${stem}${suffix}.${fmt.ext}`;

    try {
      startExportState(isBatch ? folderPaths.length : 1);
      await invoke(Invokes.ExportImages, {
        paths: isBatch ? folderPaths : [selectedImage.path],
        outputFolderOrFile: outputFileName,
        isExplicitFilePath: !isBatch,
        baseOriginFolders: useLibraryStore.getState().rootPaths,
        exportSettings,
        outputFormat: fmt.backend,
        currentEditPath: selectedImage.path,
        currentEditAdjustments: adjustments || null,
      });
    } catch (error) {
      failExportState(error);
    }
  };

  return (
    <div className="cx-app" data-flow="export">
      <div className="cx-back-capsules">
        {/* UX：导出进行中禁用返回，避免离开导出页丢失进度反馈（进度条在页内） */}
        <button className="cx-back-capsule" onClick={onBackToEdit} disabled={isExporting}>
          <ChevronLeft size={15} />
          {t('crystal.export.backToEdit')}
        </button>
        <button className="cx-back-capsule" onClick={onBackToLibrary} disabled={isExporting}>
          <Images size={15} />
          {t('crystal.export.backToLibrary')}
        </button>
      </div>

      <div className="cx-export-body">
        {/* 预览 + 徽章 + EXIF 白条 */}
        <div className="cx-export-card mt-1">
          <div
            className="cx-frame-preview"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              startHoldOriginal();
            }}
            onPointerUp={endHoldOriginal}
            onPointerLeave={endHoldOriginal}
            onPointerCancel={endHoldOriginal}
          >
            {finalPreviewUrl ? (
              <img
                ref={previewImgRef}
                src={holdOriginal ? (originalPreview ?? finalPreviewUrl) : finalPreviewUrl}
                alt={t('crystal.previewAlt')}
                draggable={false}
              />
            ) : (
              <div
                className="h-[38vh] w-full flex items-center justify-center text-xs"
                style={{ color: 'var(--cx-faint)' }}
              >
                {t('crystal.previewRendering')}
              </div>
            )}
            <span className="cx-preview-badge" style={{ top: 10, left: 10 }}>
              <span className="cx-dot" />
              {holdOriginal ? t('crystal.originalBadge') : t('crystal.export.livePreview')}
            </span>
            {/* E-3（v2.1.22 审计）：已删除旧「叠加原图对照层」——移动端
                originalPreview 恒为 null（该层永不渲染的死代码），且若未来开启
                renderOriginal 会与主管线原图渲染形成双图同显、内存翻倍。
                按住对照由主管线 previewOverride 机制独立完成。 */}
            <span className="cx-preview-badge" style={{ top: 10, right: 10 }}>
              {t(tpl.nameKey)}
            </span>
            {/* F12: 签名实时叠加（与 Rust 绘制次序一致：信息栏 DOM 在后、覆盖底部签名）。
                v2.1.27：锚点/透明度/颜色随偏好放开，叠加与后端烧录同参数。 */}
            {tpl.signatureAnchor && signatureText && imgRect && !holdOriginal && (
              <span
                className="cx-wm-signature"
                style={{
                  left: imgRect.left,
                  top: imgRect.top,
                  width: imgRect.w,
                  height: imgRect.h,
                  fontSize: Math.max(9, (prefs.fontScale / 100) * imgRect.h),
                  opacity: signatureOpacity / 100,
                }}
              >
                <span style={{ ...anchorOverlayStyle(effectiveAnchor, sigMargin), color: signatureColor }}>
                  {signatureText}
                </span>
              </span>
            )}
            {showInfoBarFrame && tpl.exifBar && !holdOriginal && (
              <div className="cx-exif-bar" style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
                <span className="truncate">{exif.camera || exif.taken || t('crystal.export.noExif')}</span>
                <span className="cx-exif-sep" />
                <span className="cx-exif-brand">{tpl.brand}</span>
                {exifParams && (
                  <>
                    <span className="cx-exif-sep" />
                    <span className="truncate">{exifParams}</span>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="cx-frame-switch-row">
            <span>
              <span className="cx-frame-label block">{t('crystal.export.infoFrameLabel')}</span>
              <span className="cx-frame-hint block">{t('crystal.export.infoFrameHint')}</span>
            </span>
            <CxSwitch
              checked={showInfoBarFrame}
              onChange={(v) => {
                // E-5：随偏好持久化
                setShowInfoBarFrame(v);
                queuePrefsWrite({ showInfoBarFrame: v });
              }}
              label={t('crystal.export.infoFrameLabel')}
              labelHidden
            />
          </div>
        </div>

        {/* 模板横滑 */}
        <div className="cx-export-section">
          <div className="cx-export-label">{t('crystal.export.templates')}</div>
          <div className="cx-hstrip">
            {WATERMARK_TEMPLATES.map((w) => (
              <button
                key={w.id}
                className={`cx-template-card ${selectedTemplateId === w.id ? 'is-active' : ''}`}
                style={{ position: 'relative' }}
                onClick={() => handleSelectTemplate(w.id)}
              >
                {/* 收藏徽章：收藏的模板在卡上常驻心形标记 */}
                {prefs.favoriteTemplateId === w.id && (
                  <span className="absolute top-1 right-1" style={{ color: 'var(--cx-danger, #e5484d)' }}>
                    <Heart size={10} fill="currentColor" />
                  </span>
                )}
                <TemplateDemo tpl={w} />
                <span className="cx-tpl-name">{t(w.nameKey)}</span>
                <span className="cx-tpl-sub">{t(w.subKey)}</span>
              </button>
            ))}
          </div>
          <div className="cx-tpl-meta-row mt-2">
            <button
              className={`cx-tpl-meta-btn ${prefs.favoriteTemplateId === tpl.id ? 'is-on' : ''}`}
              onClick={() => updatePrefs({ favoriteTemplateId: prefs.favoriteTemplateId === tpl.id ? null : tpl.id })}
            >
              <Heart size={12} />
              {t('crystal.export.favorite')}
            </button>
            <button
              className={`cx-tpl-meta-btn ${prefs.defaultTemplateId === tpl.id ? 'is-on' : ''}`}
              onClick={() => updatePrefs({ defaultTemplateId: tpl.id })}
            >
              <Star size={12} />
              {t('crystal.export.setDefault')}
            </button>
            <button
              className={`cx-tpl-meta-btn ${prefs.savedTemplateId === tpl.id ? 'is-on' : ''}`}
              onClick={handleSaveTemplate}
            >
              <BookmarkPlus size={12} />
              {t('crystal.export.saveTemplate')}
            </button>
          </div>
        </div>

        {/* 签名 + 字体 */}
        <div className="cx-export-section">
          <div className="cx-export-label">{t('crystal.export.signature')}</div>
          <div className="cx-export-card">
            <input
              className="cx-input"
              value={signatureDraft}
              onChange={(e) => commitSignature(e.target.value)}
              placeholder={t('crystal.export.signaturePlaceholder')}
              maxLength={40}
            />
          </div>
          <div className="mt-3">
            <div className="cx-export-label">{t('crystal.export.fontFamily')}</div>
            <div className="cx-seg">
              <button
                className={prefs.fontFamily === 'system' ? '' : 'is-active'}
                onClick={() => updatePrefs({ fontFamily: 'builtin' })}
              >
                {t('crystal.export.fontBuiltin')}
              </button>
              <button
                className={prefs.fontFamily === 'system' ? 'is-active' : ''}
                onClick={() => updatePrefs({ fontFamily: 'system' })}
              >
                {t('crystal.export.fontSystem')}
              </button>
            </div>
          </div>
          <div className="mt-3">
            <div className="cx-export-label">{t('crystal.export.fontScale')}</div>
            <div className="cx-quality-row">
              {[3, 4, 6, 8].map((v) => (
                <button
                  key={v}
                  className={`cx-quality-btn ${prefs.fontScale === v ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ fontScale: v })}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          {/* v2.1.27 签名定制放开：锚点（跟模板/9 宫格锚点）/ 不透明度 / 颜色，随偏好持久化 */}
          <div className="mt-3">
            <div className="cx-export-label">{t('crystal.export.signatureAnchor')}</div>
            <div className="cx-seg" style={{ flexWrap: 'wrap' }}>
              {ANCHOR_CHIPS.map(({ value, key }) => (
                <button
                  key={key}
                  className={(prefs.signatureAnchor ?? null) === value ? 'is-active' : ''}
                  onClick={() => updatePrefs({ signatureAnchor: value })}
                >
                  {t(key as never)}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3">
            <div className="cx-export-label">{t('export.watermark.opacity')}</div>
            <div className="cx-quality-row">
              {OPACITY_CHIPS.map((v) => (
                <button
                  key={v}
                  className={`cx-quality-btn ${signatureOpacity === v ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ signatureOpacity: v })}
                >
                  {v}%
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3">
            <div className="cx-export-label">{t('export.watermark.color')}</div>
            <div className="cx-quality-row">
              {COLOR_CHIPS.map((c) => (
                <button
                  key={c}
                  className={`cx-quality-btn ${signatureColor === c ? 'is-active' : ''}`}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                  onClick={() => updatePrefs({ signatureColor: c })}
                  aria-label={`${t('export.watermark.color')} ${c}`}
                >
                  <span
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 999,
                      background: c,
                      border: '1px solid rgba(255,255,255,0.35)',
                    }}
                  />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 格式 + 画质 */}
        <div className="cx-export-section">
          <div className="cx-export-label">{t('crystal.export.format')}</div>
          {/* P1-1: 七种格式全量放开；cx-seg 换行避免窄屏溢出 */}
          <div className="cx-seg" style={{ flexWrap: 'wrap' }}>
            {EXPORT_FORMATS.map((f) => (
              <button
                key={f.id}
                className={format === f.id ? 'is-active' : ''}
                onClick={() => {
                  setFormat(f.id);
                  queuePrefsWrite({ exportFormat: f.id });
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="mt-2">
            <div className="cx-export-label">{t('crystal.export.filenameSuffix')}</div>
            <input
              className="cx-input mt-1"
              value={suffixDraft}
              onChange={(e) => commitSuffix(e.target.value)}
              onBlur={flushPendingPrefs}
              placeholder="_crystal"
              maxLength={24}
              aria-label={t('crystal.export.filenameSuffix')}
            />
          </div>
        </div>
        <div className="cx-export-section">
          <div className="cx-export-label">{t('crystal.export.quality')}</div>
          {/* FD-6: 无损格式画质档不参与压缩 —— 视觉降禁用 + 说明 */}
          <div className={`cx-quality-row ${LOSSLESS_FORMATS.includes(format) ? 'is-disabled' : ''}`}>
            {QUALITIES.map((q) => (
              <button
                key={q}
                className={`cx-quality-btn ${quality === q ? 'is-active' : ''}`}
                onClick={() => {
                  // E-5：画质随偏好持久化
                  setQuality(q);
                  queuePrefsWrite({ exportQuality: q });
                }}
                aria-disabled={LOSSLESS_FORMATS.includes(format)}
              >
                {q}
              </button>
            ))}
          </div>
          {LOSSLESS_FORMATS.includes(format) && (
            <div className="cx-frame-hint mt-1">{t('crystal.export.pngLossless')}</div>
          )}
        </div>

        {/* v2.1.27 图像大小：尺寸缩放 / 填充至宽高比 / AI 放大（桌面 ExportPanel 同语义） */}
        <div className="cx-export-section">
          <div className="cx-export-label">{t('export.sections.imageSizing')}</div>
          <div className="cx-export-card">
            <CxSwitch
              checked={!!resize}
              onChange={(v) =>
                updatePrefs({
                  exportResize: v
                    ? {
                        mode: resize?.mode ?? 'longEdge',
                        value: resize?.value ?? 2048,
                        dontEnlarge: resize?.dontEnlarge ?? true,
                      }
                    : null,
                })
              }
              label={t('export.resize.resizeToFit')}
              hint={t('export.resize.pixels')}
            />
            {resize && (
              <>
                <div className="cx-seg mt-2" style={{ flexWrap: 'wrap' }}>
                  {RESIZE_MODES.map(({ value, key }) => (
                    <button
                      key={value}
                      className={resize.mode === value ? 'is-active' : ''}
                      onClick={() => updatePrefs({ exportResize: { ...resize, mode: value } })}
                    >
                      {t(key as never)}
                    </button>
                  ))}
                </div>
                <input
                  className="cx-input mt-2"
                  type="number"
                  inputMode="numeric"
                  min={64}
                  max={15300}
                  value={resizeValueDraft}
                  onChange={(e) => {
                    setResizeValueDraft(e.target.value);
                    const parsed = Number(e.target.value);
                    if (Number.isFinite(parsed) && parsed >= 64) {
                      updatePrefs({ exportResize: { ...resize, value: Math.min(parsed, 15300) } });
                    }
                  }}
                  aria-label={t('export.resize.resizeToFit')}
                />
                <div className="mt-2">
                  <CxSwitch
                    checked={resize.dontEnlarge}
                    onChange={(v) => updatePrefs({ exportResize: { ...resize, dontEnlarge: v } })}
                    label={t('export.resize.dontEnlarge')}
                  />
                </div>
              </>
            )}
          </div>
          <div className="cx-export-card mt-2">
            <CxSwitch
              checked={!!pad}
              onChange={(v) =>
                updatePrefs({
                  exportPad: v
                    ? {
                        ratioWidth: pad?.ratioWidth ?? 3,
                        ratioHeight: pad?.ratioHeight ?? 2,
                        color: pad?.color ?? '#FFFFFF',
                      }
                    : null,
                })
              }
              label={t('export.pad.padToAspectRatio')}
            />
            {pad && (
              <>
                <div className="cx-quality-row mt-2">
                  <input
                    className="cx-input"
                    type="number"
                    inputMode="decimal"
                    step="0.5"
                    min={0.1}
                    value={padWidthDraft}
                    onChange={(e) => {
                      setPadWidthDraft(e.target.value);
                      const parsed = Number(e.target.value);
                      if (Number.isFinite(parsed) && parsed > 0) {
                        updatePrefs({ exportPad: { ...pad, ratioWidth: parsed } });
                      }
                    }}
                    aria-label={t('export.pad.ratioWidth')}
                  />
                  <input
                    className="cx-input"
                    type="number"
                    inputMode="decimal"
                    step="0.5"
                    min={0.1}
                    value={padHeightDraft}
                    onChange={(e) => {
                      setPadHeightDraft(e.target.value);
                      const parsed = Number(e.target.value);
                      if (Number.isFinite(parsed) && parsed > 0) {
                        updatePrefs({ exportPad: { ...pad, ratioHeight: parsed } });
                      }
                    }}
                    aria-label={t('export.pad.ratioHeight')}
                  />
                </div>
                <div className="cx-frame-hint mt-1">{t('export.pad.backgroundColor')}</div>
                <div className="cx-quality-row mt-1">
                  {['#FFFFFF', '#000000'].map((c) => (
                    <button
                      key={c}
                      className={`cx-quality-btn ${pad.color === c ? 'is-active' : ''}`}
                      onClick={() => updatePrefs({ exportPad: { ...pad, color: c } })}
                      aria-label={`${t('export.pad.backgroundColor')} ${c}`}
                    >
                      {c === '#FFFFFF' ? t('crystal.export.padWhite') : t('crystal.export.padBlack')}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="cx-export-card mt-2">
            <div className="cx-export-label">{t('export.aiUpscale.label')}</div>
            <div className={`cx-quality-row mt-1 ${isFolderScope ? 'is-disabled' : ''}`}>
              {[0, 2, 4].map((v) => (
                <button
                  key={v}
                  className={`cx-quality-btn ${upscaleFactor === v ? 'is-active' : ''}`}
                  onClick={() => setUpscaleFactor(v)}
                  disabled={isFolderScope}
                  aria-disabled={isFolderScope}
                >
                  {v === 0 ? t('export.aiUpscale.off') : `${v}×`}
                </button>
              ))}
            </div>
            {upscaleFactor > 0 && (
              <div className="cx-frame-hint mt-1">
                {t('export.aiUpscale.hint', { factor: upscaleFactor })}
                {!upscaleSupportedFormat && ` ${t('crystal.export.upscaleFormatHint')}`}
              </div>
            )}
          </div>
        </div>

        {/* v2.1.27 高级：色彩空间 / DPI / TIFF 位深 / 元数据 / 蒙版导出 / LUT */}
        <div className="cx-export-section">
          <div className="cx-export-label">{t('export.sections.advanced')}</div>
          <div className="cx-export-card">
            <div className="cx-export-label">{t('export.file.colorSpace')}</div>
            <div className="cx-seg mt-1" style={{ flexWrap: 'wrap' }}>
              {COLOR_SPACES.map(({ value, key }) => (
                <button
                  key={value}
                  className={colorSpace === value ? 'is-active' : ''}
                  onClick={() => updatePrefs({ exportColorSpace: value })}
                >
                  {t(key as never)}
                </button>
              ))}
            </div>
            {colorSpace !== 'srgb' && !wideGamutSupported && (
              <div className="cx-frame-hint mt-1">{t('crystal.export.wideGamutHint', { format: fmt.label })}</div>
            )}
            <div className="cx-export-label mt-3">{t('export.file.dpi')}</div>
            <div className="cx-quality-row mt-1">
              {DPI_CHIPS.map((v) => (
                <button
                  key={v}
                  className={`cx-quality-btn ${(prefs.exportDpi ?? 300) === v ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ exportDpi: v })}
                >
                  {v}
                </button>
              ))}
            </div>
            {format === 'tiff' && (
              <>
                <div className="cx-export-label mt-3">{t('export.file.tiffBitDepth')}</div>
                <div className="cx-quality-row mt-1">
                  {[8, 16].map((v) => (
                    <button
                      key={v}
                      className={`cx-quality-btn ${(prefs.exportTiffBitDepth ?? 16) === v ? 'is-active' : ''}`}
                      onClick={() => updatePrefs({ exportTiffBitDepth: v as 8 | 16 })}
                    >
                      {v === 8 ? t('export.file.tiffBitDepth8') : t('export.file.tiffBitDepth16')}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="cx-export-card mt-2">
            <CxSwitch
              checked={prefs.keepMetadata ?? true}
              onChange={(v) => updatePrefs({ keepMetadata: v })}
              label={t('export.metadata.saveWithMetadata')}
            />
            <div className="mt-2">
              <CxSwitch
                checked={prefs.stripGps ?? true}
                onChange={(v) => updatePrefs({ stripGps: v })}
                label={t('export.metadata.removeGps')}
              />
            </div>
            <div className="mt-2">
              <CxSwitch
                checked={prefs.exportMasks ?? false}
                onChange={(v) => updatePrefs({ exportMasks: v })}
                label={t('export.advanced.exportMasks')}
                hint={t('crystal.export.masksHint')}
              />
            </div>
          </div>
          <button
            className="cx-mask-remove"
            style={{ display: 'flex', margin: '10px auto 0' }}
            onClick={() => {
              haptic(8);
              void handleLutExport();
            }}
            disabled={isExporting}
          >
            <Wand2 size={11} />
            {t('crystal.export.lutCta')}
          </button>
        </div>

        {/* v2.1.27 导出范围：当前照片 / 当前文件夹批量（逐张按各自已保存编辑参数） */}
        <div className="cx-export-section">
          <div className="cx-export-label">{t('crystal.export.scope')}</div>
          <div className="cx-quality-row">
            <button
              className={`cx-quality-btn ${scope === 'current' ? 'is-active' : ''}`}
              onClick={() => setScope('current')}
            >
              {t('crystal.export.scopeCurrent')}
            </button>
            <button
              className={`cx-quality-btn ${scope === 'folder' ? 'is-active' : ''}`}
              onClick={() => setScope('folder')}
              disabled={folderPaths.length === 0}
            >
              {t('crystal.export.scopeFolder', { n: folderPaths.length })}
            </button>
          </div>
          {scope === 'folder' && folderPaths.length > 0 && (
            <div className="cx-frame-hint mt-1">{t('crystal.export.batchHint')}</div>
          )}
        </div>

        {/* G5 断点续传：上次批量导出未完成时提供继续/放弃入口（对齐桌面 ExportPanel） */}
        {unfinishedExportJob && !isExporting && (
          <div className="cx-export-card" style={{ borderColor: 'var(--cx-warning, #e0a53a)' }}>
            <div className="cx-frame-label">
              {t('export.resume.bannerDetail', {
                done: unfinishedExportJob.doneCount,
                total: unfinishedExportJob.totalCount,
                remaining: unfinishedExportJob.pendingCount + unfinishedExportJob.failedCount,
              })}
            </div>
            {unfinishedExportJob.firstError && (
              <div className="cx-frame-hint mt-1" style={{ wordBreak: 'break-all' }}>
                {unfinishedExportJob.firstError}
              </div>
            )}
            <div className="cx-quality-row mt-2">
              <button className="cx-quality-btn is-active" onClick={handleResumeExport}>
                {t('export.resume.resume')}
              </button>
              <button className="cx-quality-btn" onClick={handleDiscardExportJob}>
                {t('export.resume.discard')}
              </button>
            </div>
          </div>
        )}

        {/* 导出 CTA */}
        <button className="cx-export-cta" onClick={handleExport} disabled={isExporting || !selectedImage}>
          {isExporting ? <Loader2 size={18} className="animate-spin" /> : null}
          {isExporting ? t('crystal.export.exporting') : t('crystal.export.cta')}
        </button>
        {isExporting && (
          <div className="cx-export-progress">
            {t('crystal.export.progress', {
              current: exportState.progress.current,
              total: exportState.progress.total || 1,
            })}
          </div>
        )}
        {/* 审计自检（导出闭环）：移动端导出期间返回被消费（防丢进度），若无取消出口，
            大图/低端机上导出一旦卡住用户将被锁死。对齐桌面 StudioPage：提供
            CancelExport 出口，取消后后端以 cancelled 状态收敛，CTA 与导航自动恢复。 */}
        {isExporting && (
          <button
            className="cx-mask-remove"
            style={{ display: 'flex', margin: '8px auto 0' }}
            onClick={() => {
              haptic(8);
              void invoke(Invokes.CancelExport).catch((e) => console.error('Cancel export failed:', e));
            }}
          >
            <X size={11} />
            {t('export.status.cancelExport')}
          </button>
        )}
        {/* E-2（v2.1.22 审计）：结果横幅仅在本挂载内发起过导出后才显示——
            Success/Error/Cancelled 状态会滞留在 store 里跨页面存活。 */}
        {exportState.status === Status.Error && didExportThisMountRef.current && (
          <div className="cx-export-progress" style={{ color: 'var(--cx-danger)' }}>
            {exportState.errorMessage || t('export.status.failed')}
          </div>
        )}
        {exportState.status === Status.Cancelled && didExportThisMountRef.current && (
          <div className="cx-export-progress" style={{ color: 'var(--cx-muted)' }}>
            {t('export.status.cancelled')}
          </div>
        )}
        {exportState.status === Status.Success && didExportThisMountRef.current && (
          <div className="cx-export-progress" style={{ color: 'var(--cx-teal)' }}>
            {t('crystal.export.done')}
          </div>
        )}
      </div>
    </div>
  );
}
