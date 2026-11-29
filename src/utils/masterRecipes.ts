import recipeCatalog from './masterRecipes.json';
import type { Adjustments, Coord, Curves, Hsl } from './adjustments';
import { INITIAL_ADJUSTMENTS, getActiveTools, setToolActive } from './adjustments';

/**
 * Master recipe catalog ported from RawLab (GPL-3.0-only, see
 * resources/licenses/RawLab-GPL-3.0.txt). Each recipe pairs a display-referred
 * 3D LUT with six tone/colour controls and eight HSL channels.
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
 * Converts a recipe into the *logical* adjustment values written to the store.
 * Only the controls a recipe owns are returned, so unrelated sliders keep
 * their values. Logical values are authored at 100% strength: the live
 * intensity multiplier is applied at render time by `toEffectiveAdjustments`,
 * which keeps dragging the strength slider from clobbering manual tweaks.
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
      patch.blacks = recipe.tone.blackPoint;
      patch.whites = recipe.tone.whitePoint;
      patch.vibrance = recipe.tone.vibrance;
    }
    if (recipe.atmosphere) {
      patch.clarity = recipe.atmosphere.clarity;
      patch.dehaze = recipe.atmosphere.dehaze;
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

/** Tool groups a master recipe switches on when applied. */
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

/** Legacy (v3) recipe-owned scalar controls — always strength-scaled. */
export const RECIPE_SCALAR_KEYS = ['exposure', 'shadows', 'highlights', 'contrast', 'saturation', 'tint'] as const;

/** v4 refinement controls — strength-scaled, gated on settingsVersion. */
export const RECIPE_REFINEMENT_KEYS = ['blacks', 'whites', 'vibrance', 'clarity', 'dehaze'] as const;

/** HSL channels became recipe-owned with settings version 3. */
const RECIPE_HSL_MIN_VERSION = 3;
/** Tone/atmosphere/curve/grading refinement became recipe-owned with version 4. */
const RECIPE_REFINEMENT_MIN_VERSION = 4;

const RECIPE_SCALAR_RANGES: Record<string, [number, number]> = {
  exposure: [-5, 5],
  shadows: [-100, 100],
  highlights: [-100, 100],
  contrast: [-100, 100],
  saturation: [-100, 100],
  tint: [-100, 100],
};

const clampCurvePoints = (points: any): Array<Coord> =>
  (Array.isArray(points) ? points : [])
    .slice(0, 16)
    .map((p: Coord) => ({
      x: Math.round(clamp(Number(p?.x) || 0, 0, 255)),
      y: Math.round(clamp(Number(p?.y) || 0, 0, 255)),
    }))
    .filter((p: Coord) => Number.isFinite(p.x) && Number.isFinite(p.y));

const scaleCurvePoints = (points: Array<Coord>, scale: number): Array<Coord> =>
  points.map((p: Coord) => ({
    x: p.x,
    // Displacement from the identity line scales with strength; endpoints are
    // pinned so the curve never moves off its (0,0)/(255,255) anchors.
    y: p.x === 0 || p.x === 255 ? p.y : Math.round(clamp(p.x + scale * (p.y - p.x), 0, 255)),
  }));

/**
 * Render-time conversion: store values are logical (authored at 100%), so the
 * active recipe's strength is applied here — the single funnel every render
 * path goes through (`prepareAdjustmentsPayload`). Returns the input untouched
 * when no recipe is mounted, keeping the non-recipe path allocation-free.
 */
export const toEffectiveAdjustments = (adjustments: Adjustments): Adjustments => {
  if (!adjustments.recipeId) {
    return adjustments;
  }
  const rawStrength = Number(adjustments.recipeStrength);
  const strength = Number.isFinite(rawStrength) ? clamp(rawStrength, 0, RECIPE_INTENSITY_MAX) : RECIPE_INTENSITY_DEFAULT;
  const rawVersion = Number(adjustments.recipeSettingsVersion);
  const version = Number.isFinite(rawVersion) ? rawVersion : 0;
  const scale = strength / RECIPE_INTENSITY_DEFAULT;

  const effective: Adjustments = { ...adjustments };
  for (const key of RECIPE_SCALAR_KEYS) {
    const value = Number(adjustments[key]);
    if (Number.isFinite(value)) {
      const [min, max] = RECIPE_SCALAR_RANGES[key] ?? [-100, 100];
      effective[key] = clamp(value * scale, min, max);
    }
  }

  if (version >= RECIPE_REFINEMENT_MIN_VERSION) {
    for (const key of RECIPE_REFINEMENT_KEYS) {
      const value = Number(adjustments[key]);
      if (Number.isFinite(value)) {
        effective[key] = clamp(value * scale, -100, 100);
      }
    }
  }

  const hsl = adjustments.hsl;
  if (hsl && typeof hsl === 'object') {
    const scaledHsl = {} as Hsl;
    HSL_CHANNEL_KEYS.forEach((key: HslChannelKey) => {
      const channel = hsl[key];
      if (!channel) {
        return;
      }
      if (version >= RECIPE_HSL_MIN_VERSION) {
        scaledHsl[key] = {
          hue: clamp(Number(channel.hue) * scale || 0, -100, 100),
          saturation: clamp(Number(channel.saturation) * scale || 0, -100, 100),
          luminance: clamp(Number(channel.luminance) * scale || 0, -100, 100),
        };
      } else {
        // Pre-v3 sidecars never stored recipe HSL; pass the user's own values.
        scaledHsl[key] = { ...channel };
      }
    });
    effective.hsl = scaledHsl;
  }

  if (version >= RECIPE_REFINEMENT_MIN_VERSION) {
    const curveSource = adjustments.curveMode === 'parametric' ? adjustments.pointCurves : adjustments.curves;
    if (curveSource && typeof curveSource === 'object') {
      const scaled = {} as Curves;
      (['luma', 'red', 'green', 'blue'] as const).forEach((channel) => {
        const points = clampCurvePoints(curveSource[channel]);
        scaled[channel] = points.length >= 2 ? scaleCurvePoints(points, scale) : points;
      });
      effective.curves = scaled;
      effective.pointCurves = { ...scaled };
    }
    const grading = adjustments.colorGrading;
    if (grading && typeof grading === 'object') {
      const stop = (zone: { hue: number; saturation: number; luminance: number } | undefined) => ({
        hue: clamp(Number(zone?.hue) || 0, 0, 360),
        saturation: clamp((Number(zone?.saturation) || 0) * scale, 0, 100),
        luminance: clamp((Number(zone?.luminance) || 0) * scale, -100, 100),
      });
      effective.colorGrading = {
        ...grading,
        shadows: stop(grading.shadows),
        midtones: stop(grading.midtones),
        highlights: stop(grading.highlights),
      };
    }
  }

  return effective;
};

