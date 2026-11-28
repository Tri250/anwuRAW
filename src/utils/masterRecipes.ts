import recipeCatalog from './masterRecipes.json';
import type { Adjustments, Coord, Hsl, ActiveTools } from './adjustments';
import { INITIAL_ADJUSTMENTS, RECIPE_SCALAR_KEYS, RECIPE_REFINEMENT_KEYS, setToolActive } from './adjustments';
import type { TFunction } from 'i18next';

export { RECIPE_SCALAR_KEYS, RECIPE_REFINEMENT_KEYS };

/**
 * Master recipe catalog ported from RawLab (GPL-3.0-only, see
 * resources/licenses/RawLab-GPL-3.0.txt). Each recipe pairs a display-referred
 * 3D LUT with six tone/colour controls and eight HSL channels.
 *
 * Strength model (RawLab `recipeScale` parity): the store keeps the recipe's
 * LOGICAL control values plus `recipeId` / `recipeStrength` /
 * `recipeSettingsVersion`. Rendering multiplies the recipe-owned controls by
 * the strength (`toEffectiveAdjustments`), so dragging strength never
 * overwrites manual edits and 0% neutralises every recipe contribution.
 * Version gating mirrors RawLab: HSL follows strength from settings version 3,
 * the black/white point, vibrance, curve, grading wheels and clarity/dehaze
 * refinements from version 4.
 */
export interface MasterRecipeHsl {
  hue: Array<number>;
  lightness: Array<number>;
  saturation: Array<number>;
}

export interface MasterRecipeTone {
  blackPoint: number;
  whitePoint: number;
  vibrance: number;
}

export interface MasterRecipeAtmosphere {
  clarity: number;
  dehaze: number;
}

export interface MasterRecipeGradingStop {
  hue: number;
  saturation: number;
}

export interface MasterRecipeGrading {
  shadows: MasterRecipeGradingStop;
  midtones: MasterRecipeGradingStop;
  highlights: MasterRecipeGradingStop;
}

export interface MasterRecipeCurve {
  mode: string;
  points: Array<[number, number]>;
}

export interface MasterRecipeLegacyDefaults {
  contrastDelta: number;
  exposureDelta: number;
  highlightsDelta: number;
  saturationDelta: number;
  shadowsDelta: number;
  tintDelta: number;
}

export interface MasterRecipe {
  atmosphere?: MasterRecipeAtmosphere;
  contrastDelta: number;
  curve?: MasterRecipeCurve;
  exposureDelta: number;
  grading?: MasterRecipeGrading;
  highlightsDelta: number;
  hsl: MasterRecipeHsl;
  id: string;
  /**
   * Frozen pre-v4 catalog values (RawLab folds them into saved v2 records
   * once). Crystal has no legacy v2/v3 edits to migrate, so the field is
   * carried for catalog parity only and is intentionally not consumed.
   */
  legacyDefaults?: MasterRecipeLegacyDefaults;
  lutFileName: string;
  name: string;
  saturationDelta: number;
  settingsVersion?: number;
  shadowsDelta: number;
  subtitle: string;
  summary: string;
  tintDelta: number;
  tone?: MasterRecipeTone;
}

export const MASTER_RECIPES: Array<MasterRecipe> = recipeCatalog as Array<MasterRecipe>;

/** `Adjustments.exposure` is stored in slider units; the renderer multiplies by 0.8 to get EV. */
export const EXPOSURE_SLIDER_SCALE = 0.8;
/** `Adjustments.tint` is stored in relative units; the renderer multiplies by 1.5 to get tint counts. */
export const TINT_RELATIVE_SCALE = 1.5;
export const RECIPE_INTENSITY_DEFAULT = 100;
export const RECIPE_INTENSITY_MAX = 200;
export const MASTER_LUT_NAME_PREFIX = '大师·';

/** RawLab channel order is red, orange, yellow, green, aqua, blue, purple, magenta. */
const HSL_CHANNEL_KEYS = ['reds', 'oranges', 'yellows', 'greens', 'aquas', 'blues', 'purples', 'magentas'] as const;

type HslChannelKey = (typeof HSL_CHANNEL_KEYS)[number];

export type RecipeAdjustmentPatch = Partial<Adjustments>;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const IDENTITY_CURVE_POINTS: Array<Coord> = [
  { x: 0, y: 0 },
  { x: 255, y: 255 },
];

