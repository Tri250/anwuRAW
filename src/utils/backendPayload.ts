import { useEditorStore } from '../store/useEditorStore';
import { Adjustments } from './adjustments';
import { toEffectiveAdjustments } from './masterRecipes';

const CACHED_EFFECT_MAP_PREFIX = '__cached__:';
const EFFECT_MAP_KEYS = ['lensBlurDepthMap', 'fogDepthMap', 'relightNormalMap'] as const;
const MAX_TRACKED_EFFECT_MAPS = 16;

const effectMapIds = new Map<string, number>();
let nextEffectMapId = 1;

const getEffectMapId = (value: string): number => {
  let id = effectMapIds.get(value);
  if (id === undefined) {
    id = nextEffectMapId++;
    effectMapIds.set(value, id);
    if (effectMapIds.size > MAX_TRACKED_EFFECT_MAPS) {
      const oldest = effectMapIds.keys().next().value;
      if (oldest !== undefined) effectMapIds.delete(oldest);
    }
  }
  return id;
};

export interface AdjustmentsPayload {
  payload: any;
  markSent(): void;
}

export const prepareAdjustmentsPayload = (adjustments: Adjustments): AdjustmentsPayload => {
  // 大师配方强度统一在送管线前换算：store 保存逻辑值（按 100% 强度写入），
  // 此处按 recipeStrength 实时缩放为渲染消费的有效值。这是所有渲染路径
  // （主预览/导出/未裁剪原图/ROI 补丁/previewOverride/hover 预览）的唯一枢纽，
  // 换算放在这里即全覆盖；无配方挂载时 toEffectiveAdjustments 原样返回。
  const { lensBlurDepthMap, fogDepthMap, relightNormalMap, aiPatches, ...rest } = toEffectiveAdjustments(adjustments);
  const payload: any = structuredClone(rest);
  payload.aiPatches = Array.isArray(aiPatches)
    ? aiPatches.map(({ patchData, ...patch }: any) => ({ ...structuredClone(patch), patchData }))
    : aiPatches;

  const { patchesSentToBackend } = useEditorStore.getState();
  const newlySent = new Set<string>();

  const effectMaps: Record<string, unknown> = { lensBlurDepthMap, fogDepthMap, relightNormalMap };
  const sentEffectMapIds: Record<string, number> = {};
  for (const key of EFFECT_MAP_KEYS) {
    const value = effectMaps[key];
    if (typeof value === 'string' && value.length > 0) {
      const id = getEffectMapId(value);
      const marker = `effectMap:${id}`;
      if (patchesSentToBackend.has(marker)) {
        payload[key] = `${CACHED_EFFECT_MAP_PREFIX}${id}`;
      } else {
        payload[key] = value;
        sentEffectMapIds[key] = id;
        newlySent.add(marker);
      }
    } else if (value !== undefined) {
      payload[key] = value;
    }
  }
  if (Object.keys(sentEffectMapIds).length > 0) {
    payload.effectMapIds = sentEffectMapIds;
  }

  const processSubMasks = (subMasks: any[]) => {
    if (!Array.isArray(subMasks)) return;
    subMasks.forEach((sm: any) => {
      if (sm.id && sm.parameters) {
        const keys = ['mask_data_base64', 'maskDataBase64'];
        let foundMaskData = false;

        for (const key of keys) {
          if (sm.parameters[key] !== undefined && sm.parameters[key] !== null) {
            foundMaskData = true;
            if (patchesSentToBackend.has(sm.id)) {
              sm.parameters[key] = null;
            }
          }
        }
        if (foundMaskData && !patchesSentToBackend.has(sm.id)) {
          newlySent.add(sm.id);
        }
      }
    });
  };

  if (payload.aiPatches && Array.isArray(payload.aiPatches)) {
    payload.aiPatches.forEach((p: any) => {
      if (p.id && p.patchData && !p.isLoading) {
        if (patchesSentToBackend.has(p.id)) {
          p.patchData = null;
        } else {
          newlySent.add(p.id);
        }
      }
      if (p.subMasks) processSubMasks(p.subMasks);
    });
  }

  if (payload.masks && Array.isArray(payload.masks)) {
    payload.masks.forEach((container: any) => {
      if (container.subMasks) processSubMasks(container.subMasks);
    });
  }

  return {
    payload,
    markSent: () => {
      const sent = useEditorStore.getState().patchesSentToBackend;
      newlySent.forEach((id) => sent.add(id));
    },
  };
};
