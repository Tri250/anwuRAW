import { Crop } from 'react-image-crop';
import { v4 as uuidv4 } from 'uuid';
import { SubMask, SubMaskMode } from '../components/panel/right/Masks';
import type { AdjustmentLayout, AppSettings } from '../components/ui/AppProperties';
import type { WhiteBalance } from './whiteBalance';
import defaultAdjustments from './defaultAdjustments.json';
import { ADJUSTMENT_SECTIONS } from './adjustmentsSchema';
import type { Sections } from './adjustmentsSchema';

export { ADJUSTMENT_SECTIONS };
export type { Sections };

export enum ActiveChannel {
  Blue = 'blue',
  Green = 'green',
  Luma = 'luma',
  Red = 'red',
}

export enum DisplayMode {
  Luma = 'luma',
  Rgb = 'rgb',
  Parade = 'parade',
  Vectorscope = 'vectorscope',
  Histogram = 'histogram',
}

export enum PasteMode {
  Merge = 'merge',
  Replace = 'replace',
}

export enum AutoAdjustMode {
  Subtle = 'subtle',
  Normal = 'normal',
  Strong = 'strong',
}

export interface CopyPasteSettings {
  mode: PasteMode;
  includedAdjustments: Array<string>;
  knownAdjustments: Array<string>;
  autoSync: boolean;
}

export enum BasicAdjustment {
  Blacks = 'blacks',
  Brightness = 'brightness',
  Contrast = 'contrast',
  Exposure = 'exposure',
  Highlights = 'highlights',
  Shadows = 'shadows',
  Whites = 'whites',
}

export enum ColorAdjustment {
  ColorGrading = 'colorGrading',
  Hsl = 'hsl',
  Hue = 'hue',
  Luminance = 'luminance',
  Saturation = 'saturation',
  Temperature = 'temperature',
  Tint = 'tint',
  Vibrance = 'vibrance',
  WhiteBalance = 'whiteBalance',
}

export enum ColorGrading {
  Balance = 'balance',
  Blending = 'blending',
  Global = 'global',
  Highlights = 'highlights',
  Midtones = 'midtones',
  Shadows = 'shadows',
}

export enum DenoiseMethod {
  Ai = 'ai',
  Bm3d = 'bm3d',
}

export const getAiDenoiseEnablePatch = (aiProvider?: string): Partial<Adjustments> => ({
  aiDenoiseEnabled: true,
  aiDenoiseMethod: aiProvider === 'ai-free' ? DenoiseMethod.Bm3d : DenoiseMethod.Ai,
});

export enum DetailsAdjustment {
  AiDenoiseAmount = 'aiDenoiseAmount',
  AiDenoiseDetail = 'aiDenoiseDetail',
  AiDenoiseEnabled = 'aiDenoiseEnabled',
  AiDenoiseMethod = 'aiDenoiseMethod',
  Clarity = 'clarity',
  Dehaze = 'dehaze',
  Structure = 'structure',
  Centré = 'centré',
  CentréX = 'centréX',
  CentréY = 'centréY',
  ColorNrDetail = 'colorNrDetail',
  ColorNrSmoothness = 'colorNrSmoothness',
  ColorNoiseReduction = 'colorNoiseReduction',
  LumaNoiseReduction = 'lumaNoiseReduction',
  NoiseIso = 'noiseIso',
  NegativeBlueWeight = 'negativeBlueWeight',
  NegativeContrast = 'negativeContrast',
  NegativeConversionEnabled = 'negativeConversionEnabled',
  NegativeExposure = 'negativeExposure',
  NegativeGreenWeight = 'negativeGreenWeight',
  NegativeRedWeight = 'negativeRedWeight',
  Sharpness = 'sharpness',
  SharpnessThreshold = 'sharpnessThreshold',
  SharpenRadius = 'sharpenRadius',
  Texture = 'textureAmount',
  ChromaticAberrationRedCyan = 'chromaticAberrationRedCyan',
  ChromaticAberrationBlueYellow = 'chromaticAberrationBlueYellow',
}

export enum Effect {
  GrainAmount = 'grainAmount',
  GrainRoughness = 'grainRoughness',
  GrainSize = 'grainSize',
  LutData = 'lutData',
  LutIntensity = 'lutIntensity',
  LutName = 'lutName',
  LutPath = 'lutPath',
  LutSize = 'lutSize',
  LutIsSceneReferred = 'lutIsSceneReferred',
  VignetteAmount = 'vignetteAmount',
  VignetteCenterX = 'vignetteCenterX',
  VignetteCenterY = 'vignetteCenterY',
  VignetteFeather = 'vignetteFeather',
  VignetteMidpoint = 'vignetteMidpoint',
  VignetteRoundness = 'vignetteRoundness',
  LensBlurEnabled = 'lensBlurEnabled',
  LensBlurAmount = 'lensBlurAmount',
  lensBlurDiffusion = 'lensBlurDiffusion',
  LensBlurShape = 'lensBlurShape',
  LensBlurDepthMap = 'lensBlurDepthMap',
  LensBlurMinDepth = 'lensBlurMinDepth',
  LensBlurMaxDepth = 'lensBlurMaxDepth',
  LensBlurMinFade = 'lensBlurMinFade',
  LensBlurMaxFade = 'lensBlurMaxFade',
  RelightEnabled = 'relightEnabled',
  RelightNormalMap = 'relightNormalMap',
  RelightLights = 'relightLights',
  RelightAmbient = 'relightAmbient',
  RelightSoftness = 'relightSoftness',
  RelightShine = 'relightShine',
  RelightShadows = 'relightShadows',
  RelightShadowSoftness = 'relightShadowSoftness',
  FogEnabled = 'fogEnabled',
  FogDepthMap = 'fogDepthMap',
  FogAmount = 'fogAmount',
  FogStart = 'fogStart',
  FogDensity = 'fogDensity',
  FogHeight = 'fogHeight',
  FogVariation = 'fogVariation',
  FogGlow = 'fogGlow',
  FogTemperature = 'fogTemperature',
  FogTint = 'fogTint',
}

export interface RelightLight {
  id: string;
  type: 'point' | 'spot' | 'directional';
  x: number;
  y: number;
  depth: number;
  intensity: number;
  radius: number;
  angle: number;
  elevation: number;
  cone: number;
  feather: number;
  temperature: number;
  tint: number;
  color: string;
}

export const createRelightLight = (x: number, y: number): RelightLight => ({
  id: uuidv4(),
  type: 'point',
  x,
  y,
  depth: 0,
  intensity: 60,
  radius: 30,
  angle: 135,
  elevation: 60,
  cone: 40,
  feather: 50,
  temperature: 0,
  tint: 0,
  color: '#ffffff',
});

export const getRelightLightColor = (light: RelightLight): string => {
  const hex = parseInt((light.color || '#ffffff').slice(1), 16);
  const t = light.temperature / 100;
  const m = light.tint / 100;
  const rgb = [
    (((hex >> 16) & 255) / 255) * (1 + 0.45 * t + 0.15 * m),
    (((hex >> 8) & 255) / 255) * (1 - 0.35 * m),
    ((hex & 255) / 255) * (1 - 0.45 * t + 0.15 * m),
  ].map((c) => Math.max(0, c));
  const peak = Math.max(...rgb, 1e-3);
  return `rgb(${rgb.map((c) => Math.round((c / peak) * 255)).join(', ')})`;
};

export enum CreativeAdjustment {
  GlowAmount = 'glowAmount',
  HalationAmount = 'halationAmount',
  FlareAmount = 'flareAmount',
}

enum TransformAdjustment {
  TransformDistortion = 'transformDistortion',
  TransformVertical = 'transformVertical',
  TransformHorizontal = 'transformHorizontal',
  TransformRotate = 'transformRotate',
  TransformAspect = 'transformAspect',
  TransformScale = 'transformScale',
  TransformXOffset = 'transformXOffset',
  TransformYOffset = 'transformYOffset',
}

