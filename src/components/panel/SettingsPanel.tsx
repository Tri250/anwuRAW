import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  ArrowLeft,
  Cloud,
  Cpu,
  Folder,
  Loader2,
  RefreshCw,
  Unplug,
  ExternalLink as ExternalLinkIcon,
  Server,
  Info,
  Trash2,
  Wifi,
  WifiOff,
  Plus,
  X,
  SlidersHorizontal,
  Keyboard,
  Bookmark,
  Scaling,
  Image as ImageIcon,
  Mouse,
  Touchpad,
  Search,
  ChevronDown,
  ChevronRight,
  Settings as SettingsIcon,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, Update, DownloadEvent } from '@tauri-apps/plugin-updater';
import type { TFunction } from 'i18next';
import { getVersion } from '@tauri-apps/api/app';
import { motion, AnimatePresence, LayoutGroup } from 'framer-motion';
import clsx from 'clsx';
import { toast } from 'react-toastify';
import { ClerkProvider, SignIn, useClerk } from '@clerk/react';
import { useShallow } from 'zustand/react/shallow';
import { useCloudStore } from '../../store/useCloudStore';
import Button from '../ui/Button';
import ConfirmModal from '../modals/ConfirmModal';
import Dropdown, { OptionItem } from '../ui/Dropdown';
import Switch from '../ui/Switch';
import Input from '../ui/Input';
import Slider from '../ui/Slider';
import { ThemeProps, THEMES, DEFAULT_THEME_ID } from '../../utils/themes';
import { useTranslation } from 'react-i18next';
import { Invokes, WatchedFolderConfig } from '../ui/AppProperties';
import { open as openDirectoryDialog } from '@tauri-apps/plugin-dialog';
import {
  formatKeyCode,
  getDefaultCombo,
  KeybindDefinition,
  KEYBIND_DEFINITIONS,
  KEYBIND_SECTIONS,
  normalizeCombo,
} from '../../utils/keyboardUtils';
import Text from '../ui/Text';
import { TextColors, TextVariants, TextWeights } from '../../types/typography';
import { useOsPlatform } from '../../hooks/useOsPlatform';
import { pushExitLayer, removeExitLayer } from '../../utils/androidBackRegistry';
import { useCloudUsage } from '../../hooks/useCloudUsage';
import { open } from '@tauri-apps/plugin-shell';
import ImmichSettings from '../immich/ImmichSettings';
import DataManagementSettings from './settings/DataManagementSettings';

interface ConfirmModalState {
  confirmText: string;
  confirmVariant: string;
  isOpen: boolean;
  message: string;
  onConfirm(): void;
  title: string;
}

interface KeybindRowProps {
  def: KeybindDefinition;
  currentCombo?: string[];
  osPlatform: string;
  onSave: (action: string, combo: string[]) => void;
  recordingAction: string | null;
  onStartRecording: (action: string) => void;
  isConflicting: boolean;
}

interface SettingItemProps {
  children: any;
  description?: string;
  label: string;
}

interface SettingsPanelProps {
  appSettings: any;
  onBack(): void;
  onLibraryRefresh(): void;
  onSettingsChange(settings: any): Promise<void>;
  rootPaths: string[];
}

interface TestStatus {
  message: string;
  success: boolean | null;
  testing: boolean;
}

interface MyLens {
  maker: string;
  model: string;
}

const EXECUTE_TIMEOUT = 3000;
const DEFAULT_BASELINE_EXPOSURE = 0.7;

const resolutions: OptionItem<number>[] = [
  { value: 720, label: '720px' },
  { value: 1280, label: '1280px' },
  { value: 1920, label: '1920px' },
  { value: 2560, label: '2560px' },
  { value: 3840, label: '3840px' },
];

const smallThumbnailResolutions: OptionItem<number>[] = [
  { value: 240, label: '240px' },
  { value: 360, label: '360px' },
  { value: 480, label: '480px' },
  { value: 640, label: '640px' },
  { value: 720, label: '720px' },
];

const exportMemoryLimits: OptionItem<number>[] = [
  { value: 50, label: '50%' },
  { value: 65, label: '65%' },
  { value: 80, label: '80%' },
  { value: 90, label: '90%' },
];

const mediumThumbnailResolutions: OptionItem<number>[] = [
  { value: 720, label: '720px' },
  { value: 1024, label: '1024px' },
  { value: 1280, label: '1280px' },
  { value: 1440, label: '1440px' },
  { value: 1920, label: '1920px' },
];

const zoomMultiplierOptions: OptionItem<number>[] = [
  { value: 1.0, label: '1.0x (Native)' },
  { value: 0.75, label: '0.75x' },
  { value: 0.5, label: '0.50x (Half)' },
  { value: 0.25, label: '0.25x' },
];

type GpuReasonTranslate = TFunction<'translation', undefined>;

// GPU 降级诊断的本地化（交付项⑤）：后端 wgpu 能力判定返回的是结构化英文
// 原因串（platform_features.rs），此处按已知前缀匹配翻译，未知串原样透传，
// 保证后端新增诊断不会因缺少翻译而显示为空。
const localizeGpuReason = (reason: string | null | undefined, t: GpuReasonTranslate): string => {
  const raw = (reason || '').trim();
  if (!raw) return '';
  const adapterInParens = (after: string): string => {
    const idx = raw.indexOf(after);
    if (idx === -1) return '';
    const rest = raw.slice(idx + after.length);
    const match = rest.match(/[(（]([^)）]+)[)）]/);
    return match ? match[1].trim() : rest.trim().replace(/[.;。]+$/, '');
  };
  if (raw.startsWith('Hardware adapter detected')) {
    return t('settings.processing.gpuReasonDisplayPending', {
      adapter: adapterInParens('detected'),
    });
  }
  if (raw.startsWith('wgpu preview disabled on this platform')) {
    return t('settings.processing.gpuReasonPlatformDisabled', {
      adapter: adapterInParens('adapter:'),
    });
  }
  if (raw.startsWith('wgpu preview disabled in settings')) {
    return t('settings.processing.gpuReasonSettingDisabled');
  }
  if (raw.startsWith('No wgpu adapter available')) {
    return t('settings.processing.gpuReasonNoAdapter');
  }
  if (raw.startsWith('Software renderer detected')) {
    return t('settings.processing.gpuReasonSoftware', {
      adapter: adapterInParens('detected'),
    });
  }
  if (raw.startsWith('Hardware adapter:')) {
    return t('settings.processing.gpuReasonHardware', {
      adapter: raw
        .slice('Hardware adapter:'.length)
        .trim()
        .replace(/[.;。]+$/, ''),
    });
  }
  return raw;
};

const KeybindRow = ({
  def,
  currentCombo,
  osPlatform,
  onSave,
  recordingAction,
  onStartRecording,
  isConflicting,
}: KeybindRowProps) => {
  const { t } = useTranslation();
  const recording = recordingAction === def.action;

  useEffect(() => {
    if (!recording) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onSave(def.action, []);
        onStartRecording('');
        return;
      }
      e.preventDefault();
      const parts = normalizeCombo(e, osPlatform);
      if (parts.length > 0 && !['ctrl', 'shift', 'alt'].includes(parts[parts.length - 1])) {
        onSave(def.action, parts);
        onStartRecording('');
      }
    };
    window.addEventListener('keydown', handler, { capture: true });
    return () => window.removeEventListener('keydown', handler, { capture: true });
  }, [recording, def.action, onSave, onStartRecording]);

  const displayCombo =
    currentCombo !== undefined ? (currentCombo.length ? currentCombo : null) : getDefaultCombo(def, osPlatform);

  return (
    <div className="flex justify-between items-center py-2">
      <Text variant={TextVariants.label}>{t(def.description as any)}</Text>
      <div className="flex items-center gap-1">
        {isConflicting && <span className="text-yellow-400 text-xs">⚠</span>}
        <button
          onClick={() => onStartRecording(def.action)}
          className="flex items-center gap-1 flex-wrap shrink-0 cursor-pointer"
        >
          {recording ? (
            <Text
              as="kbd"
              variant={TextVariants.small}
              color={TextColors.accent}
              weight={TextWeights.semibold}
              className="px-2 py-1 font-sans bg-bg-primary border border-accent rounded-md animate-pulse"
            >
              {t('settings.controls.pressKey')}
            </Text>
          ) : (
            <Text
              as="kbd"
              variant={TextVariants.small}
              color={TextColors.primary}
              weight={TextWeights.semibold}
              className={`px-2 py-1 font-sans bg-bg-primary border rounded-md cursor-pointer hover:border-accent transition-colors ${isConflicting ? 'border-yellow-400' : 'border-border-color'}`}
            >
              {displayCombo ? (
                displayCombo.map((k) => formatKeyCode(k, osPlatform)).join(' + ')
              ) : (
                <span className="text-text-secondary italic">{t('settings.controls.notAssigned')}</span>
              )}
            </Text>
          )}
        </button>
      </div>
    </div>
  );
};

const SettingItem = ({ children, description, label }: SettingItemProps) => (
  <div>
    <Text variant={TextVariants.heading} className="block mb-2">
      {label}
    </Text>
    {children}
    {description && (
      // leading-relaxed keeps multi-line CJK descriptions readable on the
      // higher-DPI Android screen without changing the desktop rhythm.
      <Text variant={TextVariants.small} className="mt-2 leading-relaxed">
        {description}
      </Text>
    )}
  </div>
);

interface AiProviderSwitchProps {
  selectedProvider: string;
  onProviderChange: (provider: string) => void;
}

const AiProviderSwitch = ({ selectedProvider, onProviderChange }: AiProviderSwitchProps) => {
  const { t } = useTranslation();

  const aiProviders = useMemo(
    () => [
      { id: 'cpu', label: t('settings.processing.ai.providers.cpu'), icon: Cpu },
      { id: 'ai-connector', label: t('settings.processing.ai.providers.aiConnector'), icon: Server },
      { id: 'cloud', label: t('settings.processing.ai.providers.cloud'), icon: Cloud },
      { id: 'ai-free', label: t('settings.processing.ai.providers.aiFree'), icon: Unplug },
    ],
    [t],
  );

  return (
    <div className="relative flex w-full p-1 bg-bg-primary rounded-md border border-border-color">
      {aiProviders.map((provider) => (
        <button
          key={provider.id}
          onClick={() => onProviderChange(provider.id)}
          className={clsx(
            'relative flex-1 min-w-0 flex items-center justify-center gap-2 px-1.5 py-2 min-[1200px]:px-3 text-sm font-medium rounded-md transition-colors cursor-pointer',
            {
              'text-text-primary hover:bg-surface': selectedProvider !== provider.id,
              'text-button-text': selectedProvider === provider.id,
            },
          )}
          style={{ WebkitTapHighlightColor: 'transparent' }}
        >
          {selectedProvider === provider.id && (
            <motion.span
              layoutId="ai-provider-switch-bubble"
              className="absolute inset-0 z-0 bg-accent"
              style={{ borderRadius: 6 }}
              transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
            />
          )}
          <span className="relative z-10 flex items-center min-w-0">
            <provider.icon size={16} className="mr-2 shrink-0" />
            <span className="truncate">{provider.label}</span>
          </span>
        </button>
      ))}
    </div>
  );
};

const signInAppearance = {
  variables: {
    colorBackground: 'transparent',
    colorInput: 'transparent',
    colorForeground: 'inherit',
    colorInputForeground: 'inherit',
    colorPrimaryForeground: 'inherit',
    colorBorder: 'transparent',
    colorShadow: 'none',
    colorNeutral: 'inherit',
  },
  elements: {
    rootBox: '',
    cardBox: '!shadow-none !m-0 !p-0 !rounded-none',
    card: '!bg-transparent !border-none !shadow-none !py-0 !px-1 !rounded-none',
    header: '!hidden',
    formFieldLabel: '!text-base !font-semibold !text-text-primary !block !mb-2',
    formFieldAction: '!text-text-secondary hover:!text-text-primary !transition-colors !no-underline hover:!underline',
    formFieldInput:
      '!bg-bg-primary !border !border-border-color !text-text-primary focus:!border-accent focus:!ring-1 focus:!ring-accent !rounded-md !px-3 !py-2',
    formButtonPrimary:
      '!bg-accent !text-button-text hover:!bg-accent/90 !shadow-none !transition-colors !rounded-md !mt-4 !py-2',
    footer: '!bg-transparent !p-0 !mt-4 opacity-50 hover:opacity-100 transition-opacity',
    footerAction: '!hidden',
    identityPreview: '!bg-bg-primary !border !border-border-color !rounded-md !mb-4',
    identityPreviewText: '!text-text-primary !font-medium',
    identityPreviewEditButtonIcon: '!text-text-secondary hover:!text-text-primary !transition-colors',
  },
};

