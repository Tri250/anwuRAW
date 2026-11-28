import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Film, Palette, Sparkles, X } from 'lucide-react';
import { toast } from 'react-toastify';
import LUTControl from '../ui/LUTControl';
import Slider from '../ui/Slider';
import Text from '../ui/Text';
import { TextColors, TextVariants, TextWeights } from '../../types/typography';
import { Adjustments, getActiveTools } from '../../utils/adjustments';
import {
  MASTER_LUT_IS_SCENE_REFERRED,
  MASTER_RECIPES,
  MasterRecipe,
  RECIPE_INTENSITY_DEFAULT,
  RECIPE_INTENSITY_MAX,
  RecipeAdjustmentPatch,
  buildRecipeApplyPatch,
  localizedRecipeName,
  masterLutBaseName,
  masterRecipeArtworkUrl,
  materializeRecipe,
  recipeStrengthPatch,
  resolveMasterLutEntry,
  snapshotRecipeOwnedAdjustments,
} from '../../utils/masterRecipes';
import { useEditorStore } from '../../store/useEditorStore';
import { useEditorActions } from '../../hooks/useEditorActions';

interface MasterRecipesModalProps {
  isOpen: boolean;
  onClose(): void;
}

interface LutEntry {
  name: string;
  path: string;
  isBuiltIn: boolean;
  isSceneReferred: boolean;
}

type RecipeTab = 'master' | 'film';

const snapshotAdjustments = snapshotRecipeOwnedAdjustments;