/** Neutral values for every control a recipe owns (removes its contribution). */
export const recipeNeutralPatch = (): RecipeAdjustmentPatch => {
  const neutralHsl = {} as Hsl;
  HSL_CHANNEL_KEYS.forEach((key: HslChannelKey) => {
    neutralHsl[key] = { hue: 0, saturation: 0, luminance: 0 };
  });
  const identity = buildIdentityCurves(IDENTITY_CURVE_POINTS);
  return {
    exposure: 0,
    shadows: 0,
    highlights: 0,
    contrast: 0,
    saturation: 0,
    tint: 0,
    blacks: 0,
    whites: 0,
    vibrance: 0,
    clarity: 0,
    dehaze: 0,
    hsl: neutralHsl,
    curveMode: 'point',
    curves: identity,
    pointCurves: identity,
    colorGrading: { ...INITIAL_ADJUSTMENTS.colorGrading },
  };
};

/** Clears the recipe LUT carrier and the recipe identity fields. */
export const recipeClearPatch = (): RecipeAdjustmentPatch => ({
  lutPath: null,
  lutName: null,
  lutData: null,
  lutSize: 0,
  lutIntensity: RECIPE_INTENSITY_DEFAULT,
  lutIsSceneReferred: false,
  recipeId: null,
  recipeStrength: RECIPE_INTENSITY_DEFAULT,
  recipeSettingsVersion: null,
});

/**
 * Full removal patch: neutralizes the owned controls, clears the LUT and the
 * identity. Used as the toggle-off fallback when no pre-recipe baseline
 * snapshot survives (e.g. the image was reloaded from disk).
 */
export const recipeRemovePatch = (): RecipeAdjustmentPatch => ({
  ...recipeNeutralPatch(),
  ...recipeClearPatch(),
});

/**
 * Bakes the current effective (strength-scaled) values into the store and
 * detaches the recipe identity. Used when the user switches to a plain film
 * LUT while a recipe is mounted: the look stays, the recipe association ends.
 */
export const materializeRecipe = (adjustments: Adjustments): Adjustments => {
  const effective = toEffectiveAdjustments(adjustments);
  return {
    ...effective,
    recipeId: null,
    recipeStrength: RECIPE_INTENSITY_DEFAULT,
    recipeSettingsVersion: null,
  };
};

/**
 * Complete store patch for applying a recipe: logical values, recipe identity,
 * the verified LUT carrier and the tool activations. `lutSize` comes from the
 * backend `load_and_parse_lut` round-trip so a corrupt LUT never reaches the
 * renderer.
 */
export const buildRecipeApplyPatch = (
  recipe: MasterRecipe,
  lut: MasterLutEntryLike | null,
  lutSize: number,
  activeTools: Record<string, boolean>,
): RecipeAdjustmentPatch => {
  const enabled = RECIPE_TOOL_IDS.reduce<Record<string, boolean>>(
    (tools, id) => setToolActive(tools, id, true),
    getActiveTools(activeTools),
  );
  return {
    ...recipeToLogicalAdjustments(recipe),
    recipeId: recipe.id,
    recipeStrength: RECIPE_INTENSITY_DEFAULT,
    recipeSettingsVersion: recipe.settingsVersion ?? 0,
    lutPath: lut?.path ?? null,
    lutName: lut ? masterLutBaseName(recipe) : null,
    lutSize: lut ? lutSize : 0,
    lutIntensity: RECIPE_INTENSITY_DEFAULT,
    lutIsSceneReferred: lut?.isSceneReferred ?? MASTER_LUT_IS_SCENE_REFERRED,
    activeTools: enabled,
  };
};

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