export enum LensAdjustment {
  LensCorrectionMode = 'lensCorrectionMode',
  LensMaker = 'lensMaker',
  LensModel = 'lensModel',
  LensDistortionAmount = 'lensDistortionAmount',
  LensVignetteAmount = 'lensVignetteAmount',
  LensTcaAmount = 'lensTcaAmount',
  LensDistortionEnabled = 'lensDistortionEnabled',
  LensTcaEnabled = 'lensTcaEnabled',
  LensVignetteEnabled = 'lensVignetteEnabled',
}

export type GuideOrientation = 'vertical' | 'horizontal';

export interface GuideLine {
  id: string;
  type: GuideOrientation;
  p1: Coord;
  p2: Coord;
}

export interface GuidedPerspective {
  enabled: boolean;
  lines: GuideLine[];
  autoCrop: boolean;
}

export interface ColorCalibration {
  shadowsTint: number;
  redHue: number;
  redSaturation: number;
  greenHue: number;
  greenSaturation: number;
  blueHue: number;
  blueSaturation: number;
}

export interface ParametricCurveSettings {
  darks: number;
  shadows: number;
  highlights: number;
  lights: number;
  whiteLevel: number;
  blackLevel: number;
  split1: number;
  split2: number;
  split3: number;
}

export interface ParametricCurve {
  [index: string]: ParametricCurveSettings;
  blue: ParametricCurveSettings;
  green: ParametricCurveSettings;
  luma: ParametricCurveSettings;
  red: ParametricCurveSettings;
}

export interface Adjustments {
  activeTools: ActiveTools;
  [index: string]: any;
  aiDenoiseAmount: number;
  aiDenoiseDetail: number;
  aiDenoiseEnabled: boolean;
  aiDenoiseMethod: DenoiseMethod;
  aiPatches: Array<AiPatch>;
  aspectRatio: number | null;
  baselineExposure: boolean;
  blacks: number;
  brightness: number;
  cameraProfile: string | null;
  centré: number;
  centréX: number;
  centréY: number;
  clarity: number;
  chromaticAberrationBlueYellow: number;
  chromaticAberrationRedCyan: number;
  colorCalibration: ColorCalibration;
  colorGrading: ColorGradingProps;
  colorNrDetail: number;
  colorNrSmoothness: number;
  colorNoiseReduction: number;
  contrast: number;
  curves: Curves;
  pointCurves?: Curves;
  parametricCurve?: ParametricCurve;
  curveMode?: 'point' | 'parametric';
  crop: Crop | null;
  dehaze: number;
  exposure: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
  flareAmount: number;
  glowAmount: number;
  grainAmount: number;
  grainRoughness: number;
  grainSize: number;
  guidedPerspective: GuidedPerspective;
  halationAmount: number;
  highlights: number;
  hsl: Hsl;
  hue: number;
  lensBlurAmount: number;
  lensBlurDiffusion: number;
  lensBlurShape: 'circle' | 'hexagon' | 'octagon' | 'ring';
  lensBlurDepthMap: string | null;
  lensBlurEnabled: boolean;
  lensBlurMaxDepth: number;
  lensBlurMaxFade: number;
  lensBlurMinDepth: number;
  lensBlurMinFade: number;
  relightEnabled: boolean;
  relightNormalMap: string | null;
  relightLights: Array<RelightLight>;
  relightAmbient: number;
  relightSoftness: number;
  relightShine: number;
  relightShadows: boolean;
  relightShadowSoftness: number;
  fogEnabled: boolean;
  fogDepthMap: string | null;
  fogAmount: number;
  fogStart: number;
  fogDensity: number;
  fogHeight: number;
  fogVariation: number;
  fogGlow: number;
  fogTemperature: number;
  fogTint: number;
  lensCorrectionMode: 'auto' | 'manual';
  lensDistortionAmount: number;
  lensVignetteAmount: number;
  lensTcaAmount: number;
  lensDistortionEnabled: boolean;
  lensTcaEnabled: boolean;
  lensVignetteEnabled: boolean;
  lensDistortionParams: {
    k1: number;
    k2: number;
    k3: number;
    model: number;
    tca_vr: number;
    tca_vb: number;
    vig_k1: number;
    vig_k2: number;
    vig_k3: number;
  } | null;
  lensMaker: string | null;
  lensModel: string | null;
  lumaNoiseReduction: number;
  lutData?: string | null;
  lutIntensity?: number;
  lutName?: string | null;
  lutPath?: string | null;
  lutSize?: number;
  lutIsSceneReferred?: boolean;
  masks: Array<MaskContainer>;
  negativeBlueWeight: number;
  negativeContrast: number;
  negativeConversionEnabled: boolean;
  negativeExposure: number;
  negativeGreenWeight: number;
  negativeRedWeight: number;
  noiseIso?: number;
  orientationSteps: number;
  /**
   * Active master recipe (胶片大师配方). Controls stay logical in the store;
   * the render pipeline multiplies recipe-owned controls by `recipeStrength`
   * (see utils/masterRecipes.ts `toEffectiveAdjustments`).
   */
  recipeId?: string | null;
  /** Recipe strength in percent (0–200, 100 = catalog values). */
  recipeStrength?: number;
  /** Recipe settings version (3 = six controls + HSL, 4 = + refinements). */
  recipeSettingsVersion?: number | null;
  rotation: number;
  saturation: number;
  shadows: number;
  sharpness: number;
  sharpnessThreshold: number;
  sharpenRadius: number;
  showClipping: boolean;
  structure: number;
  temperature: number;
  textureAmount: number;
  tint: number;
  toneMapper: 'basic' | 'agx' | 'pbrNeutral' | 'aces';
  transformDistortion: number;
  transformVertical: number;
  transformHorizontal: number;
  transformRotate: number;
  transformAspect: number;
  transformScale: number;
  transformXOffset: number;
  transformYOffset: number;
  vibrance: number;
  vignetteAmount: number;
  vignetteCenterX: number;
  vignetteCenterY: number;
  vignetteFeather: number;
  vignetteMidpoint: number;
  vignetteRoundness: number;
  whiteBalance: WhiteBalance | null;
  whites: number;
}

export interface AiPatch {
  id: string;
  isLoading: boolean;
  invert: boolean;
  name: string;
  patchData: any | null;
  prompt: string;
  subMasks: Array<SubMask>;
  visible: boolean;
}

export interface Color {
  color: string;
  name: string;
}

interface ColorGradingProps {
  [index: string]: number | HueSatLum;
  balance: number;
  blending: number;
  global: HueSatLum;
  highlights: HueSatLum;
  midtones: HueSatLum;
  shadows: HueSatLum;
}

export interface Coord {
  x: number;
  y: number;
}

export interface Curves {
  [index: string]: Array<Coord>;
  blue: Array<Coord>;
  green: Array<Coord>;
  luma: Array<Coord>;
  red: Array<Coord>;
}

export interface HueSatLum {
  hue: number;
  saturation: number;
  luminance: number;
}

export interface Hsl {
  [index: string]: HueSatLum;
  aquas: HueSatLum;
  blues: HueSatLum;
  greens: HueSatLum;
  magentas: HueSatLum;
  oranges: HueSatLum;
  purples: HueSatLum;
  reds: HueSatLum;
  yellows: HueSatLum;
}

export interface MaskAdjustments {
  activeTools: ActiveTools;
  [index: string]: any;
  blacks: number;
  brightness: number;
  clarity: number;
  colorGrading: ColorGradingProps;
  colorNoiseReduction: number;
  contrast: number;
  curves: Curves;
  pointCurves?: Curves;
  parametricCurve?: ParametricCurve;
  curveMode?: 'point' | 'parametric';
  dehaze: number;
  exposure: number;
  flareAmount: number;
  glowAmount: number;
  halationAmount: number;
  highlights: number;
  hsl: Hsl;
  hue: number;
  id?: string;
  lumaNoiseReduction: number;
  saturation: number;
  shadows: number;
  sharpness: number;
  sharpnessThreshold: number;
  structure: number;
  temperature: number;
  tint: number;
  vibrance: number;
  whites: number;
}