const SignInWhenReady = () => {
  const clerk = useClerk();
  const [, forceRender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (clerk.loaded) {
      forceRender();
      return;
    }
    const id = window.setInterval(() => {
      if (clerk.loaded) {
        window.clearInterval(id);
        forceRender();
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [clerk]);

  return <SignIn routing="hash" fallbackRedirectUrl="/" forceRedirectUrl="/" appearance={signInAppearance} />;
};

const CloudDashboard = () => {
  const user = useCloudStore((s) => s.user);
  const signOut = useCloudStore((s) => s.signOut);
  const { t } = useTranslation();
  const { cloudUsage, isPro } = useCloudUsage();

  const quietButtonClass =
    'bg-transparent text-text-secondary hover:text-text-primary hover:bg-surface border-none shadow-none';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <Text variant={TextVariants.heading} className="truncate">
            {user?.fullName || user?.primaryEmailAddress?.emailAddress}
          </Text>
          <Text variant={TextVariants.small} color={isPro ? TextColors.success : TextColors.error}>
            {isPro
              ? t('settings.processing.ai.cloud.signedIn.active')
              : t('settings.processing.ai.cloud.signedIn.inactive')}
          </Text>
        </div>
        <div className="flex gap-1 shrink-0">
          <Button
            variant="ghost"
            className={quietButtonClass}
            onClick={() => open('https://www.getrapidraw.com/dashboard')}
          >
            {t('settings.processing.ai.cloud.signedIn.manage')} <ExternalLinkIcon size={14} className="ml-1" />
          </Button>
          <Button
            variant="ghost"
            className={quietButtonClass}
            onClick={async () => {
              await signOut();
            }}
          >
            {t('settings.processing.ai.cloud.signedIn.logout')}
          </Button>
        </div>
      </div>

      {isPro ? (
        <div className="bg-surface p-4 rounded-md">
          <div className="flex justify-between items-center mb-2">
            <Text variant={TextVariants.label}>{t('settings.processing.ai.cloud.signedIn.usage')}</Text>
            <Text variant={TextVariants.small}>
              {t('settings.processing.ai.cloud.signedIn.usageStats', {
                requests: cloudUsage?.requests ?? 0,
                limit: cloudUsage?.limit ?? 200,
              })}
            </Text>
          </div>
          <div className="w-full bg-bg-primary rounded-full h-2">
            <div
              className="bg-accent h-2 rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, ((cloudUsage?.requests ?? 0) / (cloudUsage?.limit ?? 200)) * 100)}%` }}
            />
          </div>
        </div>
      ) : (
        <Text variant={TextVariants.small} className="leading-relaxed">
          {t('settings.processing.ai.cloud.signedOut.upgradeDesc')}{' '}
          <button
            onClick={() => open('https://www.getrapidraw.com/cloud')}
            className="text-accent hover:underline focus:outline-none cursor-pointer"
          >
            {t('settings.processing.ai.cloud.signedOut.upgradeBtn')}
          </button>
        </Text>
      )}
    </div>
  );
};

interface CanvasInputModeSwitchProps {
  mode: 'mouse' | 'trackpad';
  onModeChange: (mode: 'mouse' | 'trackpad') => void;
}

const CanvasInputModeSwitch = ({ mode, onModeChange }: CanvasInputModeSwitchProps) => {
  const { t } = useTranslation();

  const canvasInputModes = useMemo(
    () => [
      { id: 'mouse', label: t('settings.controls.modes.mouse'), icon: Mouse },
      { id: 'trackpad', label: t('settings.controls.modes.trackpad'), icon: Touchpad },
    ],
    [t],
  );

  return (
    <div className="relative flex w-full p-1 bg-bg-primary rounded-md border border-border-color">
      {canvasInputModes.map((item) => (
        <button
          key={item.id}
          onClick={() => onModeChange(item.id as 'mouse' | 'trackpad')}
          className={clsx(
            'relative flex-1 min-w-0 flex items-center justify-center gap-2 px-1.5 py-2 min-[1200px]:px-3 text-sm font-medium rounded-md transition-colors cursor-pointer',
            {
              'text-text-primary hover:bg-surface': mode !== item.id,
              'text-button-text': mode === item.id,
            },
          )}
          style={{ WebkitTapHighlightColor: 'transparent' }}
        >
          {mode === item.id && (
            <motion.span
              layoutId="canvas-input-mode-switch-bubble"
              className="absolute inset-0 z-0 bg-accent"
              style={{ borderRadius: 6 }}
              transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
            />
          )}
          <span className="relative z-10 flex items-center min-w-0">
            <item.icon size={16} className="mr-2 shrink-0" />
            <span className="truncate">{item.label}</span>
          </span>
        </button>
      ))}
    </div>
  );
};

interface PreviewModeSwitchProps {
  mode: 'static' | 'dynamic';
  onModeChange: (mode: 'static' | 'dynamic') => void;
}

const PreviewModeSwitch = ({ mode, onModeChange }: PreviewModeSwitchProps) => {
  const { t } = useTranslation();

  const previewModes = useMemo(
    () => [
      { id: 'static', label: t('settings.processing.modes.static'), icon: ImageIcon },
      { id: 'dynamic', label: t('settings.processing.modes.dynamic'), icon: Scaling },
    ],
    [t],
  );

  return (
    <div className="relative flex w-full p-1 bg-bg-primary rounded-md border border-border-color">
      {previewModes.map((item) => (
        <button
          key={item.id}
          onClick={() => onModeChange(item.id as 'static' | 'dynamic')}
          className={clsx(
            'relative flex-1 min-w-0 flex items-center justify-center gap-2 px-1.5 py-2 min-[1200px]:px-3 text-sm font-medium rounded-md transition-colors cursor-pointer',
            {
              'text-text-primary hover:bg-surface': mode !== item.id,
              'text-button-text': mode === item.id,
            },
          )}
          style={{ WebkitTapHighlightColor: 'transparent' }}
        >
          {mode === item.id && (
            <motion.span
              layoutId="preview-mode-switch-bubble"
              className="absolute inset-0 z-0 bg-accent"
              style={{ borderRadius: 6 }}
              transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
            />
          )}
          <span className="relative z-10 flex items-center min-w-0">
            <item.icon size={16} className="mr-2 shrink-0" />
            <span className="truncate">{item.label}</span>
          </span>
        </button>
      ))}
    </div>
  );
};

// 模块级共享：应用启动自动检查的结果供设置面板展示，避免为此引入全局 store。
export const sharedUpdateCheckResult: { update: Update | null; error: string; checkedAt: number } = {
  update: null,
  error: '',
  checkedAt: 0,
};

const UPDATE_CHECK_TIMEOUT_MS = 20_000;

function UpdaterSettings({
  appSettings,
  onSettingsChange,
}: {
  appSettings: any;
  onSettingsChange(settings: any): Promise<void>;
}) {
  const { t } = useTranslation();
  const osPlatform = useOsPlatform();
  const [currentVersion, setCurrentVersion] = useState('');
  const [status, setStatus] = useState<'idle' | 'checking' | 'downloading' | 'installing'>('idle');
  const [update, setUpdate] = useState<Update | null>(sharedUpdateCheckResult.update);
  const [error, setError] = useState(sharedUpdateCheckResult.error);
  const [lastCheckedAt, setLastCheckedAt] = useState<number>(sharedUpdateCheckResult.checkedAt);
  const [downloaded, setDownloaded] = useState(0);
  const [contentLength, setContentLength] = useState<number | null>(null);

  useEffect(() => {
    getVersion()
      .then(setCurrentVersion)
      .catch(() => setCurrentVersion(''));
  }, []);

  const runCheck = useCallback(async () => {
    setStatus('checking');
    setError('');
    setUpdate(null);
    setDownloaded(0);
    setContentLength(null);
    try {
      // The updater plugin has no timeout of its own: on a blocked or half-open
      // network the request can hang indefinitely, which leaves the button
      // stuck in "checking" and makes a later click look like it did nothing.
      // Race the check against a hard deadline so every click ends in a state.
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        check(),
        new Promise<never>((_, reject) => {
          timeoutTimer = setTimeout(() => reject(new Error(t('settings.updater.timeout'))), UPDATE_CHECK_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timeoutTimer));
      const now = Date.now();
      sharedUpdateCheckResult.update = result ?? null;
      sharedUpdateCheckResult.error = '';
      sharedUpdateCheckResult.checkedAt = now;
      setLastCheckedAt(now);
      setUpdate(result ?? null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[updater] check failed:', err);
      const now = Date.now();
      sharedUpdateCheckResult.update = null;
      sharedUpdateCheckResult.error = message;
      sharedUpdateCheckResult.checkedAt = now;
      setLastCheckedAt(now);
      setError(message);
    } finally {
      setStatus('idle');
    }
  }, [t]);

  const installUpdate = useCallback(async () => {
    if (!update) return;
    setStatus('downloading');
    setError('');
    try {
      await update.downloadAndInstall((event: DownloadEvent) => {
        switch (event.event) {
          case 'Started':
            setContentLength(event.data.contentLength ?? null);
            break;
          case 'Progress':
            setDownloaded((prev) => prev + event.data.chunkLength);
            break;
          case 'Finished':
            setStatus('installing');
            break;
        }
      });
      setStatus('installing');
      await relaunch();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus('idle');
    }
  }, [update]);

  if (osPlatform === 'android') {
    return null;
  }

  const isBusy = status === 'checking' || status === 'downloading' || status === 'installing';
  const progressLabel =
    contentLength && contentLength > 0
      ? `${t('settings.updater.downloading')} ${Math.min(100, Math.round((downloaded / contentLength) * 100))}%`
      : t('settings.updater.downloading');

  return (
    <>
      <SettingItem label={t('settings.updater.autoCheck')} description={t('settings.updater.autoCheckDesc')}>
        <Switch
          checked={appSettings?.autoCheckUpdates ?? false}
          id="auto-check-updates-toggle"
          label={t('settings.updater.autoCheck')}
          onChange={(checked) => onSettingsChange({ ...appSettings, autoCheckUpdates: checked })}
        />
      </SettingItem>

      <SettingItem
        label={
          currentVersion
            ? t('settings.updater.currentVersion', { version: currentVersion })
            : t('settings.updater.title')
        }
        description={t('settings.updater.desc')}
      >
        <Button onClick={runCheck} disabled={isBusy}>
          {status === 'checking' ? (
            <>
              <Loader2 size={14} className="mr-1 animate-spin" />
              {t('settings.updater.checking')}
            </>
          ) : (
            t('settings.updater.checkNow')
          )}
        </Button>
      </SettingItem>

      {update && (
        <SettingItem
          label={t('settings.updater.available', { version: update.version })}
          description={
            status === 'downloading'
              ? progressLabel
              : status === 'installing'
                ? t('settings.updater.installing')
                : t('settings.updater.releaseReady')
          }
        >
          <Button onClick={installUpdate} disabled={status === 'downloading' || status === 'installing'}>
            {t('settings.updater.downloadInstall')}
          </Button>
        </SettingItem>
      )}

      {status === 'checking' && !update && (
        <div className="flex items-start gap-2 rounded-lg border border-border-color bg-bg-primary px-3 py-2">
          <span className="mt-1.5 h-2 w-2 shrink-0 animate-pulse rounded-full bg-accent" />
          <Text variant={TextVariants.small} color={TextColors.secondary}>
            {t('settings.updater.connecting')}
          </Text>
        </div>
      )}

      {!update && !error && status === 'idle' && lastCheckedAt > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-border-color bg-bg-primary px-3 py-2">
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-green-500" />
          <Text variant={TextVariants.small} color={TextColors.secondary}>
            {t('settings.updater.upToDate', { version: currentVersion })}{' '}
            {t('settings.updater.lastChecked', { time: new Date(lastCheckedAt).toLocaleTimeString() })}
          </Text>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2">
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500" />
          <div className="space-y-1">
            <Text variant={TextVariants.small} color={TextColors.error} className="leading-relaxed">
              {t('settings.updater.failed', { error })}
            </Text>
            <Text variant={TextVariants.small} color={TextColors.secondary} className="leading-relaxed">
              {t('settings.updater.networkHint')}
            </Text>
          </div>
        </div>
      )}
    </>
  );
}

interface WatchedFolderStatus {
  path: string;
  enabled: boolean;
  knownImages: number;
  pendingImages: number;
  lastScanUnixMs: number;
  lastNewImages: string[];
}

interface GpuAdapterReport {
  probed: boolean;
  name: string;
  backend: string;
  isSoftware: boolean;
  wgpuRenderingActive: boolean;
  /** "surface" | "compute" | "cpu" — 预览的产出方式。 */
  previewMode?: string;
  reason: string;
}

// Watched-folder auto-ingest: folder list is persisted in settings while the
// backend watcher restarts on every change via set_watched_folders.
function WatchedFoldersSettings({
  appSettings,
  onSettingsChange,
}: {
  appSettings: any;
  onSettingsChange(settings: any): Promise<void>;
}) {
  const { t } = useTranslation();
  const folders: WatchedFolderConfig[] = appSettings?.watchedFolders || [];
  const [statusList, setStatusList] = useState<WatchedFolderStatus[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const refreshStatus = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const status: WatchedFolderStatus[] = await invoke(Invokes.GetWatchedFolderStatus);
      setStatusList(status);
    } catch (error) {
      console.error('Failed to load watched folder status:', error);
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus, folders.length]);

  const persistFolders = async (updated: WatchedFolderConfig[]) => {
    await onSettingsChange({ ...appSettings, watchedFolders: updated });
    try {
      await invoke(Invokes.SetWatchedFolders, { folders: updated });
    } catch (error) {
      console.error('Failed to update watched folders:', error);
    }
    refreshStatus();
  };

  const handleAddFolder = async () => {
    try {
      const selected = await openDirectoryDialog({
        directory: true,
        multiple: false,
        title: t('settings.watchedFolders.add'),
      });
      if (!selected || typeof selected !== 'string') return;
      if (folders.some((folder) => folder.path === selected)) {
        toast.info(t('settings.watchedFolders.duplicate', { path: selected }));
        return;
      }
      await persistFolders([...folders, { path: selected, enabled: true }]);
    } catch (error) {
      console.error('Failed to add watched folder:', error);
    }
  };

  return (
    <div>
      <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
        {t('settings.watchedFolders.title')}
      </Text>
      <Text className="mb-4">{t('settings.watchedFolders.desc')}</Text>

      <div className="space-y-2">
        {folders.length === 0 && (
          <Text variant={TextVariants.small} color={TextColors.secondary}>
            {t('settings.watchedFolders.empty')}
          </Text>
        )}
        {folders.map((folder) => {
          const status = statusList.find((s) => s.path === folder.path);
          return (
            <div key={folder.path} className="flex items-center gap-3 bg-bg-primary rounded-lg p-3">
              <Folder size={16} className="text-text-secondary shrink-0" />
              <div className="grow min-w-0">
                <Text variant={TextVariants.label} color={TextColors.primary} className="truncate block">
                  {folder.path}
                </Text>
                <Text variant={TextVariants.small} color={TextColors.secondary}>
                  {status
                    ? t('settings.watchedFolders.statusSummary', {
                        known: status.knownImages,
                        pending: status.pendingImages,
                      })
                    : t('settings.watchedFolders.statusUnknown')}
                </Text>
              </div>
              <Switch
                checked={folder.enabled}
                label={t('settings.watchedFolders.enabled')}
                onChange={(checked) =>
                  persistFolders(folders.map((f) => (f.path === folder.path ? { ...f, enabled: checked } : f)))
                }
              />
              <button
                className="p-1.5 rounded-md text-text-secondary hover:text-red-400 hover:bg-surface transition-colors cursor-pointer"
                onClick={() => persistFolders(folders.filter((f) => f.path !== folder.path))}
                data-tooltip={t('settings.watchedFolders.remove')}
              >
                <Trash2 size={15} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 mt-4">
        <Button variant="secondary" className="h-8 text-sm" onClick={handleAddFolder}>
          <Plus size={14} className="mr-1" /> {t('settings.watchedFolders.add')}
        </Button>
        <Button variant="secondary" className="h-8 text-sm" onClick={refreshStatus} disabled={isRefreshing}>
          {isRefreshing ? (
            <Loader2 size={14} className="mr-1 animate-spin" />
          ) : (
            <RefreshCw size={14} className="mr-1" />
          )}
          {t('settings.watchedFolders.refresh')}
        </Button>
      </div>
    </div>
  );
}

export default function SettingsPanel({
  appSettings,
  onBack,
  onLibraryRefresh,
  onSettingsChange,
  rootPaths,
}: SettingsPanelProps) {
  const { authStatus, clerk, user, initAuth } = useCloudStore(
    useShallow((s) => ({ authStatus: s.authStatus, clerk: s.clerk, user: s.user, initAuth: s.initAuth })),
  );
  const { t, i18n } = useTranslation();
  const [confirmModalState, setConfirmModalState] = useState<ConfirmModalState>({
    confirmText: t('settings.data.modals.confirmClear'),
    confirmVariant: 'primary',
    isOpen: false,
    message: '',
    onConfirm: () => {},
    title: '',
  });
  const [testStatus, setTestStatus] = useState<TestStatus>({ message: '', success: null, testing: false });
  const [hasInteractedWithLivePreview, setHasInteractedWithLivePreview] = useState(false);
  const [isAdvancedProcessingExpanded, setIsAdvancedProcessingExpanded] = useState(false);
  const [recordingAction, setRecordingAction] = useState<string | null>(null);
  const [keybindSearch, setKeybindSearch] = useState('');

  const [aiProvider, setAiProvider] = useState(appSettings?.aiProvider || 'cpu');
  const [aiConnectorAddress, setAiConnectorAddress] = useState<string>(appSettings?.aiConnectorAddress || '');
  const [newShortcut, setNewShortcut] = useState('');
  const [newAiTag, setNewAiTag] = useState('');

  const [lensMakers, setLensMakers] = useState<string[]>([]);
  const [lensModels, setLensModels] = useState<string[]>([]);
  const [tempLensMaker, setTempLensMaker] = useState<string>('');
  const [tempLensModel, setTempLensModel] = useState<string>('');

  const osPlatform = useOsPlatform();
  const [processingSettings, setProcessingSettings] = useState({
    editorPreviewResolution: appSettings?.editorPreviewResolution || 1920,
    smallThumbnailResolution: appSettings?.smallThumbnailResolution || 480,
    mediumThumbnailResolution: appSettings?.mediumThumbnailResolution || 1280,
    rawHighlightCompression: appSettings?.rawHighlightCompression ?? 2.5,
    baselineExposure: appSettings?.baselineExposure ?? DEFAULT_BASELINE_EXPOSURE,
    processingBackend: appSettings?.processingBackend || 'auto',
    linuxGpuOptimization: appSettings?.linuxGpuOptimization ?? false,
    highResZoomMultiplier: appSettings?.highResZoomMultiplier || 1.0,
    useFullDpiRendering: appSettings?.useFullDpiRendering ?? false,
    // P0-1: 前端缺省值与后端 AppSettings::default 保持一致（Android 默认尝试
    // GPU compute 预览，探测失败由后端自动回退 CPU；Linux 维持默认关闭）。
    useWgpuRenderer: appSettings?.useWgpuRenderer ?? (osPlatform === 'linux' ? false : true),
    // 自检修复：前端缺省值与后端 AppSettings::default 的 Android 分档保持一致
    // （缩略图线程 2、图像缓存 2GB），避免 Android 上未显式设置时 UI 显示与
    // 后端实际生效值不一致。
    thumbnailWorkerThreads: appSettings?.thumbnailWorkerThreads ?? (osPlatform === 'android' ? 2 : 4),
    imageCacheSize: appSettings?.imageCacheSize ?? (osPlatform === 'android' ? 2 : 5),
    rawPreprocessingColorNr: appSettings?.rawPreprocessingColorNr ?? 0.5,
    rawPreprocessingSharpening: appSettings?.rawPreprocessingSharpening ?? 0.35,
    applyPreprocessingToNonRaws: appSettings?.applyPreprocessingToNonRaws ?? false,
    useAppleRaw9: appSettings?.useAppleRaw9 ?? false,
  });
  const [restartRequired, setRestartRequired] = useState(false);
  const [gpuReport, setGpuReport] = useState<GpuAdapterReport | null>(null);
  const [activeCategory, setActiveCategory] = useState('general');
  const categoryScrollRef = useRef<HTMLDivElement>(null);
  const [dpr, setDpr] = useState(() => (typeof window !== 'undefined' ? window.devicePixelRatio : 1));

  useEffect(() => {
    invoke<GpuAdapterReport>(Invokes.GetGpuAdapterInfo)
      .then((report) => setGpuReport(report))
      .catch((error) => console.error('Failed to load GPU adapter info:', error));
  }, []);

  const settingCategories = useMemo(
    () => [
      { id: 'general', label: t('settings.categories.general'), icon: SlidersHorizontal },
      { id: 'processing', label: t('settings.categories.processing'), icon: Cpu },
      // 设置域修复（Android）：快捷键为桌面键盘专有，触屏设备无实效，隐藏分区入口。
      ...(osPlatform !== 'android'
        ? [{ id: 'shortcuts', label: t('settings.categories.shortcuts'), icon: Keyboard }]
        : []),
    ],
    [t, osPlatform],
  );

  const exportWorkerThreadOptions = useMemo<OptionItem<number>[]>(
    () => [
      { value: 0, label: t('settings.processing.advanced.auto') },
      ...[1, 2, 3, 4, 6, 8].map((threads) => ({ value: threads, label: String(threads) })),
    ],
    [t],
  );

  const livePreviewQualityOptions = useMemo<OptionItem<string>[]>(
    () => [
      { value: 'high', label: t('settings.processing.qualities.high') },
      { value: 'performance', label: t('settings.processing.qualities.performance') },
    ],
    [t],
  );

  const filteredBackendOptions = useMemo<OptionItem<string>[]>(() => {
    const rawOptions = [
      { value: 'auto', label: t('settings.processing.backends.auto') },
      { value: 'vulkan', label: t('settings.processing.backends.vulkan') },
      { value: 'dx12', label: t('settings.processing.backends.dx12') },
      { value: 'metal', label: t('settings.processing.backends.metal') },
      { value: 'gl', label: t('settings.processing.backends.gl') },
    ];
    return rawOptions.filter((opt) => {
      if (opt.value === 'metal' && osPlatform !== 'macos') return false;
      if (opt.value === 'dx12' && (osPlatform === 'macos' || osPlatform === 'android')) return false;
      // 自检修复（Android）：DirectX 12 / Metal 在 Android 上均为无效后端，隐藏
      return true;
    });
  }, [t, osPlatform]);

  const linearRawOptions = useMemo<OptionItem<string>[]>(
    () => [
      { value: 'auto', label: t('settings.processing.preprocessing.linearOptions.auto') },
      { value: 'gamma', label: t('settings.processing.preprocessing.linearOptions.gamma') },
      { value: 'skip_calib', label: t('settings.processing.preprocessing.linearOptions.skip_calib') },
      { value: 'gamma_skip_calib', label: t('settings.processing.preprocessing.linearOptions.gamma_skip_calib') },
    ],
    [t],
  );

  const tonemapperOptions = useMemo<OptionItem<string>[]>(
    () => [
      { value: 'agx', label: t('settings.processing.preprocessing.tonemapperOptions.agx') },
      { value: 'pbr_neutral', label: t('settings.processing.preprocessing.tonemapperOptions.pbrNeutral') },
      { value: 'basic', label: t('settings.processing.preprocessing.tonemapperOptions.basic') },
    ],
    [t],
  );

  const fontOptions = useMemo<OptionItem<string>[]>(
    () => [
      { value: 'poppins', label: t('settings.general.poppins') },
      { value: 'system', label: t('settings.general.system') },
    ],
    [t],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const updateDpr = () => setDpr(window.devicePixelRatio);

    const mediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mediaQuery.addEventListener('change', updateDpr);

    window.addEventListener('resize', updateDpr);

    return () => {
      mediaQuery.removeEventListener('change', updateDpr);
      window.removeEventListener('resize', updateDpr);
    };
  }, []);

  const customAiTags = Array.from(new Set<string>(appSettings?.customAiTags || []));
  const taggingShortcuts = Array.from(new Set<string>(appSettings?.taggingShortcuts || []));

  useEffect(() => {
    if (appSettings?.aiConnectorAddress !== aiConnectorAddress) {
      setAiConnectorAddress(appSettings?.aiConnectorAddress || '');
    }
    if (appSettings?.aiProvider !== aiProvider) {
      setAiProvider(appSettings?.aiProvider || 'cpu');
    }
    setProcessingSettings((prev) => ({
      editorPreviewResolution: appSettings?.editorPreviewResolution || 1920,
      smallThumbnailResolution: appSettings?.smallThumbnailResolution || 480,
      mediumThumbnailResolution: appSettings?.mediumThumbnailResolution || 1280,
      rawHighlightCompression: appSettings?.rawHighlightCompression ?? 2.5,
      baselineExposure: appSettings?.baselineExposure ?? DEFAULT_BASELINE_EXPOSURE,
      highResZoomMultiplier: appSettings?.highResZoomMultiplier || 1.0,
      useFullDpiRendering: appSettings?.useFullDpiRendering ?? false,
      // Restart-required edits stay local until "Save & Relaunch" persists
      // them. Saving any unrelated setting re-emits appSettings, and syncing
      // from it here would silently revert those pending edits and hide the
      // restart banner — so keep the local values while a restart is pending.
      processingBackend: restartRequired ? prev.processingBackend : appSettings?.processingBackend || 'auto',
      linuxGpuOptimization: restartRequired ? prev.linuxGpuOptimization : (appSettings?.linuxGpuOptimization ?? false),
      useWgpuRenderer: restartRequired
        ? prev.useWgpuRenderer
        : (appSettings?.useWgpuRenderer ?? (osPlatform === 'linux' ? false : true)),
      thumbnailWorkerThreads: restartRequired
        ? prev.thumbnailWorkerThreads
        : (appSettings?.thumbnailWorkerThreads ?? 4),
      imageCacheSize: appSettings?.imageCacheSize ?? 5,
      rawPreprocessingColorNr: appSettings?.rawPreprocessingColorNr ?? 0.5,
      rawPreprocessingSharpening: appSettings?.rawPreprocessingSharpening ?? 0.35,
      applyPreprocessingToNonRaws: appSettings?.applyPreprocessingToNonRaws ?? false,
      useAppleRaw9: appSettings?.useAppleRaw9 ?? false,
    }));
    if (!restartRequired) {
      setRestartRequired(false);
    }
  }, [appSettings, restartRequired, osPlatform]);

  useEffect(() => {
    invoke<string[]>('get_lensfun_makers').then(setLensMakers).catch(console.error);
  }, []);

  const handleProcessingSettingChange = async (key: string, value: any) => {
    setProcessingSettings((prev) => ({ ...prev, [key]: value }));

    if (
      key === 'processingBackend' ||
      key === 'linuxGpuOptimization' ||
      key === 'useWgpuRenderer' ||
      key === 'thumbnailWorkerThreads'
    ) {
      setRestartRequired(true);
    } else {
      await onSettingsChange({ ...appSettings, [key]: value });
      if (
        key === 'rawHighlightCompression' ||
        key === 'rawPreprocessingColorNr' ||
        key === 'rawPreprocessingSharpening' ||
        key === 'applyPreprocessingToNonRaws' ||
        key === 'useAppleRaw9'
      ) {
        await invoke('clear_image_caches');
      }
    }
  };

  const handleSaveAndRelaunch = async () => {
    await onSettingsChange({
      ...appSettings,
      ...processingSettings,
    });
    await relaunch();
  };

  const handleProviderChange = (provider: string) => {
    setAiProvider(provider);
    onSettingsChange({ ...appSettings, aiProvider: provider });
  };

  const handlePreviewModeChange = (mode: 'static' | 'dynamic') => {
    const enableZoomHifi = mode === 'dynamic';
    onSettingsChange({ ...appSettings, enableZoomHifi });
  };

  const handleTempMakerChange = (maker: string) => {
    setTempLensMaker(maker);
    setTempLensModel('');
    setLensModels([]);
    if (maker) {
      invoke('get_lensfun_lenses_for_maker', { maker })
        .then((l: any) => setLensModels(l))
        .catch(console.error);
    }
  };

  const handleAddLens = () => {
    if (tempLensMaker && tempLensModel) {
      const currentLenses: MyLens[] = appSettings?.myLenses || [];
      if (!currentLenses.some((l) => l.maker === tempLensMaker && l.model === tempLensModel)) {
        const newLenses = [...currentLenses, { maker: tempLensMaker, model: tempLensModel }];

        newLenses.sort((a, b) => {
          const makerComp = a.maker.localeCompare(b.maker);
          if (makerComp !== 0) return makerComp;
          return a.model.localeCompare(b.model);
        });

        onSettingsChange({
          ...appSettings,
          myLenses: newLenses,
        });
        setTempLensMaker('');
        setTempLensModel('');
        setLensModels([]);
      }
    }
  };

  const handleRemoveLens = (index: number) => {
    const currentLenses: MyLens[] = appSettings?.myLenses || [];
    const newLenses = [...currentLenses];
    newLenses.splice(index, 1);
    onSettingsChange({ ...appSettings, myLenses: newLenses });
  };

  const effectiveRootPaths = rootPaths?.length > 0 ? rootPaths : appSettings?.rootFolders || [];

  const shortcutTagVariants = {
    visible: { opacity: 1, scale: 1, transition: { type: 'spring' as const, stiffness: 500, damping: 30 } },
    exit: { opacity: 0, scale: 0.8, transition: { duration: 0.15 } },
  };

  const handleTestConnection = async () => {
    const trimmedAddress = aiConnectorAddress.trim();
    if (!trimmedAddress) {
      return;
    }
    setTestStatus({ testing: true, message: t('settings.processing.ai.connector.testing'), success: null });
    try {
      await invoke(Invokes.TestAIConnectorConnection, { address: trimmedAddress });
      setTestStatus({ testing: false, message: t('settings.processing.ai.connector.success'), success: true });
    } catch (err) {
      setTestStatus({ testing: false, message: t('settings.processing.ai.connector.failed'), success: false });
      console.error('AI Connector connection test failed:', err);
    } finally {
      setTimeout(() => setTestStatus({ testing: false, message: '', success: null }), EXECUTE_TIMEOUT);
    }
  };

  const closeConfirmModal = () => {
    setConfirmModalState({ ...confirmModalState, isOpen: false });
  };

  const handleRequestKeybindReset = () => {
    setConfirmModalState({
      title: t('settings.controls.resetDefaultsTitle'),
      message: t('settings.controls.resetDefaultsMessage'),
      confirmText: t('settings.controls.resetDefaults'),
      confirmVariant: 'destructive',
      isOpen: true,
      onConfirm: () => onSettingsChange({ ...appSettings, keybinds: {} }),
    });
  };

  const handleAddShortcut = () => {
    const parsedTags = newShortcut
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 0);

    if (parsedTags.length > 0) {
      const uniqueShortcuts = Array.from(new Set([...taggingShortcuts, ...parsedTags])).sort();
      onSettingsChange({ ...appSettings, taggingShortcuts: uniqueShortcuts });
    }
    setNewShortcut('');
  };

  const handleRemoveShortcut = (shortcutToRemove: string) => {
    const uniqueShortcuts = taggingShortcuts.filter((s) => s !== shortcutToRemove);
    onSettingsChange({ ...appSettings, taggingShortcuts: uniqueShortcuts });
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddShortcut();
    }
  };

  const handleAddAiTag = () => {
    const parsedTags = newAiTag
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 0);

    if (parsedTags.length > 0) {
      const uniqueTags = Array.from(new Set([...customAiTags, ...parsedTags])).sort();
      onSettingsChange({ ...appSettings, customAiTags: uniqueTags });
    }
    setNewAiTag('');
  };

  const handleRemoveAiTag = (tagToRemove: string) => {
    const uniqueTags = customAiTags.filter((t) => t !== tagToRemove);
    onSettingsChange({ ...appSettings, customAiTags: uniqueTags });
  };

  const handleAiTagInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddAiTag();
    }
  };

  const handleKeybindSave = (action: string, combo: string[]) => {
    const newKeybinds = { ...(appSettings?.keybinds || {}), [action]: combo };
    onSettingsChange({ ...appSettings, keybinds: newKeybinds });
  };

  const conflictingKeys = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const userKb = appSettings?.keybinds || {};
    for (const def of KEYBIND_DEFINITIONS) {
      const userCombo = userKb[def.action];
      const effective = userCombo?.length
        ? userCombo
        : userCombo === undefined
          ? getDefaultCombo(def, osPlatform)
          : null;
      if (!effective) continue;
      const key = effective.join('+');
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(def.action);
    }
    const keys = new Set<string>();
    for (const [, actions] of map) {
      if (actions.size > 1) actions.forEach((k) => keys.add(k));
    }
    return keys;
  }, [appSettings?.keybinds, osPlatform]);

  // E10: filter the keybind table by action name or key combo.
  const keybindQuery = keybindSearch.trim().toLowerCase();
  const matchesKeybindQuery = useCallback(
    (def: KeybindDefinition) => {
      if (!keybindQuery) return true;
      const userKb = appSettings?.keybinds || {};
      const userCombo = userKb[def.action];
      const combo = userCombo?.length ? userCombo : getDefaultCombo(def, osPlatform);
      const comboText = (combo || []).map((k: string) => formatKeyCode(k, osPlatform).toLowerCase()).join(' ');
      return (
        t(def.description as any)
          .toLowerCase()
          .includes(keybindQuery) ||
        comboText.includes(keybindQuery) ||
        def.action.toLowerCase().includes(keybindQuery)
      );
    },
    [keybindQuery, appSettings?.keybinds, osPlatform, t],
  );
  const isKeybindSearchActive = keybindQuery.length > 0;

  // 设置域修复（Android）：面板以条件挂载方式打开（isSettingsOpen），
  // 注册退出层让系统返回键/手势直接关闭面板（栈顶优先），关闭即自动注销。
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useEffect(() => {
    const handler = () => onBackRef.current();
    pushExitLayer(handler);
    return () => removeExitLayer(handler);
  }, []);

  return (
    <>
      <ConfirmModal {...confirmModalState} onClose={closeConfirmModal} />
      <LayoutGroup id="settings-panel">
        <div className="flex flex-col h-full w-full text-text-primary">
          <header className="shrink-0 flex flex-wrap items-center justify-between gap-y-4 mb-8 pt-4">
            <div className="flex items-center shrink-0">
              <Button
                className="mr-4 hover:bg-surface text-text-primary rounded-full"
                onClick={onBack}
                size="icon"
                variant="ghost"
                data-tooltip={t('settings.tooltips.goHome')}
              >
                <ArrowLeft />
              </Button>
              <Text variant={TextVariants.display} color={TextColors.accent} className="whitespace-nowrap">
                {t('settings.title')}
              </Text>
            </div>

            <div className="relative flex w-full min-[1200px]:w-112.5 p-2 bg-surface rounded-md">
              {settingCategories.map((category) => (
                <button
                  key={category.id}
                  onClick={() => {
                    setActiveCategory(category.id);
                    // Show the top of the newly selected category instead of
                    // keeping the previous tab's scroll offset.
                    categoryScrollRef.current?.scrollTo({ top: 0 });
                  }}
                  className={clsx(
                    'relative flex-1 min-w-0 flex items-center justify-center gap-2 px-1.5 py-2 min-[1200px]:px-3 text-sm font-medium rounded-md transition-colors cursor-pointer',
                    {
                      'text-text-primary hover:bg-surface': activeCategory !== category.id,
                      'text-button-text': activeCategory === category.id,
                    },
                  )}
                  style={{ WebkitTapHighlightColor: 'transparent' }}
                >
                  {activeCategory === category.id && (
                    <motion.span
                      layoutId="settings-category-switch-bubble"
                      className="absolute inset-0 z-0 bg-accent"
                      style={{ borderRadius: 6 }}
                      transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
                    />
                  )}
                  <span className="relative z-10 flex items-center min-w-0">
                    <category.icon size={16} className="mr-2 shrink-0" />
                    <span className="truncate">{category.label}</span>
                  </span>
                </button>
              ))}
            </div>
          </header>

          <div ref={categoryScrollRef} className="flex-1 overflow-y-auto overflow-x-hidden pr-2 -mr-2 custom-scrollbar">
            <AnimatePresence mode="wait">
              {activeCategory === 'general' && (
                <motion.div
                  key="general"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2 }}
                  className="space-y-10"
                >
                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.general.title')}
                    </Text>
                    <div className="space-y-8">
                      <SettingItem label={t('settings.general.theme')} description={t('settings.general.themeDesc')}>
                        <Dropdown
                          onChange={(value: any) => onSettingsChange({ ...appSettings, theme: value })}
                          options={THEMES.map((theme: ThemeProps) => ({
                            value: theme.id,
                            label: t(theme.name as any),
                          }))}
                          value={appSettings?.theme || DEFAULT_THEME_ID}
                          triggerClassName="bg-bg-primary"
                        />
                      </SettingItem>

                      <SettingItem label={t('settings.language')} description={t('settings.languageDesc')}>
                        <Dropdown
                          onChange={(value: any) => onSettingsChange({ ...appSettings, language: value })}
                          options={[
                            { value: 'en', label: 'English' },
                            { value: 'ca', label: 'Català' },
                            { value: 'de', label: 'Deutsch' },
                            { value: 'es', label: 'Español' },
                            { value: 'fr', label: 'Français' },
                            { value: 'it', label: 'Italiano' },
                            { value: 'nl', label: 'Nederlands' },
                            { value: 'pl', label: 'Polski' },
                            { value: 'pt', label: 'Português' },
                            { value: 'ru', label: 'Русский' },
                            { value: 'ja', label: '日本語' },
                            { value: 'ko', label: '한국어' },
                            { value: 'cs', label: 'Čeština' },
                            { value: 'zh-CN', label: '简体中文' },
                            { value: 'zh-TW', label: '繁體中文' },
                          ]}
                          value={appSettings?.language || i18n.language || 'zh-CN'}
                          triggerClassName="bg-bg-primary"
                        />
                      </SettingItem>

                      <div className="space-y-4">
                        <SettingItem
                          label={t('settings.general.xmpSync')}
                          description={t('settings.general.xmpSyncDesc')}
                        >
                          <Switch
                            checked={appSettings?.enableXmpSync ?? true}
                            id="enable-xmp-sync-toggle"
                            label={t('settings.general.enableXmpSync')}
                            onChange={(checked) => {
                              const newSettings = { ...appSettings, enableXmpSync: checked };
                              if (!checked) {
                                newSettings.createXmpIfMissing = false;
                              }
                              onSettingsChange(newSettings);
                            }}
                          />
                        </SettingItem>

                        <AnimatePresence initial={false}>
                          {(appSettings?.enableXmpSync ?? true) && (
                            <motion.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: 'auto', opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.3, ease: 'easeInOut' }}
                              className="overflow-hidden"
                            >
                              <div className="pl-4 border-l-2 border-border-color ml-1">
                                <SettingItem
                                  label={t('settings.general.createXmp')}
                                  description={t('settings.general.createXmpDesc')}
                                >
                                  <Switch
                                    checked={appSettings?.createXmpIfMissing ?? false}
                                    id="create-xmp-missing-toggle"
                                    label={t('settings.general.createXmpMissing')}
                                    onChange={(checked) =>
                                      onSettingsChange({ ...appSettings, createXmpIfMissing: checked })
                                    }
                                  />
                                </SettingItem>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>

                      {/* 设置域修复（Android）：文件夹计数消费于桌面侧栏文件夹树，
                          Android 图库无侧栏，开关无实效，隐藏。 */}
                      {osPlatform !== 'android' && (
                        <SettingItem
                          label={t('settings.general.folderImageCounts')}
                          description={t('settings.general.folderImageCountsDesc')}
                        >
                          <Switch
                            checked={appSettings?.enableFolderImageCounts ?? false}
                            id="folder-image-counts-toggle"
                            label={t('settings.general.showImageCounts')}
                            onChange={(checked) =>
                              onSettingsChange({ ...appSettings, enableFolderImageCounts: checked })
                            }
                          />
                        </SettingItem>
                      )}

                      <SettingItem
                        label={t('settings.general.neutralGreyCanvas')}
                        description={t('settings.general.neutralGreyCanvasDesc')}
                      >
                        <Switch
                          checked={appSettings?.editorNeutralGreyBg ?? false}
                          id="neutral-grey-bg-toggle"
                          label={t('settings.general.enableNeutralGreyCanvas')}
                          onChange={(checked) => onSettingsChange({ ...appSettings, editorNeutralGreyBg: checked })}
                        />
                      </SettingItem>

                      <SettingItem
                        label={t('settings.general.displayEditIcon')}
                        description={t('settings.general.displayEditIconDesc')}
                      >
                        <Switch
                          checked={appSettings?.displayEditIcon ?? true}
                          id="display-edit-icon-toggle"
                          label={t('settings.general.displayEditIcon')}
                          onChange={(checked) => onSettingsChange({ ...appSettings, displayEditIcon: checked })}
                        />
                      </SettingItem>

                      {/* 设置域修复（Android）：专注模式 / 工具专注模式为桌面编辑器
                          行为（快捷键触发 / 调整面板折叠逻辑），移动壳编辑域不消费，
                          Android 隐藏避免「改了没反应」。 */}
                      {osPlatform !== 'android' && (
                        <>
                          <SettingItem
                            label={t('settings.general.focusMode')}
                            description={t('settings.general.focusModeDesc')}
                          >
                            <Switch
                              checked={appSettings?.enableFocusMode ?? false}
                              id="focus-mode-toggle"
                              label={t('settings.general.enableFocusMode')}
                              onChange={(checked) => onSettingsChange({ ...appSettings, enableFocusMode: checked })}
                            />
                          </SettingItem>

                          <SettingItem
                            label={t('settings.general.toolFocusMode')}
                            description={t('settings.general.toolFocusModeDesc')}
                          >
                            <Switch
                              checked={appSettings?.enableToolFocusMode ?? false}
                              id="tool-focus-mode-toggle"
                              label={t('settings.general.enableToolFocusMode')}
                              onChange={(checked) => onSettingsChange({ ...appSettings, enableToolFocusMode: checked })}
                            />
                          </SettingItem>
                        </>
                      )}

                      <SettingItem label={t('settings.general.font')} description={t('settings.general.fontDesc')}>
                        <Dropdown
                          onChange={(value: any) => onSettingsChange({ ...appSettings, fontFamily: value })}
                          options={fontOptions}
                          value={appSettings?.fontFamily || 'poppins'}
                          triggerClassName="bg-bg-primary"
                        />
                      </SettingItem>

                      {osPlatform === 'linux' && (
                        <SettingItem
                          label={t('settings.general.nativeTitlebar')}
                          description={t('settings.general.nativeTitlebarDesc')}
                        >
                          <Switch
                            checked={appSettings?.decorations ?? false}
                            id="native-titlebar-toggle"
                            label={t('settings.general.enableOsTitlebar')}
                            onChange={(checked) => {
                              onSettingsChange({ ...appSettings, decorations: checked });
                              getCurrentWindow().setDecorations(checked).catch(console.error);
                            }}
                          />
                        </SettingItem>
                      )}
                    </div>
                  </div>

                  {/* 自检修复（Android）：目录监视依赖桌面目录选择器，Android SAF
                      无法选目录（按钮恒无效）；且图库根固定为内部库根，无需监视配置。 */}
                  {osPlatform !== 'android' && (
                    <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                      <WatchedFoldersSettings appSettings={appSettings} onSettingsChange={onSettingsChange} />
                    </div>
                  )}

                  {/* 自检修复（Android）：更新器仅桌面（desktop-cloud 能力限制），
                      UpdaterSettings 在 Android 返回 null，此前只剩一张空标题卡片。 */}
                  {osPlatform !== 'android' && (
                    <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                      <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                        {t('settings.updater.title')}
                      </Text>
                      <div className="space-y-8">
                        <UpdaterSettings appSettings={appSettings} onSettingsChange={onSettingsChange} />
                      </div>
                    </div>
                  )}

                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.processing.ai.title')}
                    </Text>
                    <Text className="mb-4">{t('settings.processing.ai.description')}</Text>

                    <AiProviderSwitch selectedProvider={aiProvider} onProviderChange={handleProviderChange} />

                    <div className="mt-8">
                      <AnimatePresence mode="wait">
                        {aiProvider === 'cpu' && (
                          <motion.div
                            key="cpu"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -10 }}
                            transition={{ duration: 0.2 }}
                          >
                            <Text variant={TextVariants.heading}>{t('settings.processing.ai.cpu.title')}</Text>
                            <Text className="mt-1">{t('settings.processing.ai.cpu.description')}</Text>
                            <Text as="ul" className="mt-3 space-y-1 list-disc list-inside">
                              <li>{t('settings.processing.ai.cpu.feature1')}</li>
                              <li>{t('settings.processing.ai.cpu.feature2')}</li>
                              <li>{t('settings.processing.ai.cpu.feature3')}</li>
                            </Text>
                            {osPlatform !== 'windows' && osPlatform !== 'macos' && (
                              <Text className="mt-3 text-text-secondary">
                                {t('settings.processing.ai.cpu.backendCpuOnly')}
                              </Text>
                            )}
                            {(osPlatform === 'windows' || osPlatform === 'macos') && (
                              <div className="mt-8">
                                <SettingItem
                                  label={t('settings.processing.ai.cpu.gpuAcceleration')}
                                  description={t('settings.processing.ai.cpu.gpuAccelerationDesc')}
                                >
                                  <Switch
                                    checked={appSettings?.aiGpuAcceleration ?? true}
                                    id="ai-gpu-acceleration-toggle"
                                    label={t('settings.processing.ai.cpu.gpuAccelerationLabel')}
                                    onChange={(checked) =>
                                      onSettingsChange({ ...appSettings, aiGpuAcceleration: checked })
                                    }
                                  />
                                </SettingItem>
                              </div>
                            )}
                          </motion.div>
                        )}

                        {aiProvider === 'ai-free' && (
                          <motion.div
                            key="ai-free"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -10 }}
                            transition={{ duration: 0.2 }}
                          >
                            <Text variant={TextVariants.heading}>{t('settings.processing.ai.aiFree.title')}</Text>
                            <Text className="mt-1">{t('settings.processing.ai.aiFree.description')}</Text>
                            <Text as="ul" className="mt-3 space-y-1 list-disc list-inside">
                              <li>{t('settings.processing.ai.aiFree.feature1')}</li>
                              <li>{t('settings.processing.ai.aiFree.feature2')}</li>
                              <li>{t('settings.processing.ai.aiFree.feature3')}</li>
                            </Text>
                          </motion.div>
                        )}

                        {aiProvider === 'ai-connector' && (
                          <motion.div
                            key="ai-connector"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -10 }}
                            transition={{ duration: 0.2 }}
                          >
                            <div className="space-y-8">
                              <div>
                                <Text variant={TextVariants.heading}>
                                  {t('settings.processing.ai.connector.title')}
                                </Text>
                                <Text className="mt-1">{t('settings.processing.ai.connector.description')}</Text>
                                <Text as="ul" className="mt-3 space-y-1 list-disc list-inside">
                                  <li>{t('settings.processing.ai.connector.feature1')}</li>
                                  <li>{t('settings.processing.ai.connector.feature2')}</li>
                                  <li>{t('settings.processing.ai.connector.feature3')}</li>
                                </Text>
                              </div>
                              <SettingItem
                                label={t('settings.processing.ai.connector.address')}
                                description={t('settings.processing.ai.connector.addressDesc')}
                              >
                                <div className="flex items-center gap-2">
                                  <Input
                                    className="grow"
                                    id="ai-connector-address"
                                    onBlur={() =>
                                      onSettingsChange({
                                        ...appSettings,
                                        aiConnectorAddress: aiConnectorAddress.trim(),
                                      })
                                    }
                                    onChange={(e: any) => {
                                      setAiConnectorAddress(e.target.value);
                                      // A stale success/failure from the previous
                                      // address would be misleading while typing.
                                      if (testStatus.message && !testStatus.testing) {
                                        setTestStatus({ testing: false, message: '', success: null });
                                      }
                                    }}
                                    onKeyDown={(e: any) => e.stopPropagation()}
                                    placeholder="127.0.0.1:8188"
                                    type="text"
                                    value={aiConnectorAddress}
                                    bgClassName="bg-bg-primary"
                                  />
                                  <Button
                                    className="w-32"
                                    disabled={testStatus.testing || !aiConnectorAddress}
                                    onClick={handleTestConnection}
                                  >
                                    {testStatus.testing ? (
                                      <>
                                        <Loader2 size={14} className="mr-1 animate-spin" />
                                        {t('settings.processing.ai.connector.testing')}
                                      </>
                                    ) : (
                                      t('settings.processing.ai.connector.test')
                                    )}
                                  </Button>
                                </div>
                                {testStatus.message && (
                                  <Text
                                    color={testStatus.success ? TextColors.success : TextColors.error}
                                    className="mt-2 flex items-center gap-2"
                                  >
                                    {testStatus.success === true && <Wifi size={16} />}
                                    {testStatus.success === false && <WifiOff size={16} />}
                                    {testStatus.message}
                                  </Text>
                                )}
                              </SettingItem>
                            </div>
                          </motion.div>
                        )}

                        {aiProvider === 'cloud' && (
                          <motion.div
                            key="cloud"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -10 }}
                            transition={{ duration: 0.2 }}
                          >
                            <Text variant={TextVariants.heading}>{t('settings.processing.ai.cloud.title')}</Text>
                            <Text className="mt-1">{t('settings.processing.ai.cloud.description')}</Text>
                            <Text as="ul" className="mt-3 space-y-1 list-disc list-inside">
                              <li>{t('settings.processing.ai.cloud.feature1')}</li>
                              <li>{t('settings.processing.ai.cloud.feature2')}</li>
                              <li>{t('settings.processing.ai.cloud.feature3')}</li>
                            </Text>

                            <div className="mt-8">
                              {authStatus === 'ready' && user && (
                                <div className="p-6 bg-bg-primary rounded-xl border border-border-color shadow-inner">
                                  <CloudDashboard />
                                </div>
                              )}

                              {authStatus === 'ready' && !user && clerk && (
                                <div className="w-full max-w-md">
                                  <ClerkProvider
                                    Clerk={clerk}
                                    publishableKey={clerk.publishableKey}
                                    routerPush={() => {}}
                                    routerReplace={() => {}}
                                  >
                                    <SignInWhenReady />
                                  </ClerkProvider>
                                  <div className="mt-6">
                                    <Text variant={TextVariants.small}>
                                      {t('settings.processing.ai.cloud.signedOut.noAccount')}{' '}
                                      <button
                                        onClick={() => open('https://www.getrapidraw.com/cloud')}
                                        className="text-accent hover:underline focus:outline-none cursor-pointer"
                                      >
                                        {t('settings.processing.ai.cloud.signedOut.signup')}
                                      </button>
                                    </Text>
                                  </div>
                                </div>
                              )}

                              {(authStatus === 'idle' || authStatus === 'loading') && (
                                <Text variant={TextVariants.small}>
                                  {t('settings.processing.ai.cloud.statuses.connecting')}
                                </Text>
                              )}

                              {authStatus === 'unsupported' && (
                                <Text variant={TextVariants.small}>
                                  {t('settings.processing.ai.cloud.statuses.unsupported')}
                                </Text>
                              )}

                              {authStatus === 'unavailable' && (
                                <Button onClick={initAuth}>{t('settings.processing.ai.cloud.statuses.retry')}</Button>
                              )}
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>

                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.lenses.title')}
                    </Text>
                    <Text className="mb-6">{t('settings.lenses.description')}</Text>

                    <div className="space-y-8">
                      <div className="bg-bg-primary rounded-lg p-4 border border-border-color">
                        <Text variant={TextVariants.heading} className="mb-3">
                          {t('settings.lenses.addNew')}
                        </Text>
                        <div className="space-y-4">
                          <Dropdown
                            options={lensMakers.map((m) => ({ label: m, value: m }))}
                            value={tempLensMaker}
                            onChange={handleTempMakerChange}
                            placeholder={t('settings.lenses.manufacturerPlaceholder')}
                          />
                          <Dropdown
                            options={lensModels.map((m) => ({ label: m, value: m }))}
                            value={tempLensModel}
                            onChange={setTempLensModel}
                            placeholder={t('settings.lenses.modelPlaceholder')}
                            disabled={!tempLensMaker}
                          />
                          <Button
                            onClick={handleAddLens}
                            disabled={!tempLensMaker || !tempLensModel}
                            className="w-full"
                          >
                            <Plus size={16} className="mr-1" />
                            {t('settings.lenses.addButton')}
                          </Button>
                        </div>
                      </div>

                      <div>
                        <Text variant={TextVariants.heading} className="mb-2">
                          {t('settings.lenses.saved')}
                        </Text>
                        {(!appSettings?.myLenses || appSettings.myLenses.length === 0) && (
                          <Text className="italic">{t('settings.lenses.noLenses')}</Text>
                        )}
                        <div className="divide-y divide-border-color">
                          {(appSettings?.myLenses || []).map((lens: MyLens, index: number) => (
                            <div
                              key={`${lens.maker}-${lens.model}-${index}`}
                              className="flex justify-between items-center py-3 first:pt-0 last:pb-0"
                            >
                              <div className="flex items-center gap-3">
                                <div className="p-2 bg-surface rounded-md text-accent">
                                  <Bookmark size={16} />
                                </div>
                                <div>
                                  <Text color={TextColors.primary} weight={TextWeights.medium}>
                                    {lens.model}
                                  </Text>
                                  <Text variant={TextVariants.small}>{lens.maker}</Text>
                                </div>
                              </div>
                              <button
                                onClick={() => handleRemoveLens(index)}
                                className="p-2 text-text-secondary hover:text-red-400 hover:bg-bg-primary rounded-md transition-colors cursor-pointer"
                                data-tooltip={t('settings.lenses.removeTooltip')}
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <ImmichSettings />

                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.tagging.title')}
                    </Text>
                    <div className="space-y-8">
                      <div className="space-y-4">
                        <SettingItem
                          description={t('settings.tagging.aiTaggingDesc')}
                          label={t('settings.tagging.aiTagging')}
                        >
                          <Switch
                            checked={appSettings?.enableAiTagging ?? false}
                            id="ai-tagging-toggle"
                            label={t('settings.tagging.automaticAiTagging')}
                            onChange={(checked) => onSettingsChange({ ...appSettings, enableAiTagging: checked })}
                          />
                        </SettingItem>

                        <AnimatePresence>
                          {(appSettings?.enableAiTagging ?? false) && (
                            <motion.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: 'auto', opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.3, ease: 'easeInOut' }}
                              className="overflow-hidden"
                            >
                              <div className="pl-4 border-l-2 border-border-color ml-1 space-y-8">
                                <SettingItem
                                  label={t('settings.tagging.maxAiTags')}
                                  description={t('settings.tagging.maxAiTagsDesc')}
                                >
                                  <Slider
                                    label={t('settings.tagging.amount')}
                                    min={1}
                                    max={20}
                                    step={1}
                                    value={appSettings?.aiTagCount ?? 10}
                                    defaultValue={10}
                                    onChange={(e: any) =>
                                      onSettingsChange({ ...appSettings, aiTagCount: parseInt(e.target.value) })
                                    }
                                  />
                                </SettingItem>

                                <SettingItem
                                  label={t('settings.tagging.concurrentTasks')}
                                  description={t('settings.tagging.concurrentTasksDesc')}
                                >
                                  <Slider
                                    label={t('settings.processing.threads')}
                                    min={1}
                                    max={8}
                                    step={1}
                                    value={appSettings?.taggingThreadCount ?? 3}
                                    defaultValue={3}
                                    onChange={(e: any) =>
                                      onSettingsChange({
                                        ...appSettings,
                                        taggingThreadCount: parseInt(e.target.value),
                                      })
                                    }
                                    fillOrigin="min"
                                  />
                                </SettingItem>

                                <SettingItem
                                  label={t('settings.tagging.customList')}
                                  description={t('settings.tagging.customListDesc')}
                                >
                                  <div>
                                    <div className="flex flex-wrap gap-2 p-2 bg-bg-primary rounded-md min-h-10 border border-border-color mb-2 items-center">
                                      <AnimatePresence>
                                        {customAiTags.length > 0 ? (
                                          customAiTags.map((tag: string) => (
                                            <motion.div
                                              key={tag}
                                              layout
                                              variants={shortcutTagVariants}
                                              initial={false}
                                              animate="visible"
                                              exit="exit"
                                              onClick={() => handleRemoveAiTag(tag)}
                                              onKeyDown={(e: any) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                  e.preventDefault();
                                                  handleRemoveAiTag(tag);
                                                }
                                              }}
                                              role="button"
                                              tabIndex={0}
                                              data-tooltip={t('settings.tagging.removeCustomTooltip', { tag })}
                                              className="flex items-center gap-1 bg-surface px-2 py-1 rounded-sm group cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                                            >
                                              <Text variant={TextVariants.label} color={TextColors.primary}>
                                                {tag}
                                              </Text>
                                              <span className="rounded-full group-hover:bg-text-secondary/20 p-0.5 transition-colors">
                                                <X size={14} />
                                              </span>
                                            </motion.div>
                                          ))
                                        ) : (
                                          <motion.span
                                            key="no-ai-tags-placeholder"
                                            initial={{ opacity: 0 }}
                                            animate={{ opacity: 1 }}
                                            exit={{ opacity: 0 }}
                                            transition={{ duration: 0.2 }}
                                          >
                                            <Text className="px-1 select-none italic">
                                              {t('settings.tagging.noCustomTags')}
                                            </Text>
                                          </motion.span>
                                        )}
                                      </AnimatePresence>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <div className="relative flex-1">
                                        <Input
                                          type="text"
                                          value={newAiTag}
                                          onChange={(e) => setNewAiTag(e.target.value)}
                                          onKeyDown={handleAiTagInputKeyDown}
                                          placeholder={t('settings.tagging.addCustomPlaceholder')}
                                          className="pr-10"
                                          bgClassName="bg-bg-primary"
                                        />
                                        <button
                                          onClick={handleAddAiTag}
                                          disabled={!newAiTag.trim()}
                                          className="absolute right-1 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-surface disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:text-text-secondary disabled:hover:bg-transparent cursor-pointer"
                                          data-tooltip={t('settings.tagging.addCustomTooltip')}
                                        >
                                          <Plus size={18} />
                                        </button>
                                      </div>
                                      <button
                                        onClick={() => onSettingsChange({ ...appSettings, customAiTags: [] })}
                                        disabled={customAiTags.length === 0}
                                        className="p-2 text-text-secondary hover:text-red-400 hover:bg-surface rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:text-text-secondary disabled:hover:bg-transparent"
                                        data-tooltip={t('settings.tagging.clearCustomTooltip')}
                                      >
                                        <Trash2 size={18} />
                                      </button>
                                    </div>
                                  </div>
                                </SettingItem>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>

                      <SettingItem
                        label={t('settings.tagging.shortcuts')}
                        description={t('settings.tagging.shortcutsDesc')}
                      >
                        <div>
                          <div className="flex flex-wrap gap-2 p-2 bg-bg-primary rounded-md min-h-10 border border-border-color mb-2 items-center">
                            <AnimatePresence>
                              {taggingShortcuts.length > 0 ? (
                                taggingShortcuts.map((shortcut: string) => (
                                  <motion.div
                                    key={shortcut}
                                    layout
                                    variants={shortcutTagVariants}
                                    initial={false}
                                    animate="visible"
                                    exit="exit"
                                    onClick={() => handleRemoveShortcut(shortcut)}
                                    onKeyDown={(e: any) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        handleRemoveShortcut(shortcut);
                                      }
                                    }}
                                    role="button"
                                    tabIndex={0}
                                    data-tooltip={t('settings.tagging.removeShortcutTooltip', { shortcut })}
                                    className="flex items-center gap-1 bg-surface px-2 py-1 rounded-sm group cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                                  >
                                    <Text variant={TextVariants.label} color={TextColors.primary}>
                                      {shortcut}
                                    </Text>
                                    <span className="rounded-full group-hover:bg-text-secondary/20 p-0.5 transition-colors">
                                      <X size={14} />
                                    </span>
                                  </motion.div>
                                ))
                              ) : (
                                <motion.span
                                  key="no-shortcuts-placeholder"
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0 }}
                                  transition={{ duration: 0.2 }}
                                  className="text-sm text-text-secondary italic px-1 select-none"
                                >
                                  {t('settings.tagging.noShortcuts')}
                                </motion.span>
                              )}
                            </AnimatePresence>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="relative flex-1">
                              <Input
                                type="text"
                                value={newShortcut}
                                onChange={(e) => setNewShortcut(e.target.value)}
                                onKeyDown={handleInputKeyDown}
                                placeholder={t('settings.tagging.addShortcutsPlaceholder')}
                                className="pr-10"
                                bgClassName="bg-bg-primary"
                              />
                              <button
                                onClick={handleAddShortcut}
                                disabled={!newShortcut.trim()}
                                className="absolute right-1 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-surface disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:text-text-secondary disabled:hover:bg-transparent cursor-pointer"
                                data-tooltip={t('settings.tagging.addShortcutTooltip')}
                              >
                                <Plus size={18} />
                              </button>
                            </div>
                            <button
                              onClick={() => onSettingsChange({ ...appSettings, taggingShortcuts: [] })}
                              disabled={taggingShortcuts.length === 0}
                              className="p-2 text-text-secondary hover:text-red-400 hover:bg-surface rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:text-text-secondary disabled:hover:bg-transparent"
                              data-tooltip={t('settings.tagging.clearShortcutsTooltip')}
                            >
                              <Trash2 size={18} />
                            </button>
                          </div>
                        </div>
                      </SettingItem>
                    </div>
                  </div>

                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-4">
                      {t('settings.thanks.title')}
                    </Text>
                    <Text className="mb-4">{t('settings.thanks.description')}</Text>
                  </div>
                </motion.div>
              )}
              {activeCategory === 'processing' && (
                <motion.div
                  key="processing"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2 }}
                  className="space-y-10"
                >
                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.processing.title')}
                    </Text>
                    <div className="space-y-8">
                      <div>
                        <Text variant={TextVariants.heading} className="mb-2">
                          {t('settings.processing.previewStrategy')}
                        </Text>
                        <PreviewModeSwitch
                          mode={appSettings?.enableZoomHifi ? 'dynamic' : 'static'}
                          onModeChange={handlePreviewModeChange}
                        />

                        <div className="mt-3">
                          <AnimatePresence mode="wait">
                            {!(appSettings?.enableZoomHifi ?? true) ? (
                              <motion.div
                                key="static-preview"
                                initial={{ opacity: 0, x: 10 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -10 }}
                                transition={{ duration: 0.2 }}
                              >
                                <Text variant={TextVariants.small} className="mb-4 leading-relaxed">
                                  {t('settings.processing.staticDesc')}
                                </Text>
                                <div className="pl-4 border-l-2 border-border-color ml-1">
                                  <SettingItem
                                    description={t('settings.processing.previewResDesc')}
                                    label={t('settings.processing.previewRes')}
                                  >
                                    <Dropdown
                                      onChange={(value: any) =>
                                        handleProcessingSettingChange('editorPreviewResolution', value)
                                      }
                                      options={resolutions}
                                      value={processingSettings.editorPreviewResolution}
                                      triggerClassName="bg-bg-primary"
                                    />
                                  </SettingItem>
                                </div>
                              </motion.div>
                            ) : (
                              <motion.div
                                key="dynamic-preview"
                                initial={{ opacity: 0, x: 10 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -10 }}
                                transition={{ duration: 0.2 }}
                              >
                                <Text variant={TextVariants.small} className="mb-4 leading-relaxed">
                                  {t('settings.processing.dynamicDesc')}
                                </Text>
                                <div className="pl-4 border-l-2 border-border-color ml-1 space-y-3">
                                  <SettingItem
                                    description={t('settings.processing.staticPreviewResDesc')}
                                    label={t('settings.processing.staticPreviewRes')}
                                  >
                                    <Dropdown
                                      onChange={(value: any) =>
                                        handleProcessingSettingChange('editorPreviewResolution', value)
                                      }
                                      options={resolutions}
                                      value={processingSettings.editorPreviewResolution}
                                      triggerClassName="bg-bg-primary"
                                    />
                                  </SettingItem>

                                  <SettingItem
                                    label={t('settings.processing.renderScale')}
                                    description={t('settings.processing.renderScaleDesc')}
                                  >
                                    <Dropdown
                                      onChange={(value: any) =>
                                        handleProcessingSettingChange('highResZoomMultiplier', value)
                                      }
                                      options={zoomMultiplierOptions}
                                      value={processingSettings.highResZoomMultiplier}
                                      triggerClassName="bg-bg-primary"
                                    />
                                  </SettingItem>

                                  <SettingItem
                                    label={t('settings.processing.highDpi')}
                                    description={
                                      dpr > 1
                                        ? t('settings.processing.highDpiDesc', { dpr })
                                        : t('settings.processing.highDpiDescStandard')
                                    }
                                  >
                                    <Switch
                                      checked={processingSettings.useFullDpiRendering}
                                      disabled={dpr <= 1}
                                      id="full-dpi-rendering-toggle"
                                      label={t('settings.processing.nativeDpi')}
                                      onChange={(checked) =>
                                        handleProcessingSettingChange('useFullDpiRendering', checked)
                                      }
                                    />
                                  </SettingItem>
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </div>

                      <div className="space-y-4">
                        <SettingItem
                          label={t('settings.processing.livePreviews')}
                          description={t('settings.processing.livePreviewsDesc')}
                        >
                          <Switch
                            checked={appSettings?.enableLivePreviews ?? true}
                            id="live-previews-toggle"
                            label={t('settings.processing.enableLivePreviews')}
                            onChange={(checked) => {
                              setHasInteractedWithLivePreview(true);
                              onSettingsChange({ ...appSettings, enableLivePreviews: checked });
                            }}
                          />
                        </SettingItem>

                        <AnimatePresence>
                          {(appSettings?.enableLivePreviews ?? true) && (
                            <motion.div
                              initial={hasInteractedWithLivePreview ? { height: 0, opacity: 0 } : false}
                              animate={{ height: 'auto', opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.3, ease: 'easeInOut' }}
                            >
                              <div className="pl-4 border-l-2 border-border-color ml-1">
                                <SettingItem
                                  label={t('settings.processing.livePreviewQuality')}
                                  description={t('settings.processing.livePreviewQualityDesc')}
                                >
                                  <Dropdown
                                    onChange={(value: any) =>
                                      onSettingsChange({ ...appSettings, livePreviewQuality: value })
                                    }
                                    options={livePreviewQualityOptions}
                                    value={appSettings?.livePreviewQuality === 'performance' ? 'performance' : 'high'}
                                    triggerClassName="bg-bg-primary"
                                  />
                                </SettingItem>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>

                      <SettingItem
                        description={t('settings.processing.smallThumbnailResDesc')}
                        label={t('settings.processing.smallThumbnailRes')}
                      >
                        <Dropdown
                          onChange={(value: any) => handleProcessingSettingChange('smallThumbnailResolution', value)}
                          options={smallThumbnailResolutions}
                          value={processingSettings.smallThumbnailResolution}
                          triggerClassName="bg-bg-primary"
                        />
                      </SettingItem>

                      <SettingItem
                        description={t('settings.processing.mediumThumbnailResDesc')}
                        label={t('settings.processing.mediumThumbnailRes')}
                      >
                        <Dropdown
                          onChange={(value: any) => handleProcessingSettingChange('mediumThumbnailResolution', value)}
                          options={mediumThumbnailResolutions}
                          value={processingSettings.mediumThumbnailResolution}
                          triggerClassName="bg-bg-primary"
                        />
                      </SettingItem>

                      <SettingItem
                        label={t('settings.processing.alwaysDecodeRaw')}
                        description={t('settings.processing.alwaysDecodeRawDesc')}
                      >
                        <Switch
                          checked={appSettings?.alwaysDecodeRawThumbnails ?? false}
                          id="always-decode-raw-thumbnails-toggle"
                          label={t('settings.processing.alwaysDecodeRawLabel')}
                          onChange={(checked) => {
                            onSettingsChange({ ...appSettings, alwaysDecodeRawThumbnails: checked });
                          }}
                        />
                      </SettingItem>

                      <SettingItem
                        label={t('settings.processing.wgpu')}
                        description={
                          osPlatform === 'linux'
                            ? t('settings.processing.wgpuDescLinux')
                            : osPlatform === 'android'
                              ? t('settings.processing.wgpuDescAndroid')
                              : t('settings.processing.wgpuDescRecommended')
                        }
                      >
                        <Switch
                          checked={processingSettings.useWgpuRenderer}
                          disabled={osPlatform === 'linux' || osPlatform === 'android'}
                          id="wgpu-renderer-toggle"
                          label={t('settings.processing.wgpuLabel')}
                          onChange={(checked) => handleProcessingSettingChange('useWgpuRenderer', checked)}
                        />
                      </SettingItem>

                      <SettingItem
                        label={t('settings.processing.gpuAdapter')}
                        description={t('settings.processing.gpuAdapterDesc')}
                      >
                        <div className="flex flex-col items-end gap-1 text-right max-w-64">
                          {gpuReport?.probed ? (
                            <>
                              <Text
                                variant={TextVariants.small}
                                color={TextColors.primary}
                                className="font-medium leading-relaxed"
                              >
                                {t('settings.processing.gpuAdapterStatus', {
                                  name: gpuReport.name || '—',
                                  backend: gpuReport.backend || '—',
                                  status: gpuReport.wgpuRenderingActive
                                    ? t('settings.processing.gpuAdapterActive')
                                    : t('settings.processing.gpuAdapterFallback'),
                                })}
                              </Text>
                              <Text
                                variant={TextVariants.small}
                                color={TextColors.secondary}
                                className="leading-relaxed"
                              >
                                {localizeGpuReason(gpuReport.reason, t)}
                              </Text>
                            </>
                          ) : (
                            <Text variant={TextVariants.small} color={TextColors.secondary}>
                              {t('settings.processing.gpuAdapterUnknown')}
                            </Text>
                          )}
                        </div>
                      </SettingItem>

                      <SettingItem
                        label={t('settings.processing.backend')}
                        description={t('settings.processing.backendDesc')}
                      >
                        <Dropdown
                          onChange={(value: any) => handleProcessingSettingChange('processingBackend', value)}
                          options={filteredBackendOptions}
                          value={
                            filteredBackendOptions.some(
                              (option) => option.value === processingSettings.processingBackend,
                            )
                              ? processingSettings.processingBackend
                              : 'auto'
                          }
                          triggerClassName="bg-bg-primary"
                        />
                      </SettingItem>

                      {osPlatform !== 'macos' && osPlatform !== 'windows' && (
                        <SettingItem
                          label={t('settings.processing.linuxCompat')}
                          description={t('settings.processing.linuxCompatDesc')}
                        >
                          <Switch
                            checked={processingSettings.linuxGpuOptimization}
                            id="gpu-compat-toggle"
                            label={t('settings.processing.linuxCompatLabel')}
                            onChange={(checked) => handleProcessingSettingChange('linuxGpuOptimization', checked)}
                          />
                        </SettingItem>
                      )}

                      <SettingItem
                        label={t('settings.processing.advanced.heading')}
                        description={t('settings.processing.advanced.headingDesc')}
                      >
                        <div className="bg-bg-primary rounded-xl overflow-hidden">
                          <button
                            onClick={() => setIsAdvancedProcessingExpanded((expanded) => !expanded)}
                            aria-expanded={isAdvancedProcessingExpanded}
                            className="w-full flex items-center justify-between p-3.5 hover:bg-card-active transition-colors cursor-pointer"
                          >
                            <Text
                              as="span"
                              variant={TextVariants.label}
                              color={TextColors.primary}
                              className="flex items-center gap-2"
                            >
                              <SettingsIcon size={16} /> {t('settings.processing.advanced.title')}
                            </Text>
                            <Text color={TextColors.secondary}>
                              {isAdvancedProcessingExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                            </Text>
                          </button>
                          <AnimatePresence initial={false}>
                            {isAdvancedProcessingExpanded && (
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
                                className="overflow-hidden"
                              >
                                <div className="px-4 pb-4 pt-4 border-t border-surface/50 space-y-8">
                                  <SettingItem
                                    label={t('settings.processing.workerThreads')}
                                    description={t('settings.processing.workerThreadsDesc')}
                                  >
                                    <Slider
                                      label={t('settings.processing.threads')}
                                      min={2}
                                      max={10}
                                      step={1}
                                      value={processingSettings.thumbnailWorkerThreads}
                                      defaultValue={4}
                                      onChange={(e: any) =>
                                        handleProcessingSettingChange(
                                          'thumbnailWorkerThreads',
                                          parseInt(e.target.value),
                                        )
                                      }
                                      fillOrigin="min"
                                    />
                                  </SettingItem>

                                  <SettingItem
                                    label={t('settings.processing.imageCache')}
                                    description={t('settings.processing.imageCacheDesc')}
                                  >
                                    <Slider
                                      label={t('settings.processing.images')}
                                      min={2}
                                      max={10}
                                      step={1}
                                      value={processingSettings.imageCacheSize}
                                      defaultValue={5}
                                      onChange={(e: any) =>
                                        handleProcessingSettingChange('imageCacheSize', parseInt(e.target.value))
                                      }
                                      fillOrigin="min"
                                    />
                                  </SettingItem>

                                  <SettingItem
                                    label={t('settings.processing.advanced.exportThreads')}
                                    description={t('settings.processing.advanced.exportThreadsDesc')}
                                  >
                                    <Dropdown
                                      onChange={(value: any) =>
                                        onSettingsChange({ ...appSettings, exportWorkerThreads: value })
                                      }
                                      options={exportWorkerThreadOptions}
                                      value={appSettings?.exportWorkerThreads ?? 0}
                                      triggerClassName="bg-surface"
                                    />
                                  </SettingItem>

                                  <SettingItem
                                    label={t('settings.processing.advanced.exportMemoryLimit')}
                                    description={t('settings.processing.advanced.exportMemoryLimitDesc')}
                                  >
                                    <Dropdown
                                      onChange={(value: any) =>
                                        onSettingsChange({ ...appSettings, exportMemoryLimit: value })
                                      }
                                      options={exportMemoryLimits}
                                      value={appSettings?.exportMemoryLimit ?? 80}
                                      triggerClassName="bg-surface"
                                    />
                                  </SettingItem>

                                  <SettingItem
                                    label={t('settings.processing.advanced.previewDemosaicQuality')}
                                    description={t('settings.processing.advanced.previewDemosaicQualityDesc')}
                                  >
                                    <Dropdown
                                      onChange={(value: any) =>
                                        onSettingsChange({ ...appSettings, previewDemosaicQuality: value })
                                      }
                                      options={[
                                        {
                                          value: 'speed',
                                          label: t('settings.processing.advanced.previewDemosaicSpeed'),
                                        },
                                        {
                                          value: 'quality',
                                          label: t('settings.processing.advanced.previewDemosaicHigh'),
                                        },
                                      ]}
                                      value={appSettings?.previewDemosaicQuality === 'quality' ? 'quality' : 'speed'}
                                      triggerClassName="bg-surface"
                                    />
                                  </SettingItem>
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      </SettingItem>

                      {restartRequired && (
                        <>
                          <Text
                            as="div"
                            color={TextColors.info}
                            className="p-3 bg-blue-900/10 border border-blue-500/50 rounded-lg flex items-center gap-3"
                          >
                            <Info size={18} />
                            <p>{t('settings.processing.restartRequired')}</p>
                          </Text>
                          <div className="flex justify-end">
                            <Button onClick={handleSaveAndRelaunch}>{t('settings.processing.saveRelaunch')}</Button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.processing.preprocessing.title')}
                    </Text>
                    <div className="space-y-8">
                      {/* turn off highlights clipping setting for now - needs clean cleanup across other files.
                      <SettingItem
                        label={t('settings.processing.preprocessing.highlightRecovery')}
                        description={t('settings.processing.preprocessing.highlightRecoveryDesc')}
                      >
                        <Slider
                          label={t('settings.tagging.amount')}
                          min={1}
                          max={10}
                          step={0.1}
                          value={processingSettings.rawHighlightCompression}
                          defaultValue={2.5}
                          onChange={(e: any) =>
                            handleProcessingSettingChange('rawHighlightCompression', parseFloat(e.target.value))
                          }
                          fillOrigin="min"
                        />
                      </SettingItem>
                      */}

                      <SettingItem
                        label={t('settings.processing.preprocessing.colorNr')}
                        description={t('settings.processing.preprocessing.colorNrDesc')}
                      >
                        <Slider
                          label={t('settings.processing.preprocessing.amount')}
                          min={0}
                          max={1.0}
                          step={0.05}
                          value={processingSettings.rawPreprocessingColorNr}
                          defaultValue={0.5}
                          onChange={(e: any) =>
                            handleProcessingSettingChange('rawPreprocessingColorNr', parseFloat(e.target.value))
                          }
                          fillOrigin="min"
                        />
                      </SettingItem>

                      <SettingItem
                        label={t('settings.processing.preprocessing.sharpening')}
                        description={t('settings.processing.preprocessing.sharpeningDesc')}
                      >
                        <Slider
                          label={t('settings.processing.preprocessing.amount')}
                          min={0}
                          max={1.0}
                          step={0.05}
                          value={processingSettings.rawPreprocessingSharpening}
                          defaultValue={0.35}
                          onChange={(e: any) =>
                            handleProcessingSettingChange('rawPreprocessingSharpening', parseFloat(e.target.value))
                          }
                          fillOrigin="min"
                        />
                      </SettingItem>

                      <SettingItem
                        label={t('settings.processing.preprocessing.applyPreprocessing')}
                        description={t('settings.processing.preprocessing.applyPreprocessingDesc')}
                      >
                        <Switch
                          checked={processingSettings.applyPreprocessingToNonRaws}
                          id="preprocessing-non-raws-toggle"
                          label={t('settings.processing.preprocessing.enablePreprocessingNonRaws')}
                          onChange={(checked) => handleProcessingSettingChange('applyPreprocessingToNonRaws', checked)}
                        />
                      </SettingItem>

                      {osPlatform === 'macos' && (
                        <SettingItem
                          label={t('settings.processing.preprocessing.appleRaw9')}
                          description={t('settings.processing.preprocessing.appleRaw9Desc')}
                        >
                          <Switch
                            checked={processingSettings.useAppleRaw9}
                            id="apple-raw9-toggle"
                            label={t('settings.processing.preprocessing.enableAppleRaw9')}
                            onChange={(checked) => handleProcessingSettingChange('useAppleRaw9', checked)}
                          />
                        </SettingItem>
                      )}

                      <SettingItem
                        label={t('settings.processing.preprocessing.linearRaw')}
                        description={t('settings.processing.preprocessing.linearRawDesc')}
                      >
                        <Dropdown
                          onChange={(value: any) => onSettingsChange({ ...appSettings, linearRawMode: value })}
                          options={linearRawOptions}
                          value={appSettings?.linearRawMode || 'auto'}
                          triggerClassName="bg-bg-primary"
                        />
                      </SettingItem>

                      <div className="space-y-4">
                        <SettingItem
                          label={t('settings.processing.preprocessing.baselineExposure')}
                          description={t('settings.processing.preprocessing.baselineExposureDesc')}
                        >
                          <Switch
                            checked={appSettings?.enableBaselineExposure ?? false}
                            id="baseline-exposure-toggle"
                            label={t('settings.processing.preprocessing.enableBaselineExposure')}
                            onChange={(checked) =>
                              onSettingsChange({ ...appSettings, enableBaselineExposure: checked })
                            }
                          />
                        </SettingItem>

                        <AnimatePresence>
                          {(appSettings?.enableBaselineExposure ?? false) && (
                            <motion.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: 'auto', opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.3, ease: 'easeInOut' }}
                            >
                              <div className="pl-4 border-l-2 border-border-color ml-1 space-y-3">
                                <SettingItem
                                  label={t('settings.processing.preprocessing.baselineExposureAmount')}
                                  description={t('settings.processing.preprocessing.baselineExposureAmountDesc')}
                                >
                                  <Slider
                                    label={t('settings.processing.preprocessing.amount')}
                                    min={0}
                                    max={2}
                                    step={0.05}
                                    value={processingSettings.baselineExposure}
                                    defaultValue={DEFAULT_BASELINE_EXPOSURE}
                                    onChange={(e) =>
                                      handleProcessingSettingChange('baselineExposure', Number(e.target.value))
                                    }
                                    fillOrigin="min"
                                    suffix=" EV"
                                  />
                                </SettingItem>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>

                      <SettingItem
                        label={t('settings.processing.preprocessing.highlightPreservation')}
                        description={t('settings.processing.preprocessing.highlightPreservationDesc')}
                      >
                        <Switch
                          checked={appSettings?.compensateHighlightPreservation ?? true}
                          id="highlight-preservation-toggle"
                          label={t('settings.processing.preprocessing.enableHighlightPreservation')}
                          onChange={(checked) =>
                            onSettingsChange({ ...appSettings, compensateHighlightPreservation: checked })
                          }
                        />
                      </SettingItem>

                      <div className="space-y-4">
                        <SettingItem
                          label={t('settings.processing.preprocessing.tonemapperOverride')}
                          description={t('settings.processing.preprocessing.tonemapperOverrideDesc')}
                        >
                          <Switch
                            checked={appSettings?.tonemapperOverrideEnabled ?? false}
                            id="tonemapper-override-toggle"
                            label={t('settings.processing.preprocessing.enableTonemapperOverride')}
                            onChange={(checked) =>
                              onSettingsChange({ ...appSettings, tonemapperOverrideEnabled: checked })
                            }
                          />
                        </SettingItem>

                        <AnimatePresence>
                          {(appSettings?.tonemapperOverrideEnabled ?? false) && (
                            <motion.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: 'auto', opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.3, ease: 'easeInOut' }}
                            >
                              <div className="pl-4 border-l-2 border-border-color ml-1 space-y-3">
                                <SettingItem
                                  label={t('settings.processing.preprocessing.defaultRawTonemapper')}
                                  description={t('settings.processing.preprocessing.defaultRawTonemapperDesc')}
                                >
                                  <Dropdown
                                    onChange={(value: any) =>
                                      onSettingsChange({ ...appSettings, defaultRawTonemapper: value })
                                    }
                                    options={tonemapperOptions}
                                    value={appSettings?.defaultRawTonemapper || 'agx'}
                                    triggerClassName="bg-bg-primary"
                                  />
                                </SettingItem>

                                <SettingItem
                                  label={t('settings.processing.preprocessing.defaultNonRawTonemapper')}
                                  description={t('settings.processing.preprocessing.defaultNonRawTonemapperDesc')}
                                >
                                  <Dropdown
                                    onChange={(value: any) =>
                                      onSettingsChange({ ...appSettings, defaultNonRawTonemapper: value })
                                    }
                                    options={tonemapperOptions}
                                    value={appSettings?.defaultNonRawTonemapper || 'basic'}
                                    triggerClassName="bg-bg-primary"
                                  />
                                </SettingItem>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    </div>
                  </div>

                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.data.title')}
                    </Text>
                    <DataManagementSettings
                      appSettings={appSettings}
                      onLibraryRefresh={onLibraryRefresh}
                      onRequestConfirm={(request) =>
                        setConfirmModalState({ ...request, confirmVariant: 'destructive', isOpen: true })
                      }
                      onSettingsChange={onSettingsChange}
                      rootPaths={effectiveRootPaths}
                    />
                  </div>
                </motion.div>
              )}

              {activeCategory === 'shortcuts' && osPlatform !== 'android' && (
                <motion.div
                  key="shortcuts"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2 }}
                  className="space-y-10"
                >
                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.controls.title')}
                    </Text>
                    <div className="space-y-8">
                      <div>
                        <Text variant={TextVariants.heading} className="mb-2">
                          {t('settings.controls.optimization')}
                        </Text>
                        <Text variant={TextVariants.small} className="mb-4">
                          {t('settings.controls.optimizationDesc')}
                        </Text>
                        <CanvasInputModeSwitch
                          mode={(appSettings?.canvasInputMode as 'mouse' | 'trackpad') || 'mouse'}
                          onModeChange={(value) => onSettingsChange({ ...appSettings, canvasInputMode: value })}
                        />
                      </div>

                      <SettingItem label={t('settings.controls.zoom')} description={t('settings.controls.zoomDesc')}>
                        <Slider
                          label={t('settings.controls.speed')}
                          min={0.1}
                          max={3.0}
                          step={0.1}
                          value={appSettings?.zoomSpeedMultiplier ?? 1.0}
                          defaultValue={1.0}
                          onChange={(e: any) =>
                            onSettingsChange({ ...appSettings, zoomSpeedMultiplier: parseFloat(e.target.value) })
                          }
                          fillOrigin="min"
                        />
                      </SettingItem>
                      <SettingItem
                        label={t('settings.controls.zoomClick')}
                        description={t('settings.controls.zoomClickInfo')}
                      >
                        <Switch
                          checked={appSettings?.zoomPhotoToPixelClick ?? false}
                          id="zoom-photo-to-pixel-click"
                          label={t('settings.controls.zoomClickDesc')}
                          onChange={(checked) => {
                            onSettingsChange({ ...appSettings, zoomPhotoToPixelClick: checked });
                          }}
                        />
                      </SettingItem>
                    </div>
                  </div>

                  <div className="p-4 sm:p-6 bg-surface rounded-xl shadow-md">
                    <Text variant={TextVariants.title} color={TextColors.accent} className="mb-5">
                      {t('settings.controls.keyboardTitle')}
                    </Text>
                    <div className="space-y-8">
                      <div className="relative">
                        <Search
                          size={16}
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary pointer-events-none"
                        />
                        <input
                          type="text"
                          value={keybindSearch}
                          onChange={(e) => setKeybindSearch(e.target.value)}
                          placeholder={t('settings.controls.searchShortcuts')}
                          className="w-full bg-bg-primary text-text-primary border border-border-color rounded-md pl-9 pr-8 py-2 text-sm focus:outline-hidden focus:ring-2 focus:ring-accent"
                        />
                        {isKeybindSearchActive && (
                          <button
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-text-secondary hover:text-text-primary transition-colors cursor-pointer"
                            data-tooltip={t('settings.data.clear')}
                            onClick={() => setKeybindSearch('')}
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                      {KEYBIND_SECTIONS.map((section) => {
                        const sectionDefs = KEYBIND_DEFINITIONS.filter(
                          (d) => d.section === section.id && matchesKeybindQuery(d),
                        );
                        if (sectionDefs.length === 0) return null;
                        const userKb = appSettings?.keybinds || {};
                        return (
                          <div key={section.id}>
                            <Text variant={TextVariants.heading}>{t(section.label as any)}</Text>
                            <div className="divide-y divide-border-color">
                              {sectionDefs.map((def) => (
                                <KeybindRow
                                  key={def.action}
                                  def={def}
                                  currentCombo={userKb[def.action]}
                                  osPlatform={osPlatform}
                                  onSave={handleKeybindSave}
                                  recordingAction={recordingAction}
                                  onStartRecording={setRecordingAction}
                                  isConflicting={conflictingKeys.has(def.action)}
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })}
                      {isKeybindSearchActive && KEYBIND_DEFINITIONS.every((def) => !matchesKeybindQuery(def)) && (
                        <Text variant={TextVariants.small} color={TextColors.secondary} className="text-center py-4">
                          {t('settings.controls.noMatchingShortcuts')}
                        </Text>
                      )}
                      <div className="flex justify-end mt-6">
                        <Button variant="ghost" onClick={handleRequestKeybindReset}>
                          {t('settings.controls.resetDefaults')}
                        </Button>
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </LayoutGroup>
    </>
  );
}
