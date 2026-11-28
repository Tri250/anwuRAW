import { useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import debounce from 'lodash.debounce';
import { toast } from 'react-toastify';
import { useTranslation } from 'react-i18next';
import { TFunction } from 'i18next';
import { SignalHigh, SignalLow, SignalMedium } from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { useLibraryStore } from '../store/useLibraryStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { useProcessStore } from '../store/useProcessStore';
import { useUIStore } from '../store/useUIStore';
import {
  Adjustments,
  AutoAdjustMode,
  INITIAL_ADJUSTMENTS,
  COPYABLE_ADJUSTMENT_KEYS,
  PasteMode,
  LensAdjustment,
  getActiveTools,
  getToolOwnersForKeys,
  mergeActiveTools,
  normalizeLoadedAdjustments,
  setToolActive,
} from '../utils/adjustments';
import { calculateAutoCropForRotation, calculateCenteredCrop } from '../utils/cropUtils';
import { materializeRecipe } from '../utils/masterRecipes';
import { CompareMode, Invokes, Option, SelectedImage } from '../components/ui/AppProperties';
import { globalImageCache } from '../utils/ImageLRUCache';

export const debouncedSetHistory = debounce((newAdj: Adjustments) => {
  useEditorStore.getState().pushHistory(newAdj);
}, 500);

export const debouncedSave = debounce((path: string, adjustmentsToSave: Adjustments) => {
  invoke(Invokes.SaveMetadataAndUpdateThumbnail, { path, adjustments: adjustmentsToSave }).catch((err) => {
    console.error('Auto-save failed:', err);
    toast.error(`Failed to save changes: ${err}`);
  });
}, 300);

const AUTO_ADJUST_MODE_ICONS: Record<AutoAdjustMode, any> = {
  [AutoAdjustMode.Subtle]: SignalLow,
  [AutoAdjustMode.Normal]: SignalMedium,
  [AutoAdjustMode.Strong]: SignalHigh,
};

export const buildAutoAdjustModeOptions = (t: TFunction, onSelect: (mode: AutoAdjustMode) => void): Option[] =>
  Object.values(AutoAdjustMode).map((mode) => ({
    label: t(`contextMenus.autoAdjustModes.${mode}`),
    icon: AUTO_ADJUST_MODE_ICONS[mode],
    onClick: () => onSelect(mode),
  }));

const waitForImageReady = (path: string) =>
  new Promise<boolean>((resolve) => {
    const unsubscribe = useEditorStore.subscribe((state) => {
      if (state.selectedImage?.path !== path) {
        unsubscribe();
        resolve(false);
      } else if (state.selectedImage.isReady) {
        unsubscribe();
        resolve(true);
      }
    });
  });

export const withRotation = (adjustments: Adjustments, image: SelectedImage | null, rotation: number): Adjustments => ({
  ...adjustments,
  rotation,
  crop:
    image?.width && image?.height
      ? calculateAutoCropForRotation(
          image.width,
          image.height,
          adjustments.orientationSteps || 0,
          adjustments.aspectRatio,
          rotation,
          adjustments.crop,
          rotation - (adjustments.rotation || 0),
        )
      : adjustments.crop,
});

const ORIGINAL_PRESERVED_KEYS: Array<keyof Adjustments> = [
  'baselineExposure',
  'crop',
  'rotation',
  'flipHorizontal',
  'flipVertical',
  'orientationSteps',
  'aspectRatio',
  'transformDistortion',
  'transformVertical',
  'transformHorizontal',
  'transformRotate',
  'transformAspect',
  'transformScale',
  'transformXOffset',
  'transformYOffset',
  'lensDistortionAmount',
  'lensVignetteAmount',
  'lensTcaAmount',
  'lensDistortionParams',
  'lensMaker',
  'lensModel',
  'lensDistortionEnabled',
  'lensTcaEnabled',
  'lensVignetteEnabled',
];

export const getOriginalAdjustments = (adjustments: Adjustments): Adjustments => {
  const original = { ...INITIAL_ADJUSTMENTS };
  ORIGINAL_PRESERVED_KEYS.forEach((key) => {
    (original as any)[key] = adjustments[key];
  });
  return original;
};

const getCompareState = (mode: CompareMode, adjustments: Adjustments) =>
  mode === 'toggle'
    ? { showOriginal: true, previewOverride: getOriginalAdjustments(adjustments), compareView: 'off' as const }
    : { showOriginal: false, previewOverride: null, compareView: mode };

export const reloadAdjustmentsForPaths = async (paths: string[]) => {
  const { selectedImage, setEditor, resetHistory } = useEditorStore.getState();
  const { libraryActivePath, setLibrary } = useLibraryStore.getState();
  if (selectedImage && paths.includes(selectedImage.path)) {
    const meta: any = await invoke(Invokes.LoadMetadata, { path: selectedImage.path });
    if (meta.adjustments && !meta.adjustments.is_null) {
      const normalized = normalizeLoadedAdjustments(meta.adjustments);
      setEditor({ adjustments: normalized });
      resetHistory(normalized);
    }
  }
  if (libraryActivePath && paths.includes(libraryActivePath)) {
    const meta: any = await invoke(Invokes.LoadMetadata, { path: libraryActivePath });
    if (meta.adjustments && !meta.adjustments.is_null) {
      setLibrary({ libraryActiveAdjustments: normalizeLoadedAdjustments(meta.adjustments) });
    }
  }
};

export function useEditorActions() {
  const { t } = useTranslation();
  const setEditor = useEditorStore((s) => s.setEditor);

  const setAdjustments = useCallback(
    (value: Partial<Adjustments> | ((prev: Adjustments) => Adjustments)) => {
      setEditor((state) => {
        const prev = state.adjustments;
        const newAdjustments = typeof value === 'function' ? value(prev) : { ...prev, ...value };
        if (newAdjustments === prev) return state;
        debouncedSetHistory(newAdjustments);
        return {
          adjustments: newAdjustments,
          ...(state.showOriginal ? { showOriginal: false, previewOverride: null } : {}),
        };
      });
    },
    [setEditor],
  );

  const handleRotate = useCallback(
    (degrees: number) => {
      const { selectedImage, adjustments } = useEditorStore.getState();
      const increment = degrees > 0 ? 1 : 3;
      const newAspectRatio = adjustments.aspectRatio ? 1 / adjustments.aspectRatio : adjustments.aspectRatio;
      const newOrientationSteps = ((adjustments.orientationSteps || 0) + increment) % 4;
      const newCrop =
        selectedImage?.width && selectedImage?.height
          ? calculateCenteredCrop(selectedImage.width, selectedImage.height, newOrientationSteps, newAspectRatio)
          : null;

      setAdjustments((prev) => ({
        ...prev,
        aspectRatio: newAspectRatio,
        orientationSteps: newOrientationSteps,
        rotation: 0,
        crop: newCrop,
      }));
    },
    [setAdjustments],
  );

  const handleAutoAdjustments = useCallback(
    async (mode: AutoAdjustMode = AutoAdjustMode.Normal) => {
      const selectedImage = useEditorStore.getState().selectedImage;
      if (!selectedImage?.isReady) return;
      try {
        const autoAdjustments: Adjustments = await invoke(Invokes.CalculateAutoAdjustments, {
          jsAdjustments: useEditorStore.getState().adjustments,
          mode,
        });
        if (useEditorStore.getState().selectedImage?.path !== selectedImage.path) return;
        setAdjustments((prev: Adjustments) => ({
          ...prev,
          ...autoAdjustments,
          activeTools: mergeActiveTools(prev, autoAdjustments),
        }));
      } catch (err) {
        toast.error(t('contextMenus.toasts.failedApplyAuto', { err: String(err) }));
      }
    },
    [setAdjustments, t],
  );

  const handleAutoStraighten = useCallback(async () => {
    const { selectedImage, isAutoStraightening } = useEditorStore.getState();
    if (!selectedImage || isAutoStraightening) return;
    setEditor({ isAutoStraightening: true });
    try {
      if (!selectedImage.isReady && !(await waitForImageReady(selectedImage.path))) return;
      const rotation: number | null = await invoke(Invokes.CalculateAutoStraighten, {
        jsAdjustments: useEditorStore.getState().adjustments,
      });
      const loadedImage = useEditorStore.getState().selectedImage;
      if (loadedImage?.path !== selectedImage.path) return;
      if (rotation === null) {
        toast.info(t('editor.crop.autoStraightenNoLines'));
        return;
      }
      setEditor({ liveRotation: null, isStraightenActive: false });
      setAdjustments((prev: Adjustments) => withRotation(prev, loadedImage, rotation));
    } catch (err) {
      toast.error(t('editor.crop.autoStraightenFailed', { error: String(err) }));
    } finally {
      setEditor({ isAutoStraightening: false });
    }
  }, [setAdjustments, setEditor, t]);

  const toggleCompare = useCallback(() => {
    const mode = useSettingsStore.getState().appSettings?.compareMode ?? 'toggle';
    setEditor((state) =>
      state.showOriginal || state.compareView !== 'off'
        ? { showOriginal: false, previewOverride: null, compareView: 'off' }
        : getCompareState(mode, state.adjustments),
    );
  }, [setEditor]);

  const selectCompareMode = useCallback(
    (mode: CompareMode) => {
      const { appSettings, handleSettingsChange } = useSettingsStore.getState();
      if (appSettings) handleSettingsChange({ ...appSettings, compareMode: mode });
      setEditor((state) => getCompareState(mode, state.adjustments));
    },
    [setEditor],
  );

  const handleLutSelect = useCallback(
    async (path: string, isSceneReferred: boolean = true) => {
      const isAndroid = useSettingsStore.getState().osPlatform === 'android';
      try {
        const result: { size: number } = await invoke('load_and_parse_lut', { path });
        const name =
          isAndroid && path.startsWith('content://')
            ? await invoke<string>('resolve_android_content_uri_name', { uriStr: path })
            : path.split(/[\\/]/).pop() || 'LUT';
        setAdjustments((prev: Adjustments) => ({
          // 配方激活时直接选其它 LUT = 换 look：先把当前有效值物化为逻辑值，
          // 再摘除配方身份（RawLab: removing a recipe materializes owned fields）。
          ...(prev.recipeId ? materializeRecipe(prev) : prev),
          lutPath: path,
          lutName: name,
          lutSize: result.size,
          lutIntensity: 100,
          lutIsSceneReferred: isSceneReferred,
          activeTools: setToolActive(getActiveTools(prev), 'lut', true),
        }));
      } catch (err) {
        toast.error(`${t('ui.lut.loadFailed')}: ${err}`);
      }
    },
    [setAdjustments, t],
  );

  const setLutPreviewOverride = useCallback(
    (path: string | null, isSceneReferred: boolean = true) => {
      setEditor((state) => {
        if (!path) return { previewOverride: null };
        const name = path.split(/[\\/]/).pop() || 'LUT';
        return {
          previewOverride: {
            ...state.adjustments,
            lutPath: path,
            lutName: name,
            lutIntensity: state.adjustments.lutIntensity,
            lutIsSceneReferred: isSceneReferred,
          },
        };
      });
    },
    [setEditor],
  );

  // Generic preview override (e.g. master-recipe card hover): renders a full
  // adjustment snapshot without touching the committed adjustments, unlike the
  // LUT-only setLutPreviewOverride.
  const setPreviewOverride = useCallback(
    (override: Adjustments | null) => {
      setEditor({ previewOverride: override });
    },
    [setEditor],
  );

  const handleResetAdjustments = useCallback(
    (paths?: string[]) => {
      const { multiSelectedPaths, libraryActivePath, setLibrary } = useLibraryStore.getState();
      const { selectedImage, resetHistory } = useEditorStore.getState();
      const pathsToReset = paths || multiSelectedPaths;
      if (pathsToReset.length === 0) return;

      pathsToReset.forEach((p) => globalImageCache.delete(p));
      debouncedSetHistory.cancel();

      invoke(Invokes.ResetAdjustmentsForPaths, { paths: pathsToReset })
        .then(() => {
          if (libraryActivePath && pathsToReset.includes(libraryActivePath))
            setLibrary({ libraryActiveAdjustments: { ...INITIAL_ADJUSTMENTS } });
          if (selectedImage && pathsToReset.includes(selectedImage.path)) {
            const resetData = { ...INITIAL_ADJUSTMENTS, aiPatches: [] };
            resetHistory(resetData);
            setEditor({ adjustments: resetData });
          }
        })
        .catch((err) => toast.error(`Failed to reset adjustments: ${err}`));
    },
    [setEditor],
  );

  const handleAutoLensCorrection = useCallback(
    (paths?: string[]) => {
      const { multiSelectedPaths } = useLibraryStore.getState();
      const { selectedImage } = useEditorStore.getState();

      const pathsToUpdate =
        paths && paths.length > 0
          ? paths
          : multiSelectedPaths.length > 0
            ? multiSelectedPaths
            : selectedImage
              ? [selectedImage.path]
              : [];

      if (pathsToUpdate.length === 0) return;

      pathsToUpdate.forEach((p) => globalImageCache.delete(p));

      invoke(Invokes.ApplyAutoLensCorrectionToPaths, { paths: pathsToUpdate })
        .then(() => reloadAdjustmentsForPaths(pathsToUpdate))
        .catch((err) => toast.error(t('contextMenus.toasts.failedLensCorrection', { err: String(err) })));
    },
    [t],
  );

  const handleAutoStraightenPaths = useCallback(
    (paths: string[]) => {
      const { selectedImage } = useEditorStore.getState();
      const editingPath = useUIStore.getState().activeView === 'editor' ? selectedImage?.path : undefined;
      const batchPaths = paths.filter((path) => path !== editingPath);
      if (batchPaths.length < paths.length) {
        handleAutoStraighten();
      }
      if (batchPaths.length === 0) return;
      batchPaths.forEach((p) => globalImageCache.delete(p));
      invoke(Invokes.ApplyAutoStraightenToPaths, { paths: batchPaths })
        .then(() => reloadAdjustmentsForPaths(batchPaths))
        .catch((err) => toast.error(t('editor.crop.autoStraightenFailed', { error: String(err) })));
    },
    [handleAutoStraighten, t],
  );

  const handleEnableAdjustments = useCallback(
    (paths: string[], patch: Partial<Adjustments>, enabledTools: string[] = []) => {
      const { selectedImage } = useEditorStore.getState();
      const editingPath = useUIStore.getState().activeView === 'editor' ? selectedImage?.path : undefined;
      const batchPaths = paths.filter((path) => path !== editingPath);
      if (batchPaths.length < paths.length) {
        setAdjustments((prev: Adjustments) => {
          const nextPatch: Partial<Adjustments> = enabledTools.length
            ? {
                ...patch,
                activeTools: enabledTools.reduce((tools, id) => setToolActive(tools, id, true), getActiveTools(prev)),
              }
            : patch;
          return { ...prev, ...nextPatch };
        });
      }
      if (batchPaths.length === 0) return;
      batchPaths.forEach((p) => globalImageCache.delete(p));
      // 批量写入时只携带需要激活的工具键，由后端逐文件与已有 activeTools 合并，
      // 避免把当前图片的完整工具状态强加给选区内其它图片。
      const batchPatch: Partial<Adjustments> = enabledTools.length
        ? { ...patch, activeTools: Object.fromEntries(enabledTools.map((id) => [id, true])) }
        : patch;
      invoke(Invokes.ApplyAdjustmentsToPaths, { paths: batchPaths, adjustments: batchPatch })
        .then(() => reloadAdjustmentsForPaths(batchPaths))
        .catch((err) => toast.error(t('contextMenus.toasts.failedApplyAdjustments', { err: String(err) })));
    },
    [setAdjustments, t],
  );

  const handleCopyAdjustments = useCallback(
    async (pathOrEvent?: string | any) => {
      const pathOverride = typeof pathOrEvent === 'string' ? pathOrEvent : undefined;
      const { selectedImage, adjustments } = useEditorStore.getState();
      const { libraryActivePath, multiSelectedPaths } = useLibraryStore.getState();
      let sourceAdjustments: any = null;

      const editingPath = useUIStore.getState().activeView === 'editor' ? selectedImage?.path : undefined;
      const pathToCopyFrom =
        pathOverride || editingPath || libraryActivePath || multiSelectedPaths[0] || selectedImage?.path;

      if (selectedImage && pathToCopyFrom === selectedImage.path) {
        sourceAdjustments = adjustments;
      } else if (pathToCopyFrom) {
        try {
          const meta: any = await invoke(Invokes.LoadMetadata, { path: pathToCopyFrom });
          if (meta?.adjustments && !meta.adjustments.is_null) {
            sourceAdjustments = normalizeLoadedAdjustments(meta.adjustments);
          } else {
            sourceAdjustments = INITIAL_ADJUSTMENTS;
          }
        } catch (err) {
          toast.error(t('contextMenus.toasts.failedLoadMetadataCopy', { err: String(err) }));
          return;
        }
      }

      if (!sourceAdjustments) return;

      const adjustmentsToCopy: any = {};

      for (const key of COPYABLE_ADJUSTMENT_KEYS) {
        if (Object.prototype.hasOwnProperty.call(sourceAdjustments, key)) {
          adjustmentsToCopy[key] = structuredClone(sourceAdjustments[key]);
        }
      }
      useEditorStore.getState().setEditor({ copiedAdjustments: adjustmentsToCopy });
      useProcessStore.getState().setProcess({ isCopied: true });
    },
    [t],
  );

  const handlePasteAdjustments = useCallback(
    (paths?: string[]) => {
      const { copiedAdjustments, selectedImage } = useEditorStore.getState();
      const { multiSelectedPaths } = useLibraryStore.getState();
      const { appSettings } = useSettingsStore.getState();
      const { setProcess } = useProcessStore.getState();

      if (!copiedAdjustments || !appSettings) return;

      const { mode, includedAdjustments } = appSettings.copyPasteSettings ?? {
        mode: PasteMode.Merge,
        includedAdjustments: COPYABLE_ADJUSTMENT_KEYS,
      };
      const adjustmentsToApply: Partial<Adjustments> = {};

      for (const key of includedAdjustments) {
        if (Object.prototype.hasOwnProperty.call(copiedAdjustments, key)) {
          const value = copiedAdjustments[key as keyof Adjustments];
          if (mode === PasteMode.Merge) {
            const defaultValue = INITIAL_ADJUSTMENTS[key as keyof Adjustments];
            if (JSON.stringify(value) !== JSON.stringify(defaultValue))
              adjustmentsToApply[key as keyof Adjustments] = value;
          } else {
            adjustmentsToApply[key as keyof Adjustments] = value;
          }
        }
      }

      if (includedAdjustments.includes(LensAdjustment.LensMaker)) {
        if (!adjustmentsToApply.lensMaker) {
          adjustmentsToApply.lensDistortionParams = null;
        }
      }

      if (Object.keys(adjustmentsToApply).length === 0) {
        setProcess({ isPasted: true });
        return;
      }

      // 粘贴值在 GPU 端受 owning tool 门控（is_tool_active）：为非默认值键显式
      // 启用对应工具，避免目标图工具被关闭时粘贴值被静默吞掉。后端
      // apply_adjustments_to_paths 会将 activeTools 逐工具合并进已有状态。
      const toolsToEnable = getToolOwnersForKeys(
        Object.keys(adjustmentsToApply).filter(
          (key) =>
            JSON.stringify(adjustmentsToApply[key as keyof Adjustments]) !==
            JSON.stringify(INITIAL_ADJUSTMENTS[key as keyof Adjustments]),
        ),
      );
      if (toolsToEnable.length > 0) {
        adjustmentsToApply.activeTools = Object.fromEntries(toolsToEnable.map((id) => [id, true]));
      }

      const pathsToUpdate =
        paths || (multiSelectedPaths.length > 0 ? multiSelectedPaths : selectedImage ? [selectedImage.path] : []);
      if (pathsToUpdate.length === 0) return;

      pathsToUpdate.forEach((p) => globalImageCache.delete(p));

      const openPath = selectedImage && pathsToUpdate.includes(selectedImage.path) ? selectedImage.path : null;
      if (openPath) {
        debouncedSave.flush();
      }

      invoke(Invokes.ApplyAdjustmentsToPaths, { paths: pathsToUpdate, adjustments: adjustmentsToApply })
        .then(async () => {
          if (!openPath) return;
          const meta: any = await invoke(Invokes.LoadMetadata, { path: openPath });
          if (!meta.adjustments || useEditorStore.getState().selectedImage?.path !== openPath) return;

          const pastedKeys = [...Object.keys(adjustmentsToApply), 'lensMaker', 'lensModel', 'lensDistortionParams'];
          const pasted = Object.fromEntries(pastedKeys.map((key) => [key, meta.adjustments[key]]));
          setAdjustments((prev: any) => ({ ...prev, ...pasted }));
        })
        .catch((err) => toast.error(t('contextMenus.toasts.failedPaste', { err: String(err) })));

      setProcess({ isPasted: true });
    },
    [setAdjustments, t],
  );

  const handleZoomChange = useCallback((zoomValue: number, fitToWindow: boolean = false) => {
    const { originalSize, baseRenderSize, adjustments } = useEditorStore.getState();
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    let targetZoomPercent: number;

    const orientationSteps = adjustments.orientationSteps || 0;
    const isSwapped = orientationSteps === 1 || orientationSteps === 3;
    const effectiveOriginalWidth = isSwapped ? originalSize.height : originalSize.width;
    const effectiveOriginalHeight = isSwapped ? originalSize.width : originalSize.height;

    if (fitToWindow) {
      if (
        effectiveOriginalWidth > 0 &&
        effectiveOriginalHeight > 0 &&
        baseRenderSize.width > 0 &&
        baseRenderSize.height > 0
      ) {
        const originalAspect = effectiveOriginalWidth / effectiveOriginalHeight;
        const baseAspect = baseRenderSize.width / baseRenderSize.height;
        targetZoomPercent =
          originalAspect > baseAspect
            ? baseRenderSize.width / effectiveOriginalWidth
            : baseRenderSize.height / effectiveOriginalHeight;
      } else {
        targetZoomPercent = 1.0;
      }
    } else {
      targetZoomPercent = zoomValue / dpr;
    }

    targetZoomPercent = Math.max(0.1 / dpr, Math.min(2.0, targetZoomPercent));

    let transformZoom = 1.0;
    if (
      effectiveOriginalWidth > 0 &&
      effectiveOriginalHeight > 0 &&
      baseRenderSize.width > 0 &&
      baseRenderSize.height > 0
    ) {
      const originalAspect = effectiveOriginalWidth / effectiveOriginalHeight;
      const baseAspect = baseRenderSize.width / baseRenderSize.height;
      if (originalAspect > baseAspect) {
        transformZoom = (targetZoomPercent * effectiveOriginalWidth) / baseRenderSize.width;
      } else {
        transformZoom = (targetZoomPercent * effectiveOriginalHeight) / baseRenderSize.height;
      }
    }
    useEditorStore.getState().setEditor({ zoom: transformZoom });
  }, []);

  return {
    setAdjustments,
    handleRotate,
    handleAutoAdjustments,
    handleAutoStraighten,
    handleAutoStraightenPaths,
    handleLutSelect,
    setLutPreviewOverride,
    setPreviewOverride,
    handleResetAdjustments,
    handleAutoLensCorrection,
    handleEnableAdjustments,
    handleCopyAdjustments,
    handlePasteAdjustments,
    handleZoomChange,
    toggleCompare,
    selectCompareMode,
  };
}