export default function MasterRecipesModal({ isOpen, onClose }: MasterRecipesModalProps) {
  const { t } = useTranslation();
  const selectedImage = useEditorStore((state) => state.selectedImage);
  const adjustments = useEditorStore((state) => state.adjustments);
  const setEditor = useEditorStore((state) => state.setEditor);
  const { setAdjustments, handleLutSelect, setLutPreviewOverride, setPreviewOverride } = useEditorActions();

  const [tab, setTab] = useState<RecipeTab>('master');
  const [luts, setLuts] = useState<Array<LutEntry>>([]);
  const [isLoadingLuts, setIsLoadingLuts] = useState(false);
  const [activeRecipeId, setActiveRecipeId] = useState<string | null>(null);
  const [intensity, setIntensity] = useState(RECIPE_INTENSITY_DEFAULT);
  const previousAdjustments = useRef<RecipeAdjustmentPatch | null>(null);

  const currentImagePath = selectedImage?.path ?? null;

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    let isCancelled = false;
    setIsLoadingLuts(true);
    invoke<Array<LutEntry>>('list_master_luts')
      .then((entries) => {
        if (!isCancelled) {
          setLuts(entries);
        }
      })
      .catch((error) => {
        console.error('Failed to list LUTs for master recipes:', error);
      })
      .finally(() => {
        if (!isCancelled) {
          setIsLoadingLuts(false);
        }
      });
    return () => {
      isCancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    // Reset recipe state ONLY on image switch: closing/reopening the modal
    // must not clear the active recipe, otherwise re-clicking the same recipe
    // snapshots its own already-applied values as the undo baseline and the
    // recipe can never be properly toggled off.
    if (!currentImagePath) {
      return;
    }
    setActiveRecipeId(null);
    previousAdjustments.current = null;
    setIntensity(RECIPE_INTENSITY_DEFAULT);
  }, [currentImagePath]);

  useEffect(() => {
    // 照片带持久化配方时（重开/换图后首次打开）回显激活项与强度；store 与
    // 组件态不一致（如撤销掉配方）时以 store 为准，实时强度模型下配方身份
    // 随 sidecar 保存。
    if (!isOpen || !currentImagePath) {
      return;
    }
    const stored = useEditorStore.getState().adjustments;
    const storedId = stored.recipeId ?? null;
    if (storedId === (activeRecipeId ?? null)) {
      return;
    }
    setActiveRecipeId(storedId);
    setIntensity(
      storedId
        ? Math.min(RECIPE_INTENSITY_MAX, Math.max(0, Math.round(stored.recipeStrength ?? 100)))
        : RECIPE_INTENSITY_DEFAULT,
    );
    if (!storedId) {
      previousAdjustments.current = null;
    }
  }, [isOpen, activeRecipeId, currentImagePath]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen) {
      return;
    }
    // Hover previews must not leak past modal close: the hovered card unmounts
    // without a mouseleave, which would leave previewOverride stuck on.
    const { showOriginal } = useEditorStore.getState();
    if (!showOriginal) {
      setLutPreviewOverride(null);
      setPreviewOverride(null);
    }
  }, [isOpen, setLutPreviewOverride, setPreviewOverride]);

  const activeRecipe = useMemo(
    () => MASTER_RECIPES.find((recipe) => recipe.id === activeRecipeId) ?? null,
    [activeRecipeId],
  );

  /** 解析并预验证配方 LUT；失败返回 null（调用方提示 missingLut）。 */
  const resolveRecipeLut = useCallback(
    async (recipe: MasterRecipe) => {
      const entry = resolveMasterLutEntry(recipe, luts);
      if (!entry) {
        return null;
      }
      try {
        const parsed: { size: number } = await invoke('load_and_parse_lut', { path: entry.path });
        return {
          path: entry.path,
          size: parsed.size,
          isSceneReferred: entry.isSceneReferred ?? MASTER_LUT_IS_SCENE_REFERRED,
        };
      } catch (error) {
        console.error('Master recipe LUT failed to load:', error);
        return null;
      }
    },
    [luts],
  );

  const handleApplyRecipe = useCallback(
    async (recipe: MasterRecipe) => {
      // Clear any hover preview first: it would keep overriding the render and
      // freeze the view on pre-click values while the intensity slider moves.
      setPreviewOverride(null);
      if (activeRecipeId === recipe.id) {
        const restore = previousAdjustments.current;
        if (restore) {
          setAdjustments((prev: Adjustments) => ({ ...prev, ...restore }));
        } else {
          // 载入即带配方的照片没有应用前快照：按 RawLab neutral 语义物化卸除。
          setAdjustments((prev: Adjustments) => (prev.recipeId ? materializeRecipe(prev) : prev));
        }
        previousAdjustments.current = null;
        setActiveRecipeId(null);
        setIntensity(RECIPE_INTENSITY_DEFAULT);
        return;
      }

      if (!activeRecipeId) {
        // Snapshot from the store at click time: the render closure can go
        // stale and would corrupt the toggle-off baseline.
        previousAdjustments.current = snapshotAdjustments(useEditorStore.getState().adjustments);
      }
      setActiveRecipeId(recipe.id);
      setIntensity(RECIPE_INTENSITY_DEFAULT);

      // 与胶片 LUT 选择一致：先把 LUT 解析进后端缓存并验证可用，再写入渲染状态。
      // 否则损坏的 LUT 只会在主渲染时加载失败，画面表现为异常甚至全黑。
      const lut = await resolveRecipeLut(recipe);
      if (!lut) {
        toast.warn(t('editor.masterRecipes.missingLut', { name: recipe.name }));
      }

      // 逻辑值 + 配方身份写入 store；强度是实时乘子，拖强度不冲掉手工微调。
      setAdjustments((prev: Adjustments) => ({
        ...prev,
        ...buildRecipeApplyPatch(recipe, getActiveTools(prev), lut),
      }));
    },
    [activeRecipeId, luts, resolveRecipeLut, setAdjustments, setPreviewOverride, t],
  );

  // Master recipe card hover preview (parity with the film tab's LUT hover):
  // renders the recipe on top of the current adjustments without committing.
  const handleRecipeHover = useCallback(
    (recipe: MasterRecipe | null) => {
      if (!recipe || recipe.id === activeRecipeId) {
        setPreviewOverride(null);
        return;
      }
      const entry = resolveMasterLutEntry(recipe, luts);
      const { adjustments: current } = useEditorStore.getState();
      setPreviewOverride({
        ...current,
        ...buildRecipeApplyPatch(recipe, getActiveTools(current), {
          path: entry?.path ?? '',
          size: 0,
          isSceneReferred: entry?.isSceneReferred ?? MASTER_LUT_IS_SCENE_REFERRED,
        }),
        lutPath: entry?.path ?? null,
        lutName: entry ? masterLutBaseName(recipe) : null,
        lutIntensity: RECIPE_INTENSITY_DEFAULT,
      } as Adjustments);
    },
    [activeRecipeId, luts, setPreviewOverride],
  );

  const handleIntensityChange = useCallback(
    (value: number) => {
      if (!activeRecipe) {
        return;
      }
      // 只改强度：渲染管线按 recipeStrength 实时换算配方控件，
      // 已保存的手工微调（逻辑值）不受影响（RawLab strength 语义）。
      setIntensity(value);
      setAdjustments((prev: Adjustments) => ({ ...prev, ...recipeStrengthPatch(value) }));
    },
    [activeRecipe, setAdjustments],
  );

  const handleDragStateChange = useCallback(
    (isDragging: boolean) => {
      setEditor({ isSliderDragging: isDragging });
    },
    [setEditor],
  );

  const handleFilmLutSelect = useCallback(
    (path: string, isBuiltIn: boolean, isSceneReferred: boolean) => {
      setLutPreviewOverride(null);
      void handleLutSelect(path, isSceneReferred).catch((error) => {
        console.error('Failed to apply film look:', error);
      });
      void isBuiltIn;
    },
    [handleLutSelect, setLutPreviewOverride],
  );

  const handleFilmLutHover = useCallback(
    (path: string | null, isSceneReferred = true) => {
      setLutPreviewOverride(path, isSceneReferred);
    },
    [setLutPreviewOverride],
  );

  const handleFilmLutClear = useCallback(() => {
    // 与 Effects 面板的 handleLutClear 保持一致：同时复位 lutSize/lutData，
    // 避免 sidecar 里残留上一个 LUT 的尺寸信息。配方激活时先把有效值物化
    // 再摘除身份（RawLab: removing a recipe materializes owned fields）。
    setAdjustments((prev: Adjustments) => ({
      ...(prev.recipeId ? materializeRecipe(prev) : prev),
      lutPath: null,
      lutName: null,
      lutData: null,
      lutSize: 0,
      lutIntensity: RECIPE_INTENSITY_DEFAULT,
      lutIsSceneReferred: false,
    }));
  }, [setAdjustments]);

  if (!isOpen) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        className="flex h-full max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-bg-primary shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-surface px-5 py-3">
          <div className="flex items-center gap-2">
            <Sparkles size={18} className="text-accent" />
            <Text variant={TextVariants.title}>{t('editor.masterRecipes.title')}</Text>
          </div>
          <button
            onClick={onClose}
            className="cursor-pointer rounded-full p-2 text-text-secondary transition-colors hover:bg-surface hover:text-text-primary"
            data-tooltip={t('editor.masterRecipes.close')}
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex shrink-0 gap-1 border-b border-surface px-4 py-2">
          {(
            [
              { id: 'master' as RecipeTab, icon: Palette, label: t('editor.masterRecipes.tabs.master') },
              { id: 'film' as RecipeTab, icon: Film, label: t('editor.masterRecipes.tabs.film') },
            ] as const
          ).map(({ id, icon: Icon, label }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
                tab === id ? 'bg-surface text-text-primary' : 'text-text-secondary hover:bg-surface/60'
              }`}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
        </div>

        <div className="grow overflow-y-auto p-4">
          {!selectedImage ? (
            <div className="flex h-full items-center justify-center">
              <Text variant={TextVariants.heading} color={TextColors.secondary} weight={TextWeights.normal}>
                {t('editor.ai.noImageSelected')}
              </Text>
            </div>
          ) : tab === 'master' ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {MASTER_RECIPES.map((recipe) => {
                const isActive = recipe.id === activeRecipeId;
                return (
                  <button
                    key={recipe.id}
                    onClick={() => void handleApplyRecipe(recipe)}
                    onMouseEnter={() => handleRecipeHover(recipe)}
                    onMouseLeave={() => handleRecipeHover(null)}
                    className={`group flex cursor-pointer flex-col overflow-hidden rounded-lg border text-left transition-colors ${
                      isActive ? 'border-accent bg-surface' : 'border-transparent bg-surface/50 hover:bg-surface'
                    }`}
                  >
                    <div className="relative aspect-square w-full overflow-hidden bg-bg-tertiary">
                      <img
                        src={masterRecipeArtworkUrl(recipe.id)}
                        alt={recipe.name}
                        className="h-full w-full object-cover"
                        draggable={false}
                        loading="lazy"
                      />
                      <AnimatePresence>
                        {isActive && (
                          <motion.span
                            initial={{ opacity: 0, scale: 0.8 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.8 }}
                            className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-accent text-button-text"
                          >
                            <Check size={14} />
                          </motion.span>
                        )}
                      </AnimatePresence>
                    </div>
                    <div className="p-2">
                      <Text color={TextColors.primary} weight={TextWeights.medium} className="truncate">
                        {localizedRecipeName(t, recipe)}
                      </Text>
                      <Text variant={TextVariants.small} color={TextColors.secondary} className="truncate">
                        {recipe.subtitle}
                      </Text>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <Text variant={TextVariants.small} color={TextColors.secondary}>
                {t('editor.masterRecipes.filmHint')}
              </Text>
              <LUTControl
                lutPath={adjustments.lutPath ?? null}
                lutName={adjustments.lutName ?? null}
                lutIntensity={adjustments.lutIntensity ?? RECIPE_INTENSITY_DEFAULT}
                onLutSelect={handleFilmLutSelect}
                onLutHover={handleFilmLutHover}
                onClear={handleFilmLutClear}
                onIntensityChange={(value: number) =>
                  setAdjustments((prev: Adjustments) => ({ ...prev, lutIntensity: value }))
                }
                onDragStateChange={handleDragStateChange}
              />
            </div>
          )}
        </div>

        <AnimatePresence>
          {tab === 'master' && activeRecipe && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: 'easeInOut' }}
              className="shrink-0 overflow-hidden border-t border-surface"
            >
              <div className="px-5 py-3">
                <Text variant={TextVariants.small} color={TextColors.secondary}>
                  {activeRecipe.summary}
                </Text>
                <div className="mt-2">
                  <Slider
                    label={t('editor.masterRecipes.amount')}
                    min={0}
                    max={RECIPE_INTENSITY_MAX}
                    step={1}
                    value={intensity}
                    defaultValue={RECIPE_INTENSITY_DEFAULT}
                    onChange={(event) => handleIntensityChange(Number(event.target.value))}
                    onDragStateChange={handleDragStateChange}
                    fillOrigin="min"
                  />
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {isLoadingLuts && (
          <div className="shrink-0 border-t border-surface px-5 py-2">
            <Text variant={TextVariants.small} color={TextColors.secondary}>
              {t('editor.masterRecipes.loadingLuts')}
            </Text>
          </div>
        )}
      </motion.div>
    </div>
  );
}