const buildIdentityCurves = (luma: Array<Coord>) => ({
  luma,
  red: IDENTITY_CURVE_POINTS.map((p: Coord) => ({ ...p })),
  green: IDENTITY_CURVE_POINTS.map((p: Coord) => ({ ...p })),
  blue: IDENTITY_CURVE_POINTS.map((p: Coord) => ({ ...p })),
});

const buildRecipeHsl = (hsl: MasterRecipeHsl): Hsl => {
  const result = {} as Hsl;
  HSL_CHANNEL_KEYS.forEach((key: HslChannelKey, index: number) => {
    result[key] = {
      hue: hsl.hue[index] ?? 0,
      saturation: hsl.saturation[index] ?? 0,
      luminance: hsl.lightness[index] ?? 0,
    };
  });
  return result;
};

/**
 * Converts a recipe into the LOGICAL (unscaled) control values written to the
 * store. Only the controls a recipe owns are returned, so unrelated sliders
 * keep their values. Strength is applied later, at render time, by
 * `toEffectiveAdjustments` (RawLab `recipeScale` semantics).
 */
export const recipeToLogicalAdjustments = (recipe: MasterRecipe): RecipeAdjustmentPatch => {
  const hsl = buildRecipeHsl(recipe.hsl);

  const patch: RecipeAdjustmentPatch = {
    exposure: recipe.exposureDelta / EXPOSURE_SLIDER_SCALE,
    shadows: recipe.shadowsDelta,
    highlights: recipe.highlightsDelta,
    contrast: recipe.contrastDelta,
    saturation: recipe.saturationDelta,
    tint: recipe.tintDelta / TINT_RELATIVE_SCALE,
    hsl,
  };

  // RawLab settings version 4 adds black/white point, vibrance, a custom luma
  // curve, three grading wheels and clarity/dehaze on top of the legacy six
  // controls (see docs/architecture/master-recipes.md in RawLab).
  if ((recipe.settingsVersion ?? 0) >= 4) {
    if (recipe.tone) {
      patch.blacks = clamp(recipe.tone.blackPoint, -100, 100);
      patch.whites = clamp(recipe.tone.whitePoint, -100, 100);
      patch.vibrance = clamp(recipe.tone.vibrance, -100, 100);
    }
    if (recipe.atmosphere) {
      patch.clarity = clamp(recipe.atmosphere.clarity, -100, 100);
      patch.dehaze = clamp(recipe.atmosphere.dehaze, -100, 100);
    }
    if (recipe.curve && recipe.curve.points.length >= 2) {
      // RawLab curve coordinates are 0..1; ours are 0..255.
      const luma: Array<Coord> = recipe.curve.points.slice(0, 16).map(([x, y]: [number, number]) => ({
        x: Math.round(clamp(x, 0, 1) * 255),
        y: Math.round(clamp(y, 0, 1) * 255),
      }));
      const recipeCurves = buildIdentityCurves(luma);
      patch.curveMode = 'point';
      patch.pointCurves = recipeCurves;
      patch.curves = recipeCurves;
    }
    if (recipe.grading) {
      const stop = (g?: MasterRecipeGradingStop) => ({
        hue: clamp(g?.hue ?? 0, 0, 360),
        saturation: clamp(g?.saturation ?? 0, 0, 100),
        luminance: 0,
      });
      patch.colorGrading = {
        ...INITIAL_ADJUSTMENTS.colorGrading,
        shadows: stop(recipe.grading.shadows),
        midtones: stop(recipe.grading.midtones),
        highlights: stop(recipe.grading.highlights),
      };
    }
  }

  return patch;
};

// ---------------------------------------------------------------------------
// Recipe strength (live multiplier, RawLab `recipeScale` parity)
// ---------------------------------------------------------------------------

// RECIPE_SCALAR_KEYS / RECIPE_REFINEMENT_KEYS live in utils/adjustments.ts
// (the adjustment-key registry) and are re-exported above.

/** HSL follows strength from settings version 3 onwards. */
export const RECIPE_HSL_MIN_VERSION = 3;
/** Curve, grading wheels and the refinement scalars follow from version 4. */
export const RECIPE_REFINEMENT_MIN_VERSION = 4;