export interface MaskContainer {
  adjustments: MaskAdjustments;
  id?: any;
  invert: boolean;
  name: string;
  opacity: number;
  subMasks: Array<SubMask>;
  visible: boolean;
}

export type ActiveTools = Record<string, boolean>;

// ---------------------------------------------------------------------------
// Master-recipe strength registry (see utils/masterRecipes.ts)
// ---------------------------------------------------------------------------

/** Recipe-owned signed scalars; neutral point is 0 in Crystal units. */
export const RECIPE_SCALAR_KEYS = [
  'exposure',
  'shadows',
  'highlights',
  'contrast',
  'saturation',
  'tint',
  'lutIntensity',
] as const;

/** Refinement scalars; recipe strength applies from settings version 4 onwards. */
export const RECIPE_REFINEMENT_KEYS = ['blacks', 'whites', 'vibrance', 'clarity', 'dehaze'] as const;

export const COLOR_LABELS: Array<Color> = [
  { name: 'red', color: '#ef4444' },
  { name: 'yellow', color: '#facc15' },
  { name: 'green', color: '#4ade80' },
  { name: 'blue', color: '#60a5fa' },
  { name: 'purple', color: '#a78bfa' },
];

const INITIAL_COLOR_GRADING: ColorGradingProps = {
  balance: 0,
  blending: 50,
  global: { hue: 0, saturation: 0, luminance: 0 },
  highlights: { hue: 0, saturation: 0, luminance: 0 },
  midtones: { hue: 0, saturation: 0, luminance: 0 },
  shadows: { hue: 0, saturation: 0, luminance: 0 },
};

export const DEFAULT_PARAMETRIC_CURVE_SETTINGS: ParametricCurveSettings = {
  darks: 0,
  shadows: 0,
  highlights: 0,
  lights: 0,
  whiteLevel: 0,
  blackLevel: 0,
  split1: 25,
  split2: 50,
  split3: 75,
};

const getDefaultParametricCurve = (): ParametricCurve => ({
  luma: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
  red: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
  green: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
  blue: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS },
});

export const getDefaultCurves = (): Curves => ({
  blue: [
    { x: 0, y: 0 },
    { x: 255, y: 255 },
  ],
  green: [
    { x: 0, y: 0 },
    { x: 255, y: 255 },
  ],
  luma: [
    { x: 0, y: 0 },
    { x: 255, y: 255 },
  ],
  red: [
    { x: 0, y: 0 },
    { x: 255, y: 255 },
  ],
});

export const DEFAULT_PARAMETRIC_CURVE = getDefaultParametricCurve();

export const INITIAL_MASK_ADJUSTMENTS: MaskAdjustments = {
  activeTools: {},
  blacks: 0,
  brightness: 0,
  clarity: 0,
  colorGrading: { ...INITIAL_COLOR_GRADING },
  colorNoiseReduction: 0,
  contrast: 0,
  curves: getDefaultCurves(),
  pointCurves: getDefaultCurves(),
  parametricCurve: getDefaultParametricCurve(),
  curveMode: 'point',
  dehaze: 0,
  exposure: 0,
  flareAmount: 0,
  glowAmount: 0,
  halationAmount: 0,
  highlights: 0,
  hsl: {
    aquas: { hue: 0, saturation: 0, luminance: 0 },
    blues: { hue: 0, saturation: 0, luminance: 0 },
    greens: { hue: 0, saturation: 0, luminance: 0 },
    magentas: { hue: 0, saturation: 0, luminance: 0 },
    oranges: { hue: 0, saturation: 0, luminance: 0 },
    purples: { hue: 0, saturation: 0, luminance: 0 },
    reds: { hue: 0, saturation: 0, luminance: 0 },
    yellows: { hue: 0, saturation: 0, luminance: 0 },
  },
  hue: 0,
  lumaNoiseReduction: 0,
  saturation: 0,
  shadows: 0,
  sharpness: 0,
  sharpnessThreshold: 15,
  structure: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  whites: 0,
};

export const INITIAL_MASK_CONTAINER: MaskContainer = {
  adjustments: INITIAL_MASK_ADJUSTMENTS,
  invert: false,
  name: 'New Mask',
  opacity: 100,
  subMasks: [],
  visible: true,
};

// Adjustments has an index signature, so keyof alone would accept any object.
// Optional keys (e.g. noiseIso, seeded per-image from the shot EXIF) are
// excluded: they stay absent from INITIAL_ADJUSTMENTS on purpose so the EXIF
// link can distinguish "never set" from an explicit value.
type DeclaredKeys<T> = keyof {
  [K in keyof T as string extends K ? never : undefined extends T[K] ? never : K]: T[K];
};

export const INITIAL_ADJUSTMENTS: Adjustments = defaultAdjustments satisfies Record<
  DeclaredKeys<Adjustments>,
  unknown
> as unknown as Adjustments;

const MAX_CURVE_POINTS = 16;
const DEFAULT_CURVE_POINTS: Array<Coord> = [
  { x: 0, y: 0 },
  { x: 255, y: 255 },
];

const cloneCurvePoints = (points: any): Array<Coord> => {
  const cloned = (Array.isArray(points) ? points : []).slice(0, MAX_CURVE_POINTS).map((p: Coord) => ({ ...p }));
  return cloned.length >= 2 ? cloned : DEFAULT_CURVE_POINTS.map((p: Coord) => ({ ...p }));
};

const deepCloneCurves = (curves: any): Curves => ({
  blue: cloneCurvePoints(curves?.blue),
  green: cloneCurvePoints(curves?.green),
  luma: cloneCurvePoints(curves?.luma),
  red: cloneCurvePoints(curves?.red),
});

const deepCloneParametric = (pCurve: any): ParametricCurve => ({
  luma: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS, ...(pCurve?.luma || {}) },
  red: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS, ...(pCurve?.red || {}) },
  green: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS, ...(pCurve?.green || {}) },
  blue: { ...DEFAULT_PARAMETRIC_CURVE_SETTINGS, ...(pCurve?.blue || {}) },
});

/**
 * Noise-reduction ISO anchor: when the user has not set `noiseIso` manually,
 * seed it from the shot's EXIF sensitivity so the WGSL sigma model
 * (`iso_f`/`iso_var`) tracks the capture conditions automatically.
 * Returns the ISO value to apply, or undefined when nothing should change.
 */
export const exifNoiseIsoFrom = (exif: Record<string, unknown> | null | undefined): number | undefined => {
  if (!exif) return undefined;
  const raw = exif.PhotographicSensitivity ?? exif.ISOSpeed ?? exif.ISOSpeedRatings ?? exif.ISO;
  if (raw === undefined || raw === null || raw === '') return undefined;
  const iso = typeof raw === 'number' ? raw : parseInt(String(raw), 10);
  if (!Number.isFinite(iso) || iso <= 0) return undefined;
  return Math.min(12800, Math.max(50, Math.round(iso / 50) * 50));
};

