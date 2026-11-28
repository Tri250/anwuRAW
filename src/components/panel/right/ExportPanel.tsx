import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { save, open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertTriangle,
  FileInput,
  CheckCircle,
  XCircle,
  Loader,
  Ban,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Settings,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import debounce from 'lodash.debounce';
import Switch from '../../ui/Switch';
import Button from '../../ui/Button';
import Dropdown from '../../ui/Dropdown';
import Slider from '../../ui/Slider';
import ImagePicker from '../../ui/ImagePicker';
import ColorField, { normalizeHexColor, ParsedTextField, useParsedTextField } from '../../ui/ColorField';
import {
  BorderBasis,
  ExportPreset,
  ExportSettings,
  FileFormat,
  FILE_FORMATS,
  FILENAME_VARIABLES,
  Status,
  ExportState,
  FileFormats,
  MAX_EXPORT_DPI,
  TiffBitDepth,
  WatermarkAnchor,
} from '../../ui/ExportImportProperties';
import { Invokes, SelectedImage, AppSettings, Panel } from '../../ui/AppProperties';
import ExportPresetsList from '../../ui/ExportPresetsList';
import { useExportSettings } from '../../../hooks/useExportSettings';
import { useOsPlatform } from '../../../hooks/useOsPlatform';
import Text from '../../ui/Text';
import { TextColors, TextVariants, TextWeights } from '../../../types/typography';
import { useEditorStore } from '../../../store/useEditorStore';
import { useProcessStore } from '../../../store/useProcessStore';
import { useUIStore } from '../../../store/useUIStore';
import ImmichExportOptions, { useImmichExportAvailable, useImmichExportChoice } from '../../immich/ImmichExportOptions';
import { prepareImmichExport } from '../../immich/immichApi';
import { formatBytes } from '../../../utils/formatBytes';
import { toEffectiveAdjustments } from '../../../utils/masterRecipes';

interface ExportPanelProps {
  exportState: ExportState;
  multiSelectedPaths: Array<string>;
  selectedImage: SelectedImage | null;
  setExportState(state: any): void;
  appSettings: AppSettings | null;
  onSettingsChange: (settings: AppSettings) => void;
  rootPaths: string[];
  isVisible?: boolean;
  onClose?: () => void;
}

const MAX_PAD_RATIO = 1000;

function parseRatio(value: string): number | null {
  const parsed = Number(value.trim().replace(',', '.'));
  return Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_PAD_RATIO ? parsed : null;
}

const MAX_BORDER_PERCENT = 100;

function parsePercent(value: string): number | null {
  const parsed = Number(value.trim().replace(',', '.'));
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_BORDER_PERCENT ? parsed : null;
}

function parseDpi(value: string): number | null {
  const parsed = Number(value.trim());
  return Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_EXPORT_DPI ? parsed : null;
}

interface ValidatedNumberInputProps {
  ariaLabel: string;
  disabled: boolean;
  field: ParsedTextField<number>;
  max?: number;
}

function ValidatedNumberInput({ ariaLabel, disabled, field, max }: ValidatedNumberInputProps) {
  return (
    <input
      aria-label={ariaLabel}
      className={`w-20 bg-surface text-center rounded-md p-2 border focus:ring-accent text-text-secondary focus:text-text-primary ${
        field.parsed === null ? 'border-red-500' : 'border-surface focus:border-accent'
      }`}
      disabled={disabled}
      max={max}
      min="0"
      onChange={(e) => field.handleChange(e.target.value)}
      step="any"
      type="number"
      value={field.text}
    />
  );
}

interface SectionProps {
  children: any;
  title: string;
}

function Section({ title, children }: SectionProps) {
  return (
    <div>
      <Text variant={TextVariants.heading} className="mb-2">
        {title}
      </Text>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

function WatermarkPreview({
  anchor,
  scale,
  spacing,
  opacity,
  watermarkPath,
  imageAspectRatio,
  watermarkImageAspectRatio,
  text = null,
  textColor = '#ffffff',
  textFontSize = 4,
}: {
  anchor: WatermarkAnchor;
  scale: number;
  spacing: number;
  opacity: number;
  watermarkPath: string | null;
  imageAspectRatio: number;
  watermarkImageAspectRatio: number;
  text?: string | null;
  textColor?: string;
  textFontSize?: number;
}) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerHeight, setContainerHeight] = useState(0);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setContainerHeight(entry.contentRect.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const getAnchorStyles = (spacingPercent: number, widthPercent: number | null): React.CSSProperties => {
    const styles: React.CSSProperties = {
      opacity: opacity / 100,
      position: 'absolute',
    };

    if (widthPercent !== null) {
      styles.width = `${widthPercent}%`;
    }

    const spacingString = `${spacingPercent}%`;

    switch (anchor) {
      case WatermarkAnchor.TopLeft:
        styles.top = spacingString;
        styles.left = spacingString;
        break;
      case WatermarkAnchor.TopCenter:
        styles.top = spacingString;
        styles.left = '50%';
        styles.transform = 'translateX(-50%)';
        break;
      case WatermarkAnchor.TopRight:
        styles.top = spacingString;
        styles.right = spacingString;
        break;
      case WatermarkAnchor.CenterLeft:
        styles.top = '50%';
        styles.left = spacingString;
        styles.transform = 'translateY(-50%)';
        break;
      case WatermarkAnchor.Center:
        styles.top = '50%';
        styles.left = '50%';
        styles.transform = 'translate(-50%, -50%)';
        break;
      case WatermarkAnchor.CenterRight:
        styles.top = '50%';
        styles.right = spacingString;
        styles.transform = 'translateY(-50%)';
        break;
      case WatermarkAnchor.BottomLeft:
        styles.bottom = spacingString;
        styles.left = spacingString;
        break;
      case WatermarkAnchor.BottomCenter:
        styles.bottom = spacingString;
        styles.left = '50%';
        styles.transform = 'translateX(-50%)';
        break;
      case WatermarkAnchor.BottomRight:
        styles.bottom = spacingString;
        styles.right = spacingString;
        break;
    }
    return styles;
  };

  const getPositionStyles = () => {
    const minDimPercent = imageAspectRatio > 1 ? 100 / imageAspectRatio : 100;
    return getAnchorStyles(minDimPercent * (spacing / 100), minDimPercent * (scale / 100));
  };

  const getTextStyles = (): React.CSSProperties => {
    const minDimPercent = imageAspectRatio > 1 ? 100 / imageAspectRatio : 100;
    return {
      ...getAnchorStyles(minDimPercent * 2.5, null),
      fontSize: containerHeight > 0 ? Math.max(6, (textFontSize / 100) * containerHeight) : 10,
      color: textColor,
      fontWeight: 600,
      whiteSpace: 'pre',
      lineHeight: 1.2,
      maxWidth: '95%',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      textShadow: '0 1px 2px rgba(0, 0, 0, 0.45)',
    };
  };

  return (
    <div
      ref={containerRef}
      className="w-full bg-surface rounded-md relative overflow-hidden border border-surface"
      style={{ aspectRatio: imageAspectRatio }}
    >
      <div className="absolute inset-0 flex items-center justify-center">
        <Text variant={TextVariants.label}>{t('export.watermark.previewText')}</Text>
      </div>
      {watermarkPath && (
        <div style={getPositionStyles()}>
          <div
            className="w-full bg-accent/50 border-2 border-dashed border-accent rounded-xs flex items-center justify-center"
            style={{ aspectRatio: watermarkImageAspectRatio }}
          >
            <span className="text-white text-[8px] font-bold">{t('export.watermark.logoText')}</span>
          </div>
        </div>
      )}
      {text && <span style={getTextStyles()}>{text}</span>}
    </div>
  );
}

export default function ExportPanel({
  exportState,
  multiSelectedPaths,
  selectedImage,
  setExportState,
  appSettings,
  onSettingsChange,
  rootPaths,
  isVisible = true,
  onClose,
}: ExportPanelProps) {
  const { t } = useTranslation();

  const resizeModeOptions = useMemo(
    () => [
      { label: t('export.resize.modes.longEdge'), value: 'longEdge' },
      { label: t('export.resize.modes.shortEdge'), value: 'shortEdge' },
      { label: t('export.resize.modes.width'), value: 'width' },
      { label: t('export.resize.modes.height'), value: 'height' },
    ],
    [t],
  );

  const borderBasisOptions = useMemo(
    () => [
      { label: t('export.border.bases.longEdge'), value: BorderBasis.LongEdge },
      { label: t('export.border.bases.shortEdge'), value: BorderBasis.ShortEdge },
      { label: t('export.border.bases.eachEdge'), value: BorderBasis.EachEdge },
    ],
    [t],
  );

  const tiffBitDepthOptions = useMemo(
    () => [
      { label: t('export.file.tiffBitDepth8'), value: '8' },
      { label: t('export.file.tiffBitDepth16'), value: '16' },
    ],
    [t],
  );

  const colorSpaceOptions = useMemo(
    () => [
      { label: t('export.file.colorSpaceSrgb'), value: 'srgb' },
      { label: t('export.file.colorSpaceDisplayP3'), value: 'display-p3' },
      { label: t('export.file.colorSpaceProPhoto'), value: 'prophoto-rgb' },
      { label: t('export.file.colorSpaceRec2020'), value: 'rec2020' },
    ],
    [t],
  );

  const upscaleOptions = useMemo(
    () => [
      { label: t('export.aiUpscale.off'), value: '0' },
      { label: t('export.aiUpscale.scale2'), value: '2' },
      { label: t('export.aiUpscale.scale4'), value: '4' },
    ],
    [t],
  );

  const {
    fileFormat,
    setFileFormat,
    jpegQuality,
    setJpegQuality,
    tiffBitDepth,
    setTiffBitDepth,
    dpi,
    setDpi,
    enableResize,
    setEnableResize,
    resizeMode,
    setResizeMode,
    resizeValue,
    setResizeValue,
    dontEnlarge,
    setDontEnlarge,
    enablePad,
    setEnablePad,
    padRatioWidth,
    setPadRatioWidth,
    padRatioHeight,
    setPadRatioHeight,
    padColor,
    setPadColor,
    enableBorder,
    setEnableBorder,
    borderBasis,
    setBorderBasis,
    borderHorizontalPercent,
    setBorderHorizontalPercent,
    borderVerticalPercent,
    setBorderVerticalPercent,
    borderColor,
    setBorderColor,
    keepMetadata,
    setKeepMetadata,
    preserveTimestamps,
    setPreserveTimestamps,
    stripGps,
    setStripGps,
    exportMasks,
    setExportMasks,
    filenameTemplate,
    setFilenameTemplate,
    enableWatermark,
    setEnableWatermark,
    watermarkPath,
    setWatermarkPath,
    watermarkAnchor,
    setWatermarkAnchor,
    watermarkScale,
    setWatermarkScale,
    watermarkSpacing,
    setWatermarkSpacing,
    watermarkOpacity,
    setWatermarkOpacity,
    enableTextWatermark,
    setEnableTextWatermark,
    watermarkText,
    setWatermarkText,
    watermarkTextAnchor,
    setWatermarkTextAnchor,
    watermarkFontSize,
    setWatermarkFontSize,
    watermarkTextOpacity,
    setWatermarkTextOpacity,
    watermarkTextColor,
    setWatermarkTextColor,
    preserveFolders,
    setPreserveFolders,
    handleApplyPreset,
    currentSettingsObject,
    destinationType,
    setDestinationType,
    subfolder,
    setSubfolder,
    colorSpace,
    setColorSpace,
  } = useExportSettings();

  // Wide-gamut conversion is only implemented for JPEG/PNG/TIFF; keep the stored
  // setting consistent with the selected format instead of silently exporting sRGB.
  const wideGamutSupported = [FileFormats.Jpeg, FileFormats.Png, FileFormats.Tiff].includes(fileFormat as FileFormats);

  useEffect(() => {
    if (!wideGamutSupported && colorSpace !== 'srgb') {
      setColorSpace('srgb');
    }
  }, [wideGamutSupported, colorSpace, setColorSpace]);

  const adjustmentsRef = useRef(useEditorStore.getState().adjustments);

  const [isAdvancedExpanded, setIsAdvancedExpanded] = useState(false);
  // AI upscale factor for the single-image export path; 0 means disabled.
  const [upscaleFactor, setUpscaleFactor] = useState<number>(0);
  const initDone = useRef(false);

  useEffect(() => {
    if (initDone.current || appSettings === null || !isVisible) return;
    initDone.current = true;
    const lastUsed = appSettings.exportPresets?.find((p) => p.id === '__last_used__');
    if (lastUsed) {
      handleApplyPreset(lastUsed);
    }
  }, [appSettings, handleApplyPreset, isVisible]);

  const saveLastUsedPreset = useCallback(
    (exportPath: string) => {
      if (!appSettings) return;
      const lastUsedPreset: ExportPreset = {
        ...currentSettingsObject,
        id: '__last_used__',
        name: '__last_used__',
        lastExportPath: exportPath,
      };
      const updatedPresets = [
        ...(appSettings.exportPresets ?? []).filter((p) => p.id !== '__last_used__'),
        lastUsedPreset,
      ];
      onSettingsChange({ ...appSettings, exportPresets: updatedPresets });
    },
    [appSettings, currentSettingsObject, onSettingsChange],
  );

  const padRatioWidthField = useParsedTextField(padRatioWidth, setPadRatioWidth, parseRatio);
  const padRatioHeightField = useParsedTextField(padRatioHeight, setPadRatioHeight, parseRatio);
  const padColorField = useParsedTextField(padColor, setPadColor, normalizeHexColor);

  const padRatioWidthValue = padRatioWidthField.parsed;
  const padRatioHeightValue = padRatioHeightField.parsed;
  const isPadValid = !enablePad || (padRatioWidthValue !== null && padRatioHeightValue !== null);
  const padSettings =
    enablePad && padRatioWidthValue !== null && padRatioHeightValue !== null
      ? { ratioWidth: padRatioWidthValue, ratioHeight: padRatioHeightValue, color: padColor }
      : null;

  const dpiField = useParsedTextField(dpi, setDpi, parseDpi);

  const borderHorizontalField = useParsedTextField(borderHorizontalPercent, setBorderHorizontalPercent, parsePercent);
  const borderVerticalField = useParsedTextField(borderVerticalPercent, setBorderVerticalPercent, parsePercent);
  const borderColorField = useParsedTextField(borderColor, setBorderColor, normalizeHexColor);

  const borderHorizontalValue = borderHorizontalField.parsed;
  const borderVerticalValue = borderVerticalField.parsed;
  const isBorderValid = !enableBorder || (borderHorizontalValue !== null && borderVerticalValue !== null);
  const borderSettings =
    enableBorder && borderHorizontalValue !== null && borderVerticalValue !== null
      ? {
          basis: borderBasis,
          horizontalPercent: borderHorizontalValue,
          verticalPercent: borderVerticalValue,
          color: borderColor,
        }
      : null;

  const watermarkTextColorField = useParsedTextField(watermarkTextColor, setWatermarkTextColor, normalizeHexColor);

  const textWatermarkSettings = useMemo(
    () =>
      enableTextWatermark && watermarkText.trim()
        ? {
            content: watermarkText,
            anchor: watermarkTextAnchor as WatermarkAnchor,
            fontSize: watermarkFontSize,
            opacity: watermarkTextOpacity,
            color: watermarkTextColor,
          }
        : null,
    [
      enableTextWatermark,
      watermarkText,
      watermarkTextAnchor,
      watermarkFontSize,
      watermarkTextOpacity,
      watermarkTextColor,
    ],
  );

  const [estimatedSize, setEstimatedSize] = useState<number | null>(null);
  const [isEstimating, setIsEstimating] = useState<boolean>(false);
  const [watermarkImageAspectRatio, setWatermarkImageAspectRatio] = useState(1);
  const [imageAspectRatio, setImageAspectRatio] = useState(16 / 9);
  const filenameInputRef = useRef<HTMLInputElement>(null);
  const osPlatform = useOsPlatform();
  const isAndroid = osPlatform === 'android';
  const canExportToImmich = useImmichExportAvailable() && !isAndroid;
  // Android 无文件系统目的地语义（SAF/MediaStore 落盘），originalFolder 一律回落 customFolder。
  const destination =
    destinationType === 'immich' && !canExportToImmich
      ? 'customFolder'
      : isAndroid && destinationType === 'originalFolder'
        ? 'customFolder'
        : destinationType;
  const immichExport = useImmichExportChoice();
  const activePanels = useUIStore((state) => state.activePanels);
  const isPanelReallyActive = Object.values(activePanels).includes(Panel.Export);

  const { status, progress, errorMessage } = exportState;
  const unfinishedExportJob = useProcessStore((state) => state.unfinishedExportJob);
  const isExporting = [Status.Exporting, Status.Cancelling].includes(status);
  const isCancelling = status === Status.Cancelling;
  const isLibraryContext = !!onClose;

  const pathsToExport = useMemo(() => {
    return isLibraryContext
      ? multiSelectedPaths
      : multiSelectedPaths.length > 0
        ? multiSelectedPaths
        : selectedImage
          ? [selectedImage.path]
          : [];
  }, [isLibraryContext, multiSelectedPaths, selectedImage?.path]);

  const numImages = pathsToExport.length;

  // AI upscale renders the currently loaded editor image through the dedicated
  // backend pipeline, so it only applies to single-image exports from the editor.
  const canUpscale =
    !isLibraryContext && !isAndroid && destination !== 'immich' && numImages === 1 && fileFormat !== FileFormats.Cube;

  useEffect(() => {
    const fetchDims = async () => {
      if (!enableWatermark || numImages === 0 || !isVisible || !isPanelReallyActive) return;
      if (!isLibraryContext && selectedImage && selectedImage.width && selectedImage.height) {
        setImageAspectRatio(selectedImage.width / selectedImage.height);
        return;
      }
      try {
        const dims: any = await invoke('get_image_dimensions', { path: pathsToExport[0] });
        if (dims.width > 0 && dims.height > 0) setImageAspectRatio(dims.width / dims.height);
      } catch {
        setImageAspectRatio(3 / 2);
      }
    };
    fetchDims();
  }, [pathsToExport, isLibraryContext, selectedImage, enableWatermark, numImages, isVisible, isPanelReallyActive]);

  useEffect(() => {
    const fetchWatermarkDimensions = async () => {
      if (!watermarkPath) {
        setWatermarkImageAspectRatio(1);
        return;
      }
      try {
        const dimensions: { width: number; height: number } = await invoke('get_image_dimensions', {
          path: watermarkPath,
        });
        setWatermarkImageAspectRatio(dimensions.height > 0 ? dimensions.width / dimensions.height : 1);
      } catch (error) {
        setWatermarkImageAspectRatio(1);
      }
    };
    fetchWatermarkDimensions();
  }, [watermarkPath]);

  const anchorOptions = useMemo(
    () => [
      { label: t('export.watermark.anchors.topLeft'), value: WatermarkAnchor.TopLeft },
      { label: t('export.watermark.anchors.topCenter'), value: WatermarkAnchor.TopCenter },
      { label: t('export.watermark.anchors.topRight'), value: WatermarkAnchor.TopRight },
      { label: t('export.watermark.anchors.centerLeft'), value: WatermarkAnchor.CenterLeft },
      { label: t('export.watermark.anchors.center'), value: WatermarkAnchor.Center },
      { label: t('export.watermark.anchors.centerRight'), value: WatermarkAnchor.CenterRight },
      { label: t('export.watermark.anchors.bottomLeft'), value: WatermarkAnchor.BottomLeft },
      { label: t('export.watermark.anchors.bottomCenter'), value: WatermarkAnchor.BottomCenter },
      { label: t('export.watermark.anchors.bottomRight'), value: WatermarkAnchor.BottomRight },
    ],
    [t],
  );

  const debouncedEstimateSize = useMemo(
    () =>
      debounce(async (paths, currentAdj, currentPath, exportSettings, format) => {
        if (paths.length === 0 || !isVisible) {
          setEstimatedSize(null);
          return;
        }
        setIsEstimating(true);
        try {
          const size: number = await invoke(Invokes.EstimateExportSizes, {
            paths,
            exportSettings,
            outputFormat: format,
            currentEditPath: currentPath || null,
            currentEditAdjustments: currentAdj || null,
          });
          setEstimatedSize(size);
        } catch (err) {
          setEstimatedSize(null);
        } finally {
          setIsEstimating(false);
        }
      }, 500),
    [isVisible],
  );

  useEffect(() => {
    if (!isPanelReallyActive) return;

    const exportSettings: ExportSettings = {
      filenameTemplate,
      jpegQuality,
      tiffBitDepth,
      keepMetadata,
      preserveTimestamps,
      preserveFolders,
      destinationType: destination,
      subfolder,
      resize: enableResize ? { mode: resizeMode, value: resizeValue, dontEnlarge } : null,
      border: borderSettings,
      pad: padSettings,
      stripGps,
      exportMasks: exportMasks,
      colorSpace,
      watermark:
        enableWatermark && watermarkPath
          ? {
              path: watermarkPath,
              anchor: watermarkAnchor,
              scale: watermarkScale,
              spacing: watermarkSpacing,
              opacity: watermarkOpacity,
            }
          : null,
      textWatermark: textWatermarkSettings,
    };
    const format = FILE_FORMATS.find((f: FileFormat) => f.id === fileFormat)?.extensions[0] || 'jpeg';
    const runEstimate = () =>
      debouncedEstimateSize(
        pathsToExport,
        toEffectiveAdjustments(adjustmentsRef.current),
        selectedImage?.path,
        exportSettings,
        format,
      );

    runEstimate();

    let prevAdjustments = useEditorStore.getState().adjustments;
    const unsubscribe = useEditorStore.subscribe((state) => {
      if (state.adjustments !== prevAdjustments) {
        prevAdjustments = state.adjustments;
        adjustmentsRef.current = state.adjustments;
        runEstimate();
      }
    });

    return () => {
      unsubscribe();
      debouncedEstimateSize.cancel();
    };
  }, [
    isPanelReallyActive,
    pathsToExport,
    selectedImage?.path,
    fileFormat,
    jpegQuality,
    tiffBitDepth,
    enableResize,
    resizeMode,
    resizeValue,
    dontEnlarge,
    enablePad,
    padRatioWidthField.text,
    padRatioHeightField.text,
    padColor,
    enableBorder,
    borderBasis,
    borderHorizontalField.text,
    borderVerticalField.text,
    borderColor,
    keepMetadata,
    preserveTimestamps,
    stripGps,
    filenameTemplate,
    enableWatermark,
    watermarkPath,
    watermarkAnchor,
    watermarkScale,
    watermarkSpacing,
    watermarkOpacity,
    enableTextWatermark,
    watermarkText,
    watermarkTextAnchor,
    watermarkFontSize,
    watermarkTextOpacity,
    watermarkTextColor,
    textWatermarkSettings,
    debouncedEstimateSize,
    exportMasks,
    preserveFolders,
    isLibraryContext,
    destination,
    subfolder,
    colorSpace,
  ]);

  const handleVariableClick = (variable: string) => {
    if (!filenameInputRef.current) return;
    const input: HTMLInputElement = filenameInputRef.current;
    const start = Number(input.selectionStart);
    const end = Number(input.selectionEnd);
    const currentValue = input.value;
    const newValue = currentValue.substring(0, start) + variable + currentValue.substring(end);
    setFilenameTemplate(newValue);
    setTimeout(() => {
      input.focus();
      input.setSelectionRange(start + variable.length, start + variable.length);
    }, 0);
  };

  // AI upscale export: renders the loaded image at an enlarged resolution via
  // the dedicated backend command, reusing the panel's format/quality inputs.
  const handleUpscaleExport = async () => {
    if (!selectedImage || numImages !== 1 || isExporting) return;

    const selectedFormat: any = FILE_FORMATS.find((f) => f.id === fileFormat);
    const format: string = selectedFormat?.extensions[0] || 'jpeg';

    const imagePath = selectedImage.path;
    const originalFilename = imagePath.split('?vc=')[0].split(/[\\/]/).pop() || 'image';
    const stem = originalFilename.substring(0, originalFilename.lastIndexOf('.')) || originalFilename;
    const suggestedName = (filenameTemplate || '').replace('{original_filename}', stem);
    const outputFileName = `${suggestedName}_${upscaleFactor}x.${format}`;

    const lastExportPath = appSettings?.exportPresets?.find((p) => p.id === '__last_used__')?.lastExportPath;
    const isOriginalFolder = destination === 'originalFolder';

    try {
      let outputPath = '';
      if (!isOriginalFolder && !preserveFolders) {
        outputPath = (await save({
          title: t('export.dialog.saveEditedImageTitle'),
          defaultPath: lastExportPath ? `${lastExportPath}/${outputFileName}` : outputFileName,
          filters: [
            { name: selectedFormat.name, extensions: selectedFormat.extensions },
            ...FILE_FORMATS.filter((f: FileFormat) => f.id !== fileFormat).map((f: FileFormat) => ({
              name: f.name,
              extensions: f.extensions,
            })),
          ],
        })) as string;
      } else {
        let folder = '';
        if (isOriginalFolder) {
          const basePath = imagePath.split('?vc=')[0];
          folder = basePath.substring(0, Math.max(basePath.lastIndexOf('/'), basePath.lastIndexOf('\\')));
        } else {
          folder = (await open({
            title: t('export.dialog.selectFolderTitle', { count: 1 }),
            directory: true,
            defaultPath: lastExportPath ?? undefined,
          })) as string;
        }
        if (folder) outputPath = `${folder}/${outputFileName}`;
      }

      if (!outputPath) return;

      if (!isAndroid) {
        const dir = outputPath.substring(0, Math.max(outputPath.lastIndexOf('/'), outputPath.lastIndexOf('\\')));
        if (dir) saveLastUsedPreset(dir);
      }

      setExportState({
        destination: outputPath,
        errorMessage: '',
        progress: { current: 0, total: 1 },
        status: Status.Exporting,
      });
      await invoke(Invokes.UpscaleExportLanczos, {
        imagePath,
        // 与预览一致：配方强度换算后的有效值导出（store 保存逻辑值）。
        jsAdjustments: toEffectiveAdjustments(adjustmentsRef.current || {}),
        scaleFactor: upscaleFactor,
        outputPath,
        fileFormat: format,
        jpegQuality,
      });
      setExportState({
        destination: outputPath,
        errorMessage: '',
        progress: { current: 1, total: 1 },
        status: Status.Success,
      });
    } catch (error) {
      setExportState({
        errorMessage: typeof error === 'string' ? error : t('export.status.failed'),
        progress,
        status: Status.Error,
      });
    }
  };

  const handleExport = async () => {
    if (numImages === 0 || isExporting) return;

    if (upscaleFactor > 0) {
      await handleUpscaleExport();
      return;
    }

    const exportSettings: ExportSettings = {
      filenameTemplate,
      jpegQuality,
      tiffBitDepth,
      keepMetadata,
      preserveTimestamps,
      preserveFolders,
      destinationType: destination,
      subfolder,
      resize: enableResize ? { mode: resizeMode, value: resizeValue, dontEnlarge } : null,
      border: borderSettings,
      pad: padSettings,
      stripGps,
      exportMasks: exportMasks,
      colorSpace,
      watermark:
        enableWatermark && watermarkPath
          ? {
              path: watermarkPath,
              anchor: watermarkAnchor,
              scale: watermarkScale,
              spacing: watermarkSpacing,
              opacity: watermarkOpacity,
            }
          : null,
      textWatermark: textWatermarkSettings,
      dpi,
      // 与预览一致：配方强度换算后的有效值（store 保存逻辑值）。
      currentEditAdjustments: toEffectiveAdjustments(adjustmentsRef.current || {}),
    };

    const lastExportPath = appSettings?.exportPresets?.find((p) => p.id === '__last_used__')?.lastExportPath;

    try {
      const selectedFormat: any = FILE_FORMATS.find((f) => f.id === fileFormat);

      let outputFolderOrFile = '';
      const isOriginalFolder = destination === 'originalFolder';
      const isImmich = destination === 'immich';
      const shouldChooseOutputFile = numImages === 1 && !preserveFolders && !isOriginalFolder && !isImmich;

      if (isImmich) {
        exportSettings.preserveFolders = false;
        outputFolderOrFile = await prepareImmichExport(immichExport.album, immichExport.withOriginal);
      } else if (isOriginalFolder) {
        outputFolderOrFile = 'originalFolderDummy';
      } else if (shouldChooseOutputFile) {
        const originalFilename = pathsToExport[0].split(/[\\/]/).pop() || '';
        const stem = originalFilename.substring(0, originalFilename.lastIndexOf('.')) || originalFilename;
        const suggestedName = (filenameTemplate || '').replace('{original_filename}', stem);
        const outputFileName = `${suggestedName}.${selectedFormat.extensions[0]}`;

        outputFolderOrFile = isAndroid
          ? outputFileName
          : ((await save({
              title: t('export.dialog.saveEditedImageTitle'),
              defaultPath: lastExportPath ? `${lastExportPath}/${outputFileName}` : outputFileName,
              filters: [
                { name: selectedFormat.name, extensions: selectedFormat.extensions },
                ...FILE_FORMATS.filter((f: FileFormat) => f.id !== fileFormat).map((f: FileFormat) => ({
                  name: f.name,
                  extensions: f.extensions,
                })),
              ],
            })) as string);
      } else {
        outputFolderOrFile = isAndroid
          ? ''
          : ((await open({
              title: t('export.dialog.selectFolderTitle', { count: numImages }),
              directory: true,
              defaultPath: lastExportPath ?? undefined,
            })) as string);
      }

      if (isAndroid || outputFolderOrFile) {
        if (!isAndroid) {
          if (isOriginalFolder || isImmich) {
            saveLastUsedPreset(lastExportPath || '');
          } else {
            const dir = shouldChooseOutputFile
              ? outputFolderOrFile.substring(
                  0,
                  Math.max(outputFolderOrFile.lastIndexOf('/'), outputFolderOrFile.lastIndexOf('\\')),
                )
              : outputFolderOrFile;
            if (dir) saveLastUsedPreset(dir);
          }
        }

        setExportState({
          destination: isOriginalFolder || isImmich || isAndroid ? null : outputFolderOrFile,
          errorMessage: '',
          progress: { current: 0, total: numImages },
          status: Status.Exporting,
        });
        await invoke(Invokes.ExportImages, {
          paths: pathsToExport,
          outputFolderOrFile: outputFolderOrFile,
          isExplicitFilePath: shouldChooseOutputFile,
          baseOriginFolders: rootPaths,
          exportSettings,
          outputFormat: selectedFormat.extensions[0],
          currentEditPath: selectedImage?.path || null,
          currentEditAdjustments: adjustmentsRef.current || null,
        });
      }
    } catch (error) {
      setExportState({
        errorMessage: typeof error === 'string' ? error : t('export.status.failed'),
        progress,
        status: Status.Error,
      });
    }
  };

  const handleCancel = async () => {
    setExportState((current: ExportState) =>
      current.status === Status.Exporting ? { status: Status.Cancelling } : {},
    );
    try {
      await invoke(Invokes.CancelExport);
    } catch (error) {
      console.error('Failed to cancel:', error);
      setExportState((current: ExportState) =>
        current.status === Status.Cancelling ? { status: Status.Exporting } : {},
      );
    }
  };

  // G5 断点续传：继续上一次未完成的批量导出（仅重跑 pending/failed 项）。
  const handleResumeExport = async () => {
    if (!unfinishedExportJob) return;
    const remaining = unfinishedExportJob.pendingCount + unfinishedExportJob.failedCount;
    setExportState({
      destination: null,
      errorMessage: '',
      progress: { current: 0, total: remaining },
      status: Status.Exporting,
    });
    try {
      await invoke(Invokes.ResumeExportJob, { jobId: unfinishedExportJob.jobId });
    } catch (error) {
      setExportState({
        errorMessage: typeof error === 'string' ? error : t('export.status.failed'),
        progress,
        status: Status.Error,
      });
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

  const canExport = numImages > 0 && isPadValid && isBorderValid;
  const isLut = fileFormat === FileFormats.Cube;
  const itemLabel = isLut ? t('export.labels.lut') : t('export.labels.image');
  const itemLabelPlural = isLut ? t('export.labels.lut_plural') : t('export.labels.image_plural');

  return (
    <div className={onClose ? 'h-full bg-bg-secondary rounded-lg flex flex-col' : 'flex flex-col h-full'}>
      <div className="p-3 flex justify-between items-center shrink-0 border-b border-surface">
        <Text variant={TextVariants.title}>{t('export.title')}</Text>
      </div>
      <div className="grow overflow-y-auto p-3 space-y-8">
        {canExport ? (
          <>
            <div className={isExporting ? 'opacity-50 pointer-events-none' : ''}>
              <ExportPresetsList
                appSettings={appSettings}
                onSettingsChange={onSettingsChange}
                currentSettings={currentSettingsObject}
                onApplyPreset={handleApplyPreset}
              />
            </div>

            <Section title={t('export.sections.fileSettings')}>
              <div className="grid grid-cols-3 gap-2">
                {FILE_FORMATS.map((format: FileFormat) => (
                  <button
                    className={`px-2 py-1.5 rounded-md transition-colors ${fileFormat === format.id ? 'bg-accent' : 'bg-surface hover:bg-card-active'} disabled:opacity-50`}
                    disabled={isExporting}
                    key={format.id}
                    onClick={() => setFileFormat(format.id)}
                  >
                    <Text color={fileFormat === format.id ? TextColors.button : TextColors.secondary}>
                      {format.name}
                    </Text>
                  </button>
                ))}
              </div>
              {[FileFormats.Jpeg, FileFormats.Webp, FileFormats.Jxl].includes(fileFormat as FileFormats) && (
                <div className={isExporting ? 'opacity-50 pointer-events-none' : ''}>
                  <Slider
                    defaultValue={90}
                    label={
                      fileFormat === FileFormats.Jxl && jpegQuality === 100
                        ? t('export.file.qualityLossless')
                        : t('export.file.quality')
                    }
                    max={100}
                    min={1}
                    onChange={(e) => setJpegQuality(Number(e.target.value))}
                    step={1}
                    value={jpegQuality}
                    fillOrigin="min"
                  />
                </div>
              )}
              {fileFormat === FileFormats.Tiff && (
                <div className={isExporting ? 'opacity-50 pointer-events-none' : ''}>
                  <Text variant={TextVariants.label} className="mb-1">
                    {t('export.file.tiffBitDepth')}
                  </Text>
                  <Dropdown
                    options={tiffBitDepthOptions}
                    value={String(tiffBitDepth)}
                    onChange={(value) => setTiffBitDepth(Number(value) as TiffBitDepth)}
                    disabled={isExporting}
                    className="w-full"
                  />
                </div>
              )}
              {[FileFormats.Jpeg, FileFormats.Png, FileFormats.Tiff].includes(fileFormat as FileFormats) && (
                <div className={isExporting ? 'opacity-50 pointer-events-none' : ''}>
                  <Text variant={TextVariants.label} className="mb-1">
                    {t('export.file.colorSpace')}
                  </Text>
                  <Dropdown
                    options={colorSpaceOptions}
                    value={colorSpace}
                    onChange={(value) => setColorSpace(value)}
                    disabled={isExporting}
                    className="w-full"
                  />
                  {colorSpace !== 'srgb' && (
                    <Text variant={TextVariants.label} className="mt-1 opacity-70">
                      {t('export.file.colorSpaceDesc')}
                    </Text>
                  )}
                </div>
              )}
            </Section>

            <Section title={t('export.sections.destination')}>
              <div className="space-y-3">
                <Dropdown
                  options={[
                    { label: t('export.destination.customFolder'), value: 'customFolder' },
                    ...(!isAndroid ? [{ label: t('export.destination.originalFolder'), value: 'originalFolder' }] : []),
                    ...(canExportToImmich ? [{ label: t('immich.export.destination'), value: 'immich' }] : []),
                  ]}
                  value={destination || 'customFolder'}
                  onChange={(val) => setDestinationType(val as string)}
                  disabled={isExporting}
                  className="w-full"
                />

                {destination === 'immich' && <ImmichExportOptions disabled={isExporting} />}

                {destination === 'originalFolder' && (
                  <div className="flex items-center gap-3 pl-2 border-l-2 border-surface">
                    <Text variant={TextVariants.label} className="whitespace-nowrap min-w-[70px]">
                      {t('export.destination.subfolder')}
                    </Text>
                    <input
                      className="w-full bg-surface border border-transparent rounded-md px-3 py-2 text-sm text-text-primary focus:outline-hidden truncate"
                      disabled={isExporting}
                      onChange={(e) => setSubfolder(e.target.value)}
                      type="text"
                      value={subfolder || ''}
                      placeholder={t('export.destination.subfolderPlaceholder')}
                    />
                  </div>
                )}
              </div>
            </Section>

            {numImages > 1 && (
              <Section title={t('export.sections.fileNaming')}>
                <input
                  className="w-full bg-surface border border-surface rounded-md p-2 text-sm text-text-primary focus:ring-accent focus:border-accent"
                  disabled={isExporting}
                  onChange={(e) => setFilenameTemplate(e.target.value)}
                  ref={filenameInputRef}
                  type="text"
                  value={filenameTemplate}
                />
                <div className="flex flex-wrap gap-2 mt-2">
                  {FILENAME_VARIABLES.map((variable: string) => (
                    <button
                      className="px-2 py-1 bg-surface text-text-secondary text-xs rounded-md hover:bg-card-active transition-colors disabled:opacity-50"
                      disabled={isExporting}
                      key={variable}
                      onClick={() => handleVariableClick(variable)}
                    >
                      {variable}
                    </button>
                  ))}
                </div>
              </Section>
            )}

            {fileFormat !== FileFormats.Cube && (
              <>
                <Section title={t('export.sections.imageSizing')}>
                  {canUpscale && (
                    <div className={isExporting ? 'opacity-50 pointer-events-none' : ''}>
                      <Text variant={TextVariants.label} className="mb-1">
                        {t('export.aiUpscale.label')}
                      </Text>
                      <Dropdown
                        options={upscaleOptions}
                        value={String(upscaleFactor)}
                        onChange={(value) => setUpscaleFactor(Number(value))}
                        disabled={isExporting}
                        className="w-full"
                      />
                      {upscaleFactor > 0 && (
                        <Text variant={TextVariants.label} className="mt-1 opacity-70">
                          {t('export.aiUpscale.hint', { factor: upscaleFactor })}
                        </Text>
                      )}
                    </div>
                  )}
                  <Switch
                    label={t('export.border.addBorder')}
                    checked={enableBorder}
                    onChange={setEnableBorder}
                    disabled={isExporting}
                    trackClassName="bg-surface"
                  />
                  {enableBorder && (
                    <div className="space-y-4 pl-2 border-l-2 border-surface">
                      <div>
                        <Text variant={TextVariants.label} className="mb-2 block">
                          {t('export.border.basis')}
                        </Text>
                        <Dropdown
                          options={borderBasisOptions}
                          value={borderBasis}
                          onChange={setBorderBasis}
                          disabled={isExporting}
                          className="w-full"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <Text variant={TextVariants.label} className="flex-1">
                          {t('export.border.leftRight')}
                        </Text>
                        <ValidatedNumberInput
                          ariaLabel={t('export.border.leftRight')}
                          disabled={isExporting}
                          field={borderHorizontalField}
                          max={MAX_BORDER_PERCENT}
                        />
                        <Text variant={TextVariants.label}>{t('export.border.percent')}</Text>
                      </div>
                      <div className="flex items-center gap-2">
                        <Text variant={TextVariants.label} className="flex-1">
                          {t('export.border.topBottom')}
                        </Text>
                        <ValidatedNumberInput
                          ariaLabel={t('export.border.topBottom')}
                          disabled={isExporting}
                          field={borderVerticalField}
                          max={MAX_BORDER_PERCENT}
                        />
                        <Text variant={TextVariants.label}>{t('export.border.percent')}</Text>
                      </div>
                      {!isBorderValid && (
                        <Text variant={TextVariants.label} className="text-red-500">
                          {t('export.border.invalidPercent')}
                        </Text>
                      )}
                      <ColorField
                        color={borderColor}
                        disabled={isExporting}
                        field={borderColorField}
                        label={t('export.border.color')}
                        onColorChange={setBorderColor}
                      />
                    </div>
                  )}
                  <Switch
                    label={t('export.pad.padToAspectRatio')}
                    checked={enablePad}
                    onChange={setEnablePad}
                    disabled={isExporting}
                    trackClassName="bg-surface"
                  />
                  {enablePad && (
                    <div className="space-y-4 pl-2 border-l-2 border-surface">
                      <div className="flex items-center gap-2">
                        <Text variant={TextVariants.label} className="flex-1">
                          {t('export.pad.aspectRatio')}
                        </Text>
                        <ValidatedNumberInput
                          ariaLabel={t('export.pad.ratioWidth')}
                          disabled={isExporting}
                          field={padRatioWidthField}
                        />
                        <Text variant={TextVariants.label}>:</Text>
                        <ValidatedNumberInput
                          ariaLabel={t('export.pad.ratioHeight')}
                          disabled={isExporting}
                          field={padRatioHeightField}
                        />
                      </div>
                      {!isPadValid && (
                        <Text variant={TextVariants.label} className="text-red-500">
                          {t('export.pad.invalidRatio')}
                        </Text>
                      )}
                      <ColorField
                        color={padColor}
                        disabled={isExporting}
                        field={padColorField}
                        label={t('export.pad.backgroundColor')}
                        onColorChange={setPadColor}
                      />
                    </div>
                  )}
                  <Switch
                    label={t('export.resize.resizeToFit')}
                    checked={enableResize}
                    onChange={setEnableResize}
                    disabled={isExporting}
                    trackClassName="bg-surface"
                  />
                  {enableResize && (
                    <div className="space-y-4 pl-2 border-l-2 border-surface">
                      <div className="flex items-center gap-2">
                        <Dropdown
                          options={resizeModeOptions}
                          value={resizeMode}
                          onChange={setResizeMode}
                          disabled={isExporting}
                          className="w-full"
                        />
                        <input
                          className="w-24 bg-surface text-center rounded-md p-2 border border-surface focus:border-accent focus:ring-accent text-text-secondary focus:text-text-primary"
                          disabled={isExporting}
                          min="1"
                          onChange={(e) => setResizeValue(parseInt(e?.target?.value))}
                          type="number"
                          value={resizeValue}
                        />
                        <Text variant={TextVariants.label}>{t('export.resize.pixels')}</Text>
                      </div>
                      <Switch
                        checked={dontEnlarge}
                        disabled={isExporting}
                        label={t('export.resize.dontEnlarge')}
                        onChange={setDontEnlarge}
                        trackClassName="bg-surface"
                      />
                    </div>
                  )}
                </Section>

                {[FileFormats.Jpeg, FileFormats.Png, FileFormats.Webp].includes(fileFormat as FileFormats) && (
                  <Section title={t('export.sections.metadata')}>
                    <Switch
                      checked={keepMetadata}
                      disabled={isExporting}
                      label={t('export.metadata.saveWithMetadata')}
                      onChange={setKeepMetadata}
                      trackClassName="bg-surface"
                    />
                    {keepMetadata && (
                      <div className="pl-2 border-l-2 border-surface">
                        <Switch
                          label={t('export.metadata.removeGps')}
                          checked={stripGps}
                          onChange={setStripGps}
                          disabled={isExporting}
                          trackClassName="bg-surface"
                        />
                      </div>
                    )}
                  </Section>
                )}

                <Section title={t('export.sections.watermark')}>
                  <Switch
                    label={t('export.watermark.addWatermark')}
                    checked={enableWatermark}
                    onChange={setEnableWatermark}
                    disabled={isExporting}
                    trackClassName="bg-surface"
                  />
                  {enableWatermark && (
                    <div className="space-y-4 pl-2 border-l-2 border-surface">
                      <div className={isExporting ? 'opacity-50 pointer-events-none' : ''}>
                        <ImagePicker
                          label={t('export.watermark.watermarkImage')}
                          imageName={watermarkPath ? watermarkPath.split(/[\\/]/).pop() || null : null}
                          onImageSelect={setWatermarkPath}
                          onClear={() => setWatermarkPath(null)}
                        />
                      </div>
                      {watermarkPath && (
                        <>
                          <Dropdown
                            options={anchorOptions}
                            value={watermarkAnchor}
                            onChange={(val) => setWatermarkAnchor(val as WatermarkAnchor)}
                            disabled={isExporting}
                            className="w-full"
                          />
                          <div>
                            <Slider
                              label={t('export.watermark.scale')}
                              min={1}
                              max={100}
                              step={1}
                              value={watermarkScale}
                              onChange={(e) => setWatermarkScale(Number(e.target.value))}
                              disabled={isExporting}
                              defaultValue={10}
                            />
                            <Slider
                              label={t('export.watermark.spacing')}
                              min={0}
                              max={25}
                              step={1}
                              value={watermarkSpacing}
                              onChange={(e) => setWatermarkSpacing(Number(e.target.value))}
                              disabled={isExporting}
                              defaultValue={5}
                            />
                            <Slider
                              label={t('export.watermark.opacity')}
                              min={0}
                              max={100}
                              step={1}
                              value={watermarkOpacity}
                              onChange={(e) => setWatermarkOpacity(Number(e.target.value))}
                              disabled={isExporting}
                              defaultValue={75}
                            />
                          </div>
                          <WatermarkPreview
                            imageAspectRatio={imageAspectRatio}
                            watermarkImageAspectRatio={watermarkImageAspectRatio}
                            watermarkPath={watermarkPath}
                            anchor={watermarkAnchor as WatermarkAnchor}
                            scale={watermarkScale}
                            spacing={watermarkSpacing}
                            opacity={watermarkOpacity}
                          />
                        </>
                      )}
                    </div>
                  )}
                  <Switch
                    label={t('export.watermark.addTextWatermark')}
                    checked={enableTextWatermark}
                    onChange={setEnableTextWatermark}
                    disabled={isExporting}
                    trackClassName="bg-surface"
                  />
                  {enableTextWatermark && (
                    <div className="space-y-4 pl-2 border-l-2 border-surface">
                      <div className={isExporting ? 'opacity-50 pointer-events-none' : ''}>
                        <input
                          type="text"
                          aria-label={t('export.watermark.text')}
                          className="w-full bg-surface rounded-md p-2 border border-surface focus:border-accent focus:ring-accent text-text-secondary focus:text-text-primary"
                          placeholder={t('export.watermark.textPlaceholder')}
                          value={watermarkText}
                          maxLength={100}
                          disabled={isExporting}
                          onChange={(e) => setWatermarkText(e.target.value)}
                        />
                        <Dropdown
                          options={anchorOptions}
                          value={watermarkTextAnchor}
                          onChange={(val) => setWatermarkTextAnchor(val as WatermarkAnchor)}
                          disabled={isExporting}
                          className="w-full"
                        />
                        <div>
                          <Slider
                            label={t('export.watermark.fontSize')}
                            min={1}
                            max={20}
                            step={1}
                            value={watermarkFontSize}
                            onChange={(e) => setWatermarkFontSize(Number(e.target.value))}
                            disabled={isExporting}
                            defaultValue={4}
                          />
                          <Slider
                            label={t('export.watermark.opacity')}
                            min={0}
                            max={100}
                            step={1}
                            value={watermarkTextOpacity}
                            onChange={(e) => setWatermarkTextOpacity(Number(e.target.value))}
                            disabled={isExporting}
                            defaultValue={75}
                          />
                          <ColorField
                            label={t('export.watermark.color')}
                            color={watermarkTextColor}
                            field={watermarkTextColorField}
                            onColorChange={setWatermarkTextColor}
                            disabled={isExporting}
                          />
                        </div>
                        {watermarkText.trim() && (
                          <WatermarkPreview
                            imageAspectRatio={imageAspectRatio}
                            watermarkImageAspectRatio={1}
                            watermarkPath={null}
                            anchor={watermarkTextAnchor}
                            scale={10}
                            spacing={0}
                            opacity={watermarkTextOpacity}
                            text={watermarkText}
                            textColor={watermarkTextColor}
                            textFontSize={watermarkFontSize}
                          />
                        )}
                      </div>
                    </div>
                  )}
                </Section>
              </>
            )}

            <div>
              <Text variant={TextVariants.heading} className="mb-2">
                {t('export.sections.advanced')}
              </Text>
              <div className="bg-surface rounded-xl overflow-hidden">
                <button
                  onClick={() => setIsAdvancedExpanded(!isAdvancedExpanded)}
                  disabled={isExporting}
                  className="w-full flex items-center justify-between p-3.5 hover:bg-card-active transition-colors"
                >
                  <Text
                    as="span"
                    variant={TextVariants.label}
                    color={TextColors.primary}
                    className="flex items-center gap-2"
                  >
                    <Settings size={16} /> {t('export.advanced.title')}
                  </Text>
                  <Text color={TextColors.secondary}>
                    {isAdvancedExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </Text>
                </button>
                <AnimatePresence initial={false}>
                  {isAdvancedExpanded && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="px-4 pb-4 pt-2 border-t border-surface/50 flex flex-col gap-4">
                        <Switch
                          label={t('export.advanced.preserveFolders')}
                          checked={preserveFolders}
                          onChange={setPreserveFolders}
                          disabled={isExporting}
                        />
                        {fileFormat !== FileFormats.Cube && (
                          <>
                            <Switch
                              checked={preserveTimestamps}
                              disabled={isExporting}
                              label={t('export.advanced.preserveTimestamps')}
                              onChange={setPreserveTimestamps}
                            />
                            <Switch
                              label={t('export.advanced.exportMasks')}
                              checked={exportMasks}
                              onChange={setExportMasks}
                              disabled={isExporting}
                            />
                          </>
                        )}
                        {[FileFormats.Jpeg, FileFormats.Png, FileFormats.Tiff].includes(fileFormat as FileFormats) && (
                          <div className="flex items-center gap-2">
                            <Text variant={TextVariants.label} className="flex-1">
                              {t('export.file.resolution')}
                            </Text>
                            <ValidatedNumberInput
                              ariaLabel={t('export.file.resolution')}
                              disabled={isExporting}
                              field={dpiField}
                              max={MAX_EXPORT_DPI}
                            />
                            <Text variant={TextVariants.label}>{t('export.file.dpi')}</Text>
                          </div>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </>
        ) : (
          <div className="flex items-center justify-center h-full">
            <Text
              variant={TextVariants.heading}
              color={TextColors.secondary}
              weight={TextWeights.normal}
              className="text-center"
            >
              {isLibraryContext ? t('export.status.noImagesSelected') : t('export.status.noImageSelected')}
            </Text>
          </div>
        )}
      </div>

      <div className="p-3 border-t border-surface shrink-0 space-y-2">
        {unfinishedExportJob && !isExporting && (
          <div className="rounded-md border border-yellow-500/30 bg-yellow-500/10 p-2.5 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle size={14} className="text-yellow-500 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0 space-y-0.5">
                <Text as="div" variant={TextVariants.small} color={TextColors.primary}>
                  {t('export.resume.bannerDetail', {
                    done: unfinishedExportJob.doneCount,
                    total: unfinishedExportJob.totalCount,
                    remaining: unfinishedExportJob.pendingCount + unfinishedExportJob.failedCount,
                  })}
                </Text>
                {unfinishedExportJob.firstError && (
                  <Text as="div" variant={TextVariants.small} color={TextColors.secondary} className="break-words">
                    {unfinishedExportJob.firstError}
                  </Text>
                )}
              </div>
            </div>
            <div className="flex gap-2">
              <Button
                className="flex-1 rounded-md h-8 text-sm justify-center bg-yellow-500/20 text-yellow-400 shadow-none"
                onClick={handleResumeExport}
              >
                <RotateCcw size={14} className="mr-1" /> {t('export.resume.resume')}
              </Button>
              <Button
                className="flex-1 rounded-md h-8 text-sm justify-center bg-surface text-text-secondary shadow-none"
                onClick={handleDiscardExportJob}
              >
                {t('export.resume.discard')}
              </Button>
            </div>
          </div>
        )}
        <Text as="div" variant={TextVariants.small} color={TextColors.primary} className="text-center">
          {isEstimating ? (
            <span className="italic">{t('export.status.estimatingSize')}</span>
          ) : estimatedSize !== null ? (
            <span>
              {numImages > 1
                ? t('export.status.estimatedTotalSize', { size: formatBytes(estimatedSize, t) }) ||
                  t('export.status.estimatedSize', { size: formatBytes(estimatedSize, t) })
                : t('export.status.estimatedSize', { size: formatBytes(estimatedSize, t) })}
              {numImages > 1 && ` (~${formatBytes(estimatedSize / numImages, t)})`}
            </span>
          ) : null}
        </Text>
        <motion.div
          whileTap={!(isCancelling || (status !== Status.Exporting && !canExport)) ? { scale: 0.98 } : undefined}
          transition={{ type: 'spring', stiffness: 400, damping: 17 }}
          className="w-full"
        >
          <Button
            className={`group rounded-md h-11 w-full flex items-center text-md font-bold! justify-center transition-colors ${
              status === Status.Exporting
                ? 'bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 shadow-none'
                : status === Status.Cancelling
                  ? 'bg-yellow-500/20 text-yellow-400 shadow-none'
                  : status === Status.Success
                    ? 'bg-green-500/70 text-white shadow-none'
                    : status === Status.Error
                      ? 'bg-red-500/20 text-red-400 shadow-none'
                      : status === Status.Cancelled
                        ? 'bg-yellow-500/20 text-yellow-400 shadow-none'
                        : ''
            }`}
            disabled={isCancelling || (status !== Status.Exporting && !canExport)}
            onClick={status === Status.Exporting ? handleCancel : handleExport}
            size="lg"
          >
            {status === Status.Exporting ? (
              <>
                <span className="flex items-center group-hover:hidden">
                  <Loader size={18} className="animate-spin mr-2" />
                  {progress.total > 1
                    ? t('export.status.exportingProgress', { current: progress.current, total: progress.total })
                    : t('export.status.exporting')}
                </span>
                <span className="hidden items-center group-hover:flex">
                  <X size={18} className="mr-2" />
                  {t('export.status.cancelExport')}
                </span>
              </>
            ) : status === Status.Cancelling ? (
              <>
                <Loader size={18} className="animate-spin mr-2" /> {t('export.status.cancelling')}
              </>
            ) : status === Status.Success ? (
              <>
                <CheckCircle size={18} className="mr-2" /> {t('export.status.success')}
              </>
            ) : status === Status.Error ? (
              <>
                <XCircle size={18} className="mr-2" /> {errorMessage || t('export.status.failed')}
              </>
            ) : status === Status.Cancelled ? (
              <>
                <Ban size={18} className="mr-2" /> {t('export.status.cancelled')}
              </>
            ) : (
              <>
                <FileInput size={18} className="mr-2" />{' '}
                {numImages > 1
                  ? t('export.status.exportMultiple', { count: numImages, label: itemLabelPlural })
                  : t('export.status.exportSingle', { label: itemLabel })}
              </>
            )}
          </Button>
        </motion.div>
      </div>
    </div>
  );
}