/** Slider bounds per owned scalar, so 200% strength cannot leave the UI range. */
const RECIPE_SCALAR_BOUNDS: Record<string, [number, number]> = {
  exposure: [-5, 5],
  tint: [-100, 100],
};

const clampRecipeScalar = (key: string, value: number): number => {
  const [min, max] = RECIPE_SCALAR_BOUNDS[key] ?? [-100, 100];
  return clamp(value, min, max);
};

const scaleHslByStrength = (hsl: Hsl, k: number): Hsl => {
  const scaled = {} as Hsl;
  for (const key of HSL_CHANNEL_KEYS) {
    const channel = hsl[key] ?? { hue: 0, saturation: 0, luminance: 0 };
    scaled[key] = {
      hue: clamp(channel.hue * k, -100, 100),
      saturation: clamp(channel.saturation * k, -100, 100),
      luminance: clamp(channel.luminance * k, -100, 100),
    };
  }
  return scaled;
};

/** Curve displacement scales around the identity line: y' = x + k * (y - x). */
const scaleLumaCurveByStrength = (curves: Adjustments['curves'], k: number): Adjustments['curves'] => {
  const luma = (curves?.luma ?? []).map((p: Coord) => ({
    x: p.x,
    y: clamp(p.x + k * (p.y - p.x), 0, 255),
  }));
  return { ...curves, luma };
};

/** Grading wheels scale saturation only; hue and luminance stay untouched. */
const scaleGradingByStrength = (grading: Adjustments['colorGrading'], k: number): Adjustments['colorGrading'] => {
  const zone = (stop: { hue: number; saturation: number; luminance: number }) => ({
    ...stop,
    saturation: clamp(stop.saturation * k, 0, 100),
  });
  return {
    ...grading,
    shadows: zone(grading.shadows),
    midtones: zone(grading.midtones),
    highlights: zone(grading.highlights),
  };
};

/**
 * Applies the recipe strength to the recipe-owned controls, producing the
 * values the renderer consumes. The store itself keeps the logical values, so
 * changing strength never rewrites manual edits (RawLab: "Changing strength
 * never rewrites the controls stored in the photo"). Version gating mirrors
 * RawLab: HSL from v3, refinement scalars / curve / grading from v4.
 */
export const toEffectiveAdjustments = (adjustments: Adjustments): Adjustments => {
  if (!adjustments.recipeId) {
    return adjustments;
  }
  const strength = clamp(adjustments.recipeStrength ?? RECIPE_INTENSITY_DEFAULT, 0, RECIPE_INTENSITY_MAX);
  if (strength === RECIPE_INTENSITY_DEFAULT) {
    return adjustments;
  }
  const version = adjustments.recipeSettingsVersion ?? RECIPE_HSL_MIN_VERSION;
  const k = strength / RECIPE_INTENSITY_DEFAULT;

  const effective: Adjustments = { ...adjustments };

  for (const key of RECIPE_SCALAR_KEYS) {
    const value = adjustments[key];
    if (typeof value === 'number') {
      effective[key] = clampRecipeScalar(key, value * k);
    }
  }

  if (version >= RECIPE_HSL_MIN_VERSION && adjustments.hsl) {
    effective.hsl = scaleHslByStrength(adjustments.hsl, k);
  }

  if (version >= RECIPE_REFINEMENT_MIN_VERSION) {
    for (const key of RECIPE_REFINEMENT_KEYS) {
      const value = adjustments[key];
      if (typeof value === 'number') {
        effective[key] = clampRecipeScalar(key, value * k);
      }
    }
    if (adjustments.curves) {
      effective.curves = scaleLumaCurveByStrength(adjustments.curves, k);
    }
    if (adjustments.pointCurves) {
      effective.pointCurves = scaleLumaCurveByStrength(adjustments.pointCurves, k);
    }
    if (adjustments.colorGrading) {
      effective.colorGrading = scaleGradingByStrength(adjustments.colorGrading, k);
    }
  }

  return effective;
};

/** Strength-only patch; the render pipeline picks the scaling up immediately. */
export const recipeStrengthPatch = (strength: number): RecipeAdjustmentPatch => ({
  recipeStrength: clamp(Math.round(strength), 0, RECIPE_INTENSITY_MAX),
});

/**
 * Removes the recipe context, materialising the currently effective values as
 * the stored logical ones (RawLab: "Removing a recipe materializes every owned
 * field"). Used when a film LUT replaces the recipe LUT or the LUT is cleared.
 */