export const normalizeLoadedAdjustments = (loadedAdjustments: Adjustments): any => {
  if (!loadedAdjustments) {
    return INITIAL_ADJUSTMENTS;
  }

  const normalizeSubMasks = (subMasks: any[]) => {
    return (subMasks || []).map((subMask: Partial<SubMask>) => ({
      visible: true,
      mode: SubMaskMode.Additive,
      invert: false,
      opacity: 100,
      ...subMask,
      parameters: subMask.parameters ?? {},
    }));
  };

  const normalizedMasks = (loadedAdjustments.masks || []).map((maskContainer: MaskContainer) => {
    const containerAdjustments = maskContainer.adjustments || {};
    const normalizedSubMasks = normalizeSubMasks(maskContainer.subMasks);

    return {
      ...INITIAL_MASK_CONTAINER,
      id: maskContainer.id || uuidv4(),
      ...maskContainer,
      adjustments: {
        ...INITIAL_MASK_ADJUSTMENTS,
        ...containerAdjustments,
        flareAmount: containerAdjustments.flareAmount ?? INITIAL_MASK_ADJUSTMENTS.flareAmount,
        glowAmount: containerAdjustments.glowAmount ?? INITIAL_MASK_ADJUSTMENTS.glowAmount,
        halationAmount: containerAdjustments.halationAmount ?? INITIAL_MASK_ADJUSTMENTS.halationAmount,
        hue: containerAdjustments.hue ?? INITIAL_MASK_ADJUSTMENTS.hue,
        colorGrading: { ...INITIAL_MASK_ADJUSTMENTS.colorGrading, ...(containerAdjustments.colorGrading || {}) },
        hsl: { ...INITIAL_MASK_ADJUSTMENTS.hsl, ...(containerAdjustments.hsl || {}) },
        curves: containerAdjustments.curves ? deepCloneCurves(containerAdjustments.curves) : getDefaultCurves(),
        pointCurves: containerAdjustments.pointCurves
          ? deepCloneCurves(containerAdjustments.pointCurves)
          : getDefaultCurves(),
        parametricCurve: containerAdjustments.parametricCurve
          ? deepCloneParametric(containerAdjustments.parametricCurve)
          : getDefaultParametricCurve(),
        curveMode: containerAdjustments.curveMode || INITIAL_MASK_ADJUSTMENTS.curveMode,
        activeTools: getActiveTools(containerAdjustments),
        sectionVisibility: undefined,
        sharpnessThreshold: containerAdjustments.sharpnessThreshold ?? INITIAL_MASK_ADJUSTMENTS.sharpnessThreshold,
      },
      subMasks: normalizedSubMasks,
    };
  });

  const normalizedAiPatches = (loadedAdjustments.aiPatches || []).map((patch: any) => ({
    visible: true,
    ...patch,
    // A save can land while a patch is still generating; never restore the
    // loading flag from disk or the patch would spin forever on reload.
    isLoading: false,
    subMasks: normalizeSubMasks(patch.subMasks),
  }));

  return {
    ...INITIAL_ADJUSTMENTS,
    ...loadedAdjustments,
    guidedPerspective: {
      enabled: loadedAdjustments.guidedPerspective?.enabled ?? false,
      lines: (() => {
        const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
        const raw = (loadedAdjustments.guidedPerspective?.lines || []).map((l: any) => ({
          id: l.id || uuidv4(),
          type: (l.type === 'horizontal' ? 'horizontal' : 'vertical') as 'vertical' | 'horizontal',
          p1: { x: clamp01(l.p1?.x ?? 0), y: clamp01(l.p1?.y ?? 0) },
          p2: { x: clamp01(l.p2?.x ?? 1), y: clamp01(l.p2?.y ?? 1) },
        }));
        const verts = raw.filter((l) => l.type === 'vertical').slice(0, 2);
        const hors = raw.filter((l) => l.type === 'horizontal').slice(0, 2);
        return [...verts, ...hors];
      })(),
      autoCrop: loadedAdjustments.guidedPerspective?.autoCrop ?? true,
    },
    baselineExposure: loadedAdjustments.baselineExposure ?? false,
    lutIsSceneReferred: loadedAdjustments.lutIsSceneReferred ?? false,
    flareAmount: loadedAdjustments.flareAmount ?? INITIAL_ADJUSTMENTS.flareAmount,
    glowAmount: loadedAdjustments.glowAmount ?? INITIAL_ADJUSTMENTS.glowAmount,
    halationAmount: loadedAdjustments.halationAmount ?? INITIAL_ADJUSTMENTS.halationAmount,
    lensBlurAmount: loadedAdjustments.lensBlurAmount ?? INITIAL_ADJUSTMENTS.lensBlurAmount,
    lensBlurDiffusion: loadedAdjustments.lensBlurDiffusion ?? INITIAL_ADJUSTMENTS.lensBlurDiffusion,
    lensBlurShape: loadedAdjustments.lensBlurShape ?? INITIAL_ADJUSTMENTS.lensBlurShape,
    lensBlurDepthMap: loadedAdjustments.lensBlurDepthMap ?? INITIAL_ADJUSTMENTS.lensBlurDepthMap,
    lensBlurEnabled: loadedAdjustments.lensBlurEnabled ?? INITIAL_ADJUSTMENTS.lensBlurEnabled,
    lensBlurMaxDepth: loadedAdjustments.lensBlurMaxDepth ?? INITIAL_ADJUSTMENTS.lensBlurMaxDepth,
    lensBlurMaxFade: loadedAdjustments.lensBlurMaxFade ?? INITIAL_ADJUSTMENTS.lensBlurMaxFade,
    lensBlurMinDepth: loadedAdjustments.lensBlurMinDepth ?? INITIAL_ADJUSTMENTS.lensBlurMinDepth,
    lensBlurMinFade: loadedAdjustments.lensBlurMinFade ?? INITIAL_ADJUSTMENTS.lensBlurMinFade,
    relightEnabled: loadedAdjustments.relightEnabled ?? INITIAL_ADJUSTMENTS.relightEnabled,
    relightNormalMap: loadedAdjustments.relightNormalMap ?? INITIAL_ADJUSTMENTS.relightNormalMap,
    relightLights: (loadedAdjustments.relightLights ?? INITIAL_ADJUSTMENTS.relightLights).map(
      (light: RelightLight) => ({ ...createRelightLight(light.x, light.y), ...light }),
    ),
    relightAmbient: loadedAdjustments.relightAmbient ?? INITIAL_ADJUSTMENTS.relightAmbient,
    relightSoftness: loadedAdjustments.relightSoftness ?? INITIAL_ADJUSTMENTS.relightSoftness,
    relightShine: loadedAdjustments.relightShine ?? INITIAL_ADJUSTMENTS.relightShine,
    relightShadows: loadedAdjustments.relightShadows ?? INITIAL_ADJUSTMENTS.relightShadows,
    relightShadowSoftness: loadedAdjustments.relightShadowSoftness ?? INITIAL_ADJUSTMENTS.relightShadowSoftness,
    fogEnabled: loadedAdjustments.fogEnabled ?? INITIAL_ADJUSTMENTS.fogEnabled,
    fogDepthMap: loadedAdjustments.fogDepthMap ?? INITIAL_ADJUSTMENTS.fogDepthMap,
    fogAmount: loadedAdjustments.fogAmount ?? INITIAL_ADJUSTMENTS.fogAmount,
    fogStart: loadedAdjustments.fogStart ?? INITIAL_ADJUSTMENTS.fogStart,
    fogDensity: loadedAdjustments.fogDensity ?? INITIAL_ADJUSTMENTS.fogDensity,
    fogHeight: loadedAdjustments.fogHeight ?? INITIAL_ADJUSTMENTS.fogHeight,
    fogVariation: loadedAdjustments.fogVariation ?? INITIAL_ADJUSTMENTS.fogVariation,
    fogGlow: loadedAdjustments.fogGlow ?? INITIAL_ADJUSTMENTS.fogGlow,
    fogTemperature: loadedAdjustments.fogTemperature ?? INITIAL_ADJUSTMENTS.fogTemperature,
    fogTint: loadedAdjustments.fogTint ?? INITIAL_ADJUSTMENTS.fogTint,
    lensCorrectionMode: loadedAdjustments.lensCorrectionMode || 'manual',
    lensMaker: loadedAdjustments.lensMaker ?? INITIAL_ADJUSTMENTS.lensMaker,
    lensModel: loadedAdjustments.lensModel ?? INITIAL_ADJUSTMENTS.lensModel,
    lensDistortionAmount: loadedAdjustments.lensDistortionAmount ?? INITIAL_ADJUSTMENTS.lensDistortionAmount,
    lensVignetteAmount: loadedAdjustments.lensVignetteAmount ?? INITIAL_ADJUSTMENTS.lensVignetteAmount,
    lensTcaAmount: loadedAdjustments.lensTcaAmount ?? INITIAL_ADJUSTMENTS.lensTcaAmount,
    lensDistortionEnabled: loadedAdjustments.lensDistortionEnabled ?? INITIAL_ADJUSTMENTS.lensDistortionEnabled,
    lensTcaEnabled: loadedAdjustments.lensTcaEnabled ?? INITIAL_ADJUSTMENTS.lensTcaEnabled,
    lensVignetteEnabled: loadedAdjustments.lensVignetteEnabled ?? INITIAL_ADJUSTMENTS.lensVignetteEnabled,
    lensDistortionParams: loadedAdjustments.lensDistortionParams ?? INITIAL_ADJUSTMENTS.lensDistortionParams,
    transformDistortion: loadedAdjustments.transformDistortion ?? INITIAL_ADJUSTMENTS.transformDistortion,
    transformVertical: loadedAdjustments.transformVertical ?? INITIAL_ADJUSTMENTS.transformVertical,
    transformHorizontal: loadedAdjustments.transformHorizontal ?? INITIAL_ADJUSTMENTS.transformHorizontal,
    transformRotate: loadedAdjustments.transformRotate ?? INITIAL_ADJUSTMENTS.transformRotate,
    transformAspect: loadedAdjustments.transformAspect ?? INITIAL_ADJUSTMENTS.transformAspect,
    transformScale: loadedAdjustments.transformScale ?? INITIAL_ADJUSTMENTS.transformScale,
    transformXOffset: loadedAdjustments.transformXOffset ?? INITIAL_ADJUSTMENTS.transformXOffset,
    transformYOffset: loadedAdjustments.transformYOffset ?? INITIAL_ADJUSTMENTS.transformYOffset,
    colorCalibration: { ...INITIAL_ADJUSTMENTS.colorCalibration, ...(loadedAdjustments.colorCalibration || {}) },
    colorGrading: { ...INITIAL_ADJUSTMENTS.colorGrading, ...(loadedAdjustments.colorGrading || {}) },
    hsl: { ...INITIAL_ADJUSTMENTS.hsl, ...(loadedAdjustments.hsl || {}) },
    curves: loadedAdjustments.curves ? deepCloneCurves(loadedAdjustments.curves) : getDefaultCurves(),
    pointCurves: loadedAdjustments.pointCurves ? deepCloneCurves(loadedAdjustments.pointCurves) : getDefaultCurves(),
    parametricCurve: loadedAdjustments.parametricCurve
      ? deepCloneParametric(loadedAdjustments.parametricCurve)
      : getDefaultParametricCurve(),
    curveMode: loadedAdjustments.curveMode || INITIAL_ADJUSTMENTS.curveMode,
    recipeId: loadedAdjustments.recipeId ?? null,
    recipeStrength: (() => {
      const raw = loadedAdjustments.recipeStrength;
      return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(200, Math.max(0, Math.round(raw))) : 100;
    })(),
    recipeSettingsVersion:
      typeof loadedAdjustments.recipeSettingsVersion === 'number' ? loadedAdjustments.recipeSettingsVersion : null,
    masks: normalizedMasks,
    aiPatches: normalizedAiPatches,
    activeTools: getActiveTools(loadedAdjustments),
    sectionVisibility: undefined,
    sharpnessThreshold: loadedAdjustments.sharpnessThreshold ?? INITIAL_ADJUSTMENTS.sharpnessThreshold,
    sharpenRadius: loadedAdjustments.sharpenRadius ?? INITIAL_ADJUSTMENTS.sharpenRadius,
    textureAmount: loadedAdjustments.textureAmount ?? INITIAL_ADJUSTMENTS.textureAmount,
    colorNrDetail: loadedAdjustments.colorNrDetail ?? INITIAL_ADJUSTMENTS.colorNrDetail,
    colorNrSmoothness: loadedAdjustments.colorNrSmoothness ?? INITIAL_ADJUSTMENTS.colorNrSmoothness,
    cameraProfile: loadedAdjustments.cameraProfile ?? null,
  };
};

export interface AdjustmentGroup {
  label: string;
  keys: string[];
}

export const ADJUSTMENT_GROUPS: Record<string, AdjustmentGroup[]> = {
  basic: [
    { label: 'adjustments.basic.toneMapper', keys: ['toneMapper'] },
    { label: 'adjustments.basic.exposure', keys: [BasicAdjustment.Exposure] },
    { label: 'adjustments.basic.contrast', keys: [BasicAdjustment.Contrast] },
    { label: 'adjustments.basic.highlights', keys: [BasicAdjustment.Highlights] },
    { label: 'adjustments.basic.shadows', keys: [BasicAdjustment.Shadows] },
    { label: 'adjustments.basic.whites', keys: [BasicAdjustment.Whites] },
    { label: 'adjustments.basic.blacks', keys: [BasicAdjustment.Blacks] },
    { label: 'adjustments.basic.brightness', keys: [BasicAdjustment.Brightness] },
    {
      label: 'modals.copyPaste.groups.curves',
      keys: ['curves', 'pointCurves', 'parametricCurve', 'curveMode'],
    },
    {
      // 大师配方身份与强度随复制/同步一起迁移，粘贴端按同一强度渲染
      // （RawLab 转移载荷保留 logical values + strength + settings version）。
      label: 'modals.copyPaste.groups.recipe',
      keys: ['recipeId', 'recipeStrength', 'recipeSettingsVersion'],
    },
  ],
  color: [
    {
      label: 'modals.copyPaste.groups.whiteBalance',
      keys: [ColorAdjustment.Temperature, ColorAdjustment.Tint, ColorAdjustment.WhiteBalance],
    },
    { label: 'modals.copyPaste.groups.presence', keys: [ColorAdjustment.Saturation, ColorAdjustment.Vibrance] },
    {
      label: 'modals.copyPaste.groups.hueShift',
      keys: [ColorAdjustment.Hue],
    },
    { label: 'modals.copyPaste.groups.colorGrading', keys: [ColorAdjustment.ColorGrading] },
    { label: 'modals.copyPaste.groups.colorMixer', keys: [ColorAdjustment.Hsl] },
    { label: 'modals.copyPaste.groups.colorCalibration', keys: ['colorCalibration', 'cameraProfile'] },
  ],
  details: [
    {
      label: 'modals.copyPaste.groups.clarityDehaze',
      keys: [
        DetailsAdjustment.Clarity,
        DetailsAdjustment.Structure,
        DetailsAdjustment.Texture,
        DetailsAdjustment.Dehaze,
        DetailsAdjustment.Centré,
        DetailsAdjustment.CentréX,
        DetailsAdjustment.CentréY,
      ],
    },
    {
      label: 'modals.copyPaste.groups.sharpness',
      keys: [DetailsAdjustment.Sharpness, DetailsAdjustment.SharpnessThreshold, DetailsAdjustment.SharpenRadius],
    },
    {
      label: 'modals.copyPaste.groups.noiseReduction',
      keys: [
        DetailsAdjustment.NoiseIso,
        DetailsAdjustment.LumaNoiseReduction,
        DetailsAdjustment.ColorNoiseReduction,
        DetailsAdjustment.ColorNrDetail,
        DetailsAdjustment.ColorNrSmoothness,
      ],
    },
    {
      label: 'modals.copyPaste.groups.aiDenoise',
      keys: [
        DetailsAdjustment.AiDenoiseEnabled,
        DetailsAdjustment.AiDenoiseMethod,
        DetailsAdjustment.AiDenoiseAmount,
        DetailsAdjustment.AiDenoiseDetail,
      ],
    },
    {
      label: 'modals.copyPaste.groups.chromaticAberration',
      keys: [DetailsAdjustment.ChromaticAberrationRedCyan, DetailsAdjustment.ChromaticAberrationBlueYellow],
    },
    {
      label: 'modals.copyPaste.groups.negativeConversion',
      keys: [
        DetailsAdjustment.NegativeConversionEnabled,
        DetailsAdjustment.NegativeRedWeight,
        DetailsAdjustment.NegativeGreenWeight,
        DetailsAdjustment.NegativeBlueWeight,
        DetailsAdjustment.NegativeExposure,
        DetailsAdjustment.NegativeContrast,
      ],
    },
  ],
  effects: [
    {
      label: 'modals.copyPaste.groups.vignette',
      keys: [
        Effect.VignetteAmount,
        Effect.VignetteFeather,
        Effect.VignetteMidpoint,
        Effect.VignetteRoundness,
        Effect.VignetteCenterX,
        Effect.VignetteCenterY,
      ],
    },
    { label: 'modals.copyPaste.groups.grain', keys: [Effect.GrainAmount, Effect.GrainRoughness, Effect.GrainSize] },
    {
      label: 'modals.copyPaste.groups.halationGlow',
      keys: [CreativeAdjustment.GlowAmount, CreativeAdjustment.HalationAmount, CreativeAdjustment.FlareAmount],
    },
    {
      label: 'modals.copyPaste.groups.lut',
      keys: [
        Effect.LutIntensity,
        Effect.LutName,
        Effect.LutPath,
        Effect.LutSize,
        Effect.LutData,
        Effect.LutIsSceneReferred,
      ],
    },
    {
      label: 'modals.copyPaste.groups.lensBlur',
      keys: [
        Effect.LensBlurEnabled,
        Effect.LensBlurAmount,
        Effect.lensBlurDiffusion,
        Effect.LensBlurShape,
        Effect.LensBlurMinDepth,
        Effect.LensBlurMaxDepth,
        Effect.LensBlurMinFade,
        Effect.LensBlurMaxFade,
      ],
    },
    {
      label: 'modals.copyPaste.groups.fog',
      keys: [
        Effect.FogEnabled,
        Effect.FogAmount,
        Effect.FogStart,
        Effect.FogDensity,
        Effect.FogHeight,
        Effect.FogVariation,
        Effect.FogGlow,
        Effect.FogTemperature,
        Effect.FogTint,
      ],
    },
    {
      label: 'modals.copyPaste.groups.relight',
      keys: [
        Effect.RelightEnabled,
        Effect.RelightLights,
        Effect.RelightAmbient,
        Effect.RelightSoftness,
        Effect.RelightShine,
        Effect.RelightShadows,
        Effect.RelightShadowSoftness,
      ],
    },
  ],
  geometry: [
    { label: 'modals.copyPaste.groups.cropAspectRatio', keys: ['crop', 'aspectRatio'] },
    {
      label: 'modals.copyPaste.groups.transformRotation',
      keys: [
        'rotation',
        'flipHorizontal',
        'flipVertical',
        'orientationSteps',
        TransformAdjustment.TransformDistortion,
        TransformAdjustment.TransformVertical,
        TransformAdjustment.TransformHorizontal,
        TransformAdjustment.TransformRotate,
        TransformAdjustment.TransformAspect,
        TransformAdjustment.TransformScale,
        TransformAdjustment.TransformXOffset,
        TransformAdjustment.TransformYOffset,
      ],
    },
    {
      label: 'modals.copyPaste.groups.lensCorrection',
      keys: [
        LensAdjustment.LensCorrectionMode,
        LensAdjustment.LensMaker,
        LensAdjustment.LensModel,
        LensAdjustment.LensDistortionAmount,
        LensAdjustment.LensVignetteAmount,
        LensAdjustment.LensTcaAmount,
        LensAdjustment.LensDistortionEnabled,
        LensAdjustment.LensTcaEnabled,
        LensAdjustment.LensVignetteEnabled,
      ],
    },
    {
      label: 'modals.copyPaste.groups.guidedPerspective',
      keys: ['guidedPerspective'],
    },
  ],
  masks: [{ label: 'modals.copyPaste.groups.masks', keys: ['masks'] }],
};