export const materializeRecipe = (adjustments: Adjustments): Adjustments => ({
  ...toEffectiveAdjustments(adjustments),
  recipeId: null,
  recipeStrength: RECIPE_INTENSITY_DEFAULT,
  recipeSettingsVersion: null,
});

/** neutral 复位补丁：物化有效值 → 摘除配方身份 → 清空 LUT。 */
export const recipeClearPatch = (current: Adjustments): RecipeAdjustmentPatch => ({
  ...materializeRecipe(current),
  lutPath: null,
  lutName: null,
  lutData: null,
  lutSize: 0,
  lutIntensity: RECIPE_INTENSITY_DEFAULT,
  lutIsSceneReferred: false,
});

/**
 * Snapshot of the recipe-owned controls (plus identity) taken before a recipe
 * is applied; toggling the same recipe off restores exactly these keys.
 */
export const snapshotRecipeOwnedAdjustments = (current: Adjustments): RecipeAdjustmentPatch => ({
  exposure: current.exposure,
  shadows: current.shadows,
  highlights: current.highlights,
  contrast: current.contrast,
  saturation: current.saturation,
  tint: current.tint,
  blacks: current.blacks,
  whites: current.whites,
  vibrance: current.vibrance,
  clarity: current.clarity,
  dehaze: current.dehaze,
  hsl: current.hsl,
  curves: current.curves,
  pointCurves: current.pointCurves,
  curveMode: current.curveMode,
  colorGrading: current.colorGrading,
  lutPath: current.lutPath,
  lutName: current.lutName,
  lutIntensity: current.lutIntensity,
  lutIsSceneReferred: current.lutIsSceneReferred,
  recipeId: current.recipeId ?? null,
  recipeStrength: current.recipeStrength ?? RECIPE_INTENSITY_DEFAULT,
  recipeSettingsVersion: current.recipeSettingsVersion ?? null,
  activeTools: current.activeTools,
});

/** Full baseline snapshot (deep clone) for toggle-off restore on mobile. */
export const snapshotRecipeBaseline = (current: Adjustments): Adjustments => structuredClone(current);

/** Recipe identity fields as they appear in the store. */
export interface RecipeIdentity {
  recipeId: string | null;
  recipeStrength: number;
  recipeSettingsVersion: number | null;
}

export const RECIPE_IDENTITY_KEYS: Array<keyof RecipeIdentity> = [
  'recipeId',
  'recipeStrength',
  'recipeSettingsVersion',
];

/** Tools a recipe owns; enabled on apply so gated controls reach the GPU. */
export const RECIPE_TOOL_IDS = [
  'basic',
  'curves',
  'colorPresence',
  'whiteBalance',
  'colorMixer',
  'colorGrading',
  'presence',
  'lut',
] as const;

export const enableRecipeTools = (activeTools: ActiveTools): ActiveTools =>
  RECIPE_TOOL_IDS.reduce((tools, id) => setToolActive(tools, id, true), { ...activeTools });

export interface RecipeLutResolution {
  path: string;
  size: number;
  isSceneReferred: boolean;
}

/**
 * Full store patch for applying a recipe: logical controls, recipe identity at
 * 100% strength and the resolved LUT. Strength is NOT baked in — it lives in
 * `recipeStrength` and is applied at render time.
 */
export const buildRecipeApplyPatch = (
  recipe: MasterRecipe,
  activeTools: ActiveTools,
  lut: RecipeLutResolution | null,
): RecipeAdjustmentPatch => ({
  ...recipeToLogicalAdjustments(recipe),
  recipeId: recipe.id,
  recipeStrength: RECIPE_INTENSITY_DEFAULT,
  recipeSettingsVersion: recipe.settingsVersion ?? RECIPE_HSL_MIN_VERSION,
  lutPath: lut?.path ?? null,
  lutName: lut ? masterLutBaseName(recipe) : null,
  lutSize: lut?.size ?? 0,
  lutIntensity: RECIPE_INTENSITY_DEFAULT,
  lutIsSceneReferred: lut?.isSceneReferred ?? MASTER_LUT_IS_SCENE_REFERRED,
  activeTools: enableRecipeTools(activeTools),
});