export const COPYABLE_ADJUSTMENT_KEYS: string[] = Object.values(ADJUSTMENT_GROUPS)
  .flat()
  .flatMap((group) => group.keys);

const SECTION_KEY_OWNERS: Record<string, string> = Object.fromEntries(
  Object.entries(ADJUSTMENT_SECTIONS).flatMap(([section, keys]) => keys.map((key) => [key, section])),
);

export const areSectionPropsEqual =
  (section: string) =>
  (prev: Record<string, unknown>, next: Record<string, unknown>): boolean => {
    const propKeys = new Set([...Object.keys(prev), ...Object.keys(next)]);
    for (const key of propKeys) {
      if (key !== 'adjustments' && !Object.is(prev[key], next[key])) return false;
    }

    const prevAdjustments = prev.adjustments as Record<string, unknown> | undefined;
    const nextAdjustments = next.adjustments as Record<string, unknown> | undefined;
    if (prevAdjustments === nextAdjustments) return true;
    if (!prevAdjustments || !nextAdjustments) return false;

    const adjustmentKeys = new Set([...Object.keys(prevAdjustments), ...Object.keys(nextAdjustments)]);
    for (const key of adjustmentKeys) {
      if (Object.is(prevAdjustments[key], nextAdjustments[key])) continue;
      const owner = SECTION_KEY_OWNERS[key];
      if (owner === undefined || owner === section) return false;
    }
    return true;
  };

const CANVAS_ADJUSTMENT_KEYS = new Set([
  'vignetteCenterX',
  'vignetteCenterY',
  'vignetteMidpoint',
  'vignetteRoundness',
  'centréX',
  'centréY',
  'relightLights',
]);

const TONAL_ADJUSTMENT_KEYS = new Set(
  Object.keys(SECTION_KEY_OWNERS).filter((key) => !CANVAS_ADJUSTMENT_KEYS.has(key)),
);

export const omitTonalAdjustments = (adjustments: Adjustments): Adjustments => {
  const result: Record<string, unknown> = {};
  for (const key in adjustments) {
    if (!TONAL_ADJUSTMENT_KEYS.has(key)) {
      result[key] = (adjustments as unknown as Record<string, unknown>)[key];
    }
  }
  return result as unknown as Adjustments;
};

const reconcileOrder = (defaultOrder: string[], order: string[] = []): string[] => {
  const savedOrder = order.filter((id, index) => defaultOrder.includes(id) && order.indexOf(id) === index);
  return [...savedOrder, ...defaultOrder.filter((id) => !savedOrder.includes(id))];
};

export const getAdjustmentSectionOrder = (order?: string[]): string[] =>
  reconcileOrder(Object.keys(ADJUSTMENT_SECTIONS), order);

export const getVisibleAdjustmentSections = (layout?: AdjustmentLayout): string[] =>
  getAdjustmentSectionOrder(layout?.sectionOrder).filter((section) => !layout?.hiddenSections?.includes(section));

export const DEFAULT_HIDDEN_ADJUSTMENT_TOOLS = ['chromaticAberration', 'colorCalibration'];

export const getHiddenAdjustmentTools = (layout?: AdjustmentLayout): string[] =>
  layout?.hiddenTools ?? DEFAULT_HIDDEN_ADJUSTMENT_TOOLS;

export const withAdjustmentLayout = (settings: AppSettings, changes: Partial<AdjustmentLayout>): AppSettings => ({
  ...settings,
  adjustmentLayout: { ...settings.adjustmentLayout, ...changes },
});

export interface AdjustmentSectionTool {
  id: string;
  label: string;
  subTools?: Array<string>;
}

export const ADJUSTMENT_SECTION_TOOLS: Record<string, Array<AdjustmentSectionTool>> = {
  color: [
    { id: 'whiteBalance', label: 'adjustments.color.whiteBalance' },
    { id: 'cameraProfile', label: 'adjustments.color.cameraProfile' },
    { id: 'colorPresence', label: 'adjustments.color.presence' },
    { id: 'hue', label: 'adjustments.color.hue' },
    { id: 'colorGrading', label: 'adjustments.color.colorGrading' },
    { id: 'colorMixer', label: 'adjustments.color.colorMixer' },
    { id: 'colorCalibration', label: 'adjustments.color.calibration.title' },
  ],
  details: [
    { id: 'sharpening', label: 'adjustments.details.sharpening' },
    { id: 'presence', label: 'adjustments.details.presence' },
    { id: 'noiseReduction', label: 'adjustments.details.noiseReduction' },
    { id: 'chromaticAberration', label: 'adjustments.details.chromaticAberration' },
    { id: 'negativeConversion', label: 'adjustments.details.negativeConversion' },
  ],
  effects: [
    { id: 'creative', label: 'adjustments.effects.creative' },
    { id: 'spatial', label: 'adjustments.effects.spatial', subTools: ['lensBlur', 'relight', 'fog'] },
    { id: 'lut', label: 'adjustments.effects.lut' },
    { id: 'vignette', label: 'adjustments.effects.vignette' },
    { id: 'grain', label: 'adjustments.effects.grain' },
  ],
};

export const ALL_ADJUSTMENT_TOOLS = Object.values(ADJUSTMENT_SECTION_TOOLS).flat();

export const ADJUSTMENT_TOOLS_BY_ID: Record<string, AdjustmentSectionTool> = Object.fromEntries(
  ALL_ADJUSTMENT_TOOLS.map((tool) => [tool.id, tool]),
);

export const getAdjustmentSectionToolIds = (section: string): string[] =>
  (ADJUSTMENT_SECTION_TOOLS[section] ?? []).map((tool) => tool.id);

const getToolIds = (id: string): Array<string> => {
  const expand = (tool: AdjustmentSectionTool) => tool.subTools ?? [tool.id];
  const sectionTools = ADJUSTMENT_SECTION_TOOLS[id];
  if (sectionTools) {
    return sectionTools.flatMap(expand);
  }
  const tool = ADJUSTMENT_TOOLS_BY_ID[id];
  return tool ? expand(tool) : [id];
};

export const isToolActive = (activeTools: ActiveTools, id: string): boolean =>
  getToolIds(id).some((tool) => activeTools[tool] !== false);

export const setToolActive = (activeTools: ActiveTools, id: string, active: boolean): ActiveTools => ({
  ...activeTools,
  ...Object.fromEntries(getToolIds(id).map((tool) => [tool, active])),
});

export const toggleToolActive = (activeTools: ActiveTools, id: string): ActiveTools =>
  setToolActive(activeTools, id, !isToolActive(activeTools, id));

interface ToolStateSource {
  activeTools?: ActiveTools;
  sectionVisibility?: Record<string, boolean>;
}

export const getActiveTools = (adjustments: ToolStateSource): ActiveTools =>
  adjustments.activeTools ??
  Object.entries(adjustments.sectionVisibility ?? {})
    .filter(([, visible]) => !visible)
    .reduce((activeTools, [id]) => setToolActive(activeTools, id, false), {});

export const mergeActiveTools = (base: ToolStateSource, overrides: ToolStateSource): ActiveTools => ({
  ...getActiveTools(base),
  ...getActiveTools(overrides),
});

export const getAdjustmentToolOrder = (section: string, toolOrder?: Record<string, string[]>): string[] =>
  reconcileOrder(getAdjustmentSectionToolIds(section), toolOrder?.[section]);

// ---------------------------------------------------------------------------
// Adjustment key → owning tool(s)
// ---------------------------------------------------------------------------

/**
 * Maps each tool-gated adjustment key to the tool(s) that must be active for
 * the value to reach the GPU. Mirrors the is_tool_active/get_val gating in
 * src-tauri/src/image_processing.rs (get_global_adjustments_from_json).
 * Keys the backend consumes unconditionally (geometry, toneMapper,
 * showClipping, noiseIso, masks, …) are intentionally absent.
 */
export const ADJUSTMENT_TOOL_OWNERS: Record<string, string[]> = {
  // basic
  [BasicAdjustment.Exposure]: ['basic'],
  [BasicAdjustment.Brightness]: ['basic'],
  [BasicAdjustment.Contrast]: ['basic'],
  [BasicAdjustment.Highlights]: ['basic'],
  [BasicAdjustment.Shadows]: ['basic'],
  [BasicAdjustment.Whites]: ['basic'],
  [BasicAdjustment.Blacks]: ['basic'],
  curves: ['curves'],
  pointCurves: ['curves'],
  parametricCurve: ['curves'],
  curveMode: ['curves'],
  // color
  [ColorAdjustment.Temperature]: ['whiteBalance'],
  [ColorAdjustment.Tint]: ['whiteBalance'],
  [ColorAdjustment.WhiteBalance]: ['whiteBalance'],
  [ColorAdjustment.Saturation]: ['colorPresence'],
  [ColorAdjustment.Vibrance]: ['colorPresence'],
  [ColorAdjustment.Hue]: ['hue'],
  [ColorAdjustment.ColorGrading]: ['colorGrading'],
  [ColorAdjustment.Hsl]: ['colorMixer'],
  colorCalibration: ['colorCalibration'],
  cameraProfile: ['colorCalibration', 'colorPresence', 'colorMixer'],
  // details
  [DetailsAdjustment.Clarity]: ['presence'],
  [DetailsAdjustment.Dehaze]: ['presence'],
  [DetailsAdjustment.Structure]: ['presence'],
  [DetailsAdjustment.Texture]: ['presence'],
  [DetailsAdjustment.Centré]: ['presence'],
  [DetailsAdjustment.CentréX]: ['presence'],
  [DetailsAdjustment.CentréY]: ['presence'],
  [DetailsAdjustment.Sharpness]: ['sharpening'],
  [DetailsAdjustment.SharpnessThreshold]: ['sharpening'],
  [DetailsAdjustment.SharpenRadius]: ['sharpening'],
  [DetailsAdjustment.LumaNoiseReduction]: ['noiseReduction'],
  [DetailsAdjustment.ColorNoiseReduction]: ['noiseReduction'],
  [DetailsAdjustment.ColorNrDetail]: ['noiseReduction'],
  [DetailsAdjustment.ColorNrSmoothness]: ['noiseReduction'],
  [DetailsAdjustment.AiDenoiseEnabled]: ['noiseReduction'],
  [DetailsAdjustment.AiDenoiseMethod]: ['noiseReduction'],
  [DetailsAdjustment.AiDenoiseAmount]: ['noiseReduction'],
  [DetailsAdjustment.AiDenoiseDetail]: ['noiseReduction'],
  [DetailsAdjustment.ChromaticAberrationRedCyan]: ['chromaticAberration'],
  [DetailsAdjustment.ChromaticAberrationBlueYellow]: ['chromaticAberration'],
  [DetailsAdjustment.NegativeConversionEnabled]: ['negativeConversion'],
  [DetailsAdjustment.NegativeRedWeight]: ['negativeConversion'],
  [DetailsAdjustment.NegativeGreenWeight]: ['negativeConversion'],
  [DetailsAdjustment.NegativeBlueWeight]: ['negativeConversion'],
  [DetailsAdjustment.NegativeExposure]: ['negativeConversion'],
  [DetailsAdjustment.NegativeContrast]: ['negativeConversion'],
  // effects
  [Effect.VignetteAmount]: ['vignette'],
  [Effect.VignetteMidpoint]: ['vignette'],
  [Effect.VignetteRoundness]: ['vignette'],
  [Effect.VignetteFeather]: ['vignette'],
  [Effect.VignetteCenterX]: ['vignette'],
  [Effect.VignetteCenterY]: ['vignette'],
  [Effect.GrainAmount]: ['grain'],
  [Effect.GrainSize]: ['grain'],
  [Effect.GrainRoughness]: ['grain'],
  [CreativeAdjustment.GlowAmount]: ['creative'],
  [CreativeAdjustment.HalationAmount]: ['creative'],
  [CreativeAdjustment.FlareAmount]: ['creative'],
  [Effect.LutIntensity]: ['lut'],
  [Effect.LutName]: ['lut'],
  [Effect.LutPath]: ['lut'],
  [Effect.LutSize]: ['lut'],
  [Effect.LutData]: ['lut'],
  [Effect.LutIsSceneReferred]: ['lut'],
  [Effect.LensBlurEnabled]: ['lensBlur'],
  [Effect.LensBlurAmount]: ['lensBlur'],
  [Effect.lensBlurDiffusion]: ['lensBlur'],
  [Effect.LensBlurShape]: ['lensBlur'],
  [Effect.LensBlurMinDepth]: ['lensBlur'],
  [Effect.LensBlurMaxDepth]: ['lensBlur'],
  [Effect.LensBlurMinFade]: ['lensBlur'],
  [Effect.LensBlurMaxFade]: ['lensBlur'],
  [Effect.RelightEnabled]: ['relight'],
  [Effect.RelightLights]: ['relight'],
  [Effect.RelightAmbient]: ['relight'],
  [Effect.RelightSoftness]: ['relight'],
  [Effect.RelightShine]: ['relight'],
  [Effect.RelightShadows]: ['relight'],
  [Effect.RelightShadowSoftness]: ['relight'],
  [Effect.FogEnabled]: ['fog'],
  [Effect.FogAmount]: ['fog'],
  [Effect.FogStart]: ['fog'],
  [Effect.FogDensity]: ['fog'],
  [Effect.FogHeight]: ['fog'],
  [Effect.FogVariation]: ['fog'],
  [Effect.FogGlow]: ['fog'],
  [Effect.FogTemperature]: ['fog'],
  [Effect.FogTint]: ['fog'],
};