/**
 * Catalog validation (RawLab `MasterRecipe.load` parity): 14 unique recipes,
 * settings version 3–4, 8 HSL channels per axis, and complete v4 groups.
 * Runs once at module load; problems surface as console errors in dev builds.
 */
const validateMasterRecipes = (recipes: Array<MasterRecipe>): void => {
  const problems: Array<string> = [];
  const ids = recipes.map((recipe) => recipe.id);
  if (ids.length !== 14) {
    problems.push(`expected 14 recipes, found ${ids.length}`);
  }
  if (new Set(ids).size !== ids.length) {
    problems.push('duplicate recipe ids');
  }
  for (const recipe of recipes) {
    const version = recipe.settingsVersion ?? 3;
    if (version < 3 || version > 4) {
      problems.push(`${recipe.id}: unsupported settingsVersion ${version}`);
    }
    for (const axis of ['hue', 'saturation', 'lightness'] as const) {
      if (!Array.isArray(recipe.hsl?.[axis]) || recipe.hsl[axis].length !== 8) {
        problems.push(`${recipe.id}: hsl.${axis} must have 8 channels`);
      }
    }
    if (version >= 4 && (!recipe.tone || !recipe.atmosphere || !recipe.grading || !recipe.curve)) {
      problems.push(`${recipe.id}: v4 requires tone/atmosphere/grading/curve`);
    }
  }
  if (problems.length > 0) {
    console.error(`[masterRecipes] catalog validation failed:\n${problems.join('\n')}`);
  }
};

validateMasterRecipes(MASTER_RECIPES);

/** Master LUTs are authored as `Gamma: sRGB to sRGB`, so they run after tone mapping. */
export const MASTER_LUT_IS_SCENE_REFERRED = false;

export const masterLutBaseName = (recipe: MasterRecipe) => `${MASTER_LUT_NAME_PREFIX}${recipe.name}`;

export const masterRecipeArtworkUrl = (recipeId: string) => `/master-recipes/${recipeId}.png`;

/**
 * Resolves the bundled LUT path for a recipe. The catalog stores RawLab file
 * names while the bundle ships localized `大师·<name>.cube` files, so the
 * lookup falls back to matching the LUT stem against the recipe name.
 */
export const resolveMasterLutPath = (
  recipe: MasterRecipe,
  luts: Array<{ name: string; path: string }>,
): string | null => resolveMasterLutEntry(recipe, luts)?.path ?? null;

export interface MasterLutEntryLike {
  name: string;
  path: string;
  isSceneReferred?: boolean;
}

/**
 * Resolves the bundled LUT entry for a recipe, preserving the backend-detected
 * `isSceneReferred` flag so the renderer applies the LUT in the correct stage.
 */
export const resolveMasterLutEntry = (
  recipe: MasterRecipe,
  luts: Array<MasterLutEntryLike>,
): MasterLutEntryLike | null => {
  const expected = masterLutBaseName(recipe);
  const exact = luts.find((lut) => lut.name === expected);
  if (exact) {
    return exact;
  }
  const normalizedName = recipe.name.toLowerCase();
  const fuzzy = luts.find((lut) => lut.name.toLowerCase().includes(normalizedName));
  return fuzzy ?? null;
};

/** Reverse lookup: the recipe that owns a bundled master LUT entry. */
export const findRecipeForLutEntry = (
  entry: MasterLutEntryLike,
  recipes: Array<MasterRecipe> = MASTER_RECIPES,
): MasterRecipe | null =>
  recipes.find((recipe) => masterLutBaseName(recipe) === entry.name) ??
  recipes.find((recipe) => entry.name.toLowerCase().includes(recipe.name.toLowerCase())) ??
  null;

/**
 * Localised recipe display name. The three recipes whose catalog names are
 * Han characters get romanised names outside Chinese locales, mirroring
 * RawLab's `recipeTitles` resource table; every other recipe keeps its catalog
 * name (as does Crystal's desktop picker).
 */
export const localizedRecipeName = (t: TFunction, recipe: MasterRecipe): string => {
  switch (recipe.id) {
    case 'hamada_daylight_v2':
      return t('editor.masterRecipes.names.hamadaDaylightV2');
    case 'takashi_yasui_zen':
      return t('editor.masterRecipes.names.takashiYasuiZen');
    case 'takahiro_sakai_blue':
      return t('editor.masterRecipes.names.takahiroSakaiBlue');
    default:
      return recipe.name;
  }
};