/** Returns the tool ids that must be active for any of the given keys to take effect. */
export const getToolOwnersForKeys = (keys: Array<string>): Array<string> => {
  const tools = new Set<string>();
  for (const key of keys) {
    for (const tool of ADJUSTMENT_TOOL_OWNERS[key] ?? []) tools.add(tool);
  }
  return [...tools];
};

// ---------------------------------------------------------------------------
// Preset strength (0–200%)
// ---------------------------------------------------------------------------

/** Controls whose value IS the effect amount (100 = full strength), scaled multiplicatively. */
const STRENGTH_UNIT_KEYS = new Set(['lutIntensity', 'aiDenoiseAmount']);

interface StrengthCurvePoint {
  x: number;
  y: number;
}

const evaluateStrengthCurveY = (curve: Array<StrengthCurvePoint>, targetX: number): number => {
  const len = curve.length;
  if (len === 1) return curve[0].y;
  if (targetX <= curve[0].x) return curve[0].y;
  if (targetX >= curve[len - 1].x) return curve[len - 1].y;

  for (let i = 0; i < len - 1; i++) {
    const p2 = curve[i + 1];
    if (targetX <= p2.x) {
      const p1 = curve[i];
      const range = p2.x - p1.x;
      return range === 0 ? p1.y : p1.y + ((targetX - p1.x) / range) * (p2.y - p1.y);
    }
  }
  return targetX;
};

const scaleStrengthCurve = (presetCurve: Array<StrengthCurvePoint>, base: unknown, k: number) => {
  const baseCurve = Array.isArray(base) ? (base as Array<StrengthCurvePoint>) : [];
  const xVals: number[] = [];
  let p1 = 0;
  let p2 = 0;
  const len1 = baseCurve.length;
  const len2 = presetCurve.length;

  while (p1 < len1 && p2 < len2) {
    const x1 = baseCurve[p1].x;
    const x2 = presetCurve[p2].x;
    if (x1 < x2) {
      xVals.push(x1);
      p1++;
    } else if (x1 > x2) {
      xVals.push(x2);
      p2++;
    } else {
      xVals.push(x1);
      p1++;
      p2++;
    }
  }
  while (p1 < len1) xVals.push(baseCurve[p1++].x);
  while (p2 < len2) xVals.push(presetCurve[p2++].x);

  return xVals.map((x) => {
    const yBase = evaluateStrengthCurveY(baseCurve, x);
    const yPreset = evaluateStrengthCurveY(presetCurve, x);
    const y = yBase + (yPreset - yBase) * k;
    return { x, y: y < 0 ? 0 : y > 255 ? 255 : y };
  });
};

const scaleStrengthRelightLights = (lights: Array<RelightLight>, k: number) =>
  lights.map((light) => ({
    ...light,
    intensity: light.intensity * k,
    temperature: light.temperature * k,
    tint: light.tint * k,
  }));

/**
 * Scales the visual weight of an adjustments object to `strength` percent (0–200).
 *
 * Numeric controls move by the scaled displacement from their default value
 * (`default + (value - default) * k`), so 100% reproduces the original preset
 * and 0% neutralizes it. Curve points are interpolated along the identity line,
 * LUT / AI-denoise intensity scale multiplicatively, masks scale their inner
 * adjustments recursively, and geometry (crop / transform / lens correction)
 * is never scaled. Booleans, enums and strings pass through unchanged except
 * at 0%, where the initial (neutral) value is restored.
 *
 * When the object carries a master recipe, the recipe-owned controls are left
 * untouched: they are governed by the recipe's own `recipeStrength`, which the
 * render pipeline applies on top (double scaling would otherwise make a 50%
 * preset strength compound with a 50% recipe strength).
 */
export const applyStrength = (
  adjustments: Record<string, any>,
  strength: number,
  initial: Record<string, any> = INITIAL_ADJUSTMENTS as unknown as Record<string, any>,
): Record<string, any> => {
  const k = Math.min(200, Math.max(0, strength)) / 100;
  if (k === 1) return { ...adjustments };

  const geometryKeys = new Set(ADJUSTMENT_GROUPS.geometry.flatMap((group) => group.keys));
  const recipeOwnedKeys = adjustments.recipeId
    ? new Set<string>([
        ...RECIPE_SCALAR_KEYS,
        ...RECIPE_REFINEMENT_KEYS,
        'hsl',
        'curves',
        'pointCurves',
        'colorGrading',
      ])
    : null;
  const result: Record<string, any> = {};

  for (const key of Object.keys(adjustments)) {
    const presetVal = adjustments[key];
    const initialVal = initial[key] !== undefined ? initial[key] : (INITIAL_ADJUSTMENTS as any)[key];

    if (geometryKeys.has(key) || recipeOwnedKeys?.has(key)) {
      result[key] = presetVal;
      continue;
    }

    if (k === 0) {
      result[key] = initialVal;
      continue;
    }

    if (typeof presetVal === 'number') {
      if (STRENGTH_UNIT_KEYS.has(key)) {
        result[key] = presetVal * k;
      } else if (typeof initialVal === 'number') {
        result[key] = initialVal + (presetVal - initialVal) * k;
      } else {
        result[key] = presetVal;
      }
      continue;
    }

    if (Array.isArray(presetVal)) {
      if (key === 'masks') {
        result[key] = presetVal.map((container: MaskContainer) => ({
          ...container,
          adjustments: applyStrength((container?.adjustments ?? {}) as Record<string, any>, strength),
        }));
      } else if (key === 'relightLights') {
        result[key] = scaleStrengthRelightLights(presetVal as Array<RelightLight>, k);
      } else if (presetVal.length > 0 && presetVal[0]?.x !== undefined && presetVal[0]?.y !== undefined) {
        result[key] = scaleStrengthCurve(presetVal, initialVal, k);
      } else {
        result[key] = presetVal;
      }
      continue;
    }

    if (presetVal !== null && typeof presetVal === 'object') {
      result[key] = applyStrength(presetVal, strength, (initialVal ?? {}) as Record<string, any>);
      continue;
    }

    result[key] = presetVal;
  }

  return result;
};
