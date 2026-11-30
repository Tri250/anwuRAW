import React, { useState, useEffect, useMemo, useRef } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { open } from '@tauri-apps/plugin-shell';
import {
  Camera,
  CheckCheck,
  Expand,
  Folder,
  FolderInput,
  Home,
  Loader2,
  RefreshCw,
  Settings,
  Search,
  Sparkles,
  Users,
  LayoutGrid,
  Columns,
  Columns2,
  SlidersHorizontal,
  Rows3,
  X,
} from 'lucide-react';
import PtpImportPage from '../mobile/PtpImportPage';
import CullingView from './library/CullingView';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import Button from '../ui/Button';
import { ThemeProps, THEMES, DEFAULT_THEME_ID } from '../../utils/themes';
import {
  AppSettings,
  ImageFile,
  LibraryViewMode,
  ThumbnailSize,
  ThumbnailAspectRatio,
  RawStatus,
  EditedStatus,
  FlagStatus,
  LibraryDisplayMode,
  Theme,
} from '../ui/AppProperties';
import { GroupBadgeInfo, GroupId } from '../../utils/imageGrouping';
import { ImportState, Status } from '../ui/ExportImportProperties';
import Text from '../ui/Text';
import { TextColors, TextVariants, TextWeights } from '../../types/typography';
import { useLibraryStore } from '../../store/useLibraryStore';
import { Job, useProcessStore } from '../../store/useProcessStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useUIStore } from '../../store/useUIStore';
import { pushExitLayer, removeExitLayer } from '../../utils/androidBackRegistry';
import SettingsPanel from './SettingsPanel';

import LibraryGrid from './library/LibraryGrid';
import { JobsMenu, SearchInput, ViewOptionsDropdown } from './library/LibraryHeader';

export interface ColumnWidths {
  thumbnail: number;
  name: number;
  date: number;
  rating: number;
  color: number;
  shutter: number;
  aperture: number;
  iso: number;
  focal: number;
}

interface MainLibraryProps {
  activePath: string | null;
  aiModelDownloadStatus: string | null;
  aiTaggingJob: Job | null;
  appSettings: AppSettings | null;
  currentFolderPath: string | null;
  groupBadgeInfo: Map<GroupId, GroupBadgeInfo> | null;
  imageList: Array<ImageFile>;
  imageRatings: Record<string, number>;
  importState: ImportState;
  isLoading: boolean;
  isAndroid: boolean;
  isTreeLoading: boolean;
  libraryViewMode: LibraryViewMode;
  multiSelectedPaths: Array<string>;
  onClearSelection(): void;
  onContextMenu(event: any, path: string): void;
  onNavigateToFolder(path: string): void;
  onContinueSession(): void;
  onEmptyAreaContextMenu(event: any): void;
  onGoHome(): void;
  onImageClick(path: string, event: any): void;
  onImageDoubleClick(path: string): void;
  onImportClick(): void;
  onLibraryRefresh(): void;
  onOpenFolder(): void;
  onSettingsChange(settings: AppSettings): Promise<void>;
  onThumbnailAspectRatioChange(aspectRatio: ThumbnailAspectRatio): void;
  onThumbnailSizeChange(size: ThumbnailSize): void;
  onRequestThumbnails?(paths: string[]): void;
  rootPaths: string[];
  setLibraryViewMode(mode: LibraryViewMode): void;
  theme: string;
  thumbnailAspectRatio: ThumbnailAspectRatio;
  thumbnailSize: ThumbnailSize;
  onNavigateToCommunity(): void;
  onNavigateToStudio(): void;
}

interface DisplayModeSwitchProps {
  displayMode: LibraryDisplayMode;
  setDisplayMode: (mode: LibraryDisplayMode) => void;
  t: any;
}

function DisplayModeSwitch({ displayMode, setDisplayMode, t }: DisplayModeSwitchProps) {
  const options = useMemo(
    () => [
      {
        id: LibraryDisplayMode.Grid,
        Icon: LayoutGrid,
        tooltip: t('library.viewMode.grid', { defaultValue: 'Grid View' }),
      },
      {
        id: LibraryDisplayMode.List,
        Icon: Rows3,
        tooltip: t('library.viewMode.list', { defaultValue: 'List View' }),
      },
      {
        id: LibraryDisplayMode.Cull,
        Icon: Columns,
        tooltip: t('library.viewMode.culling', { defaultValue: 'Culling View' }),
      },
    ],
    [t],
  );

  const selectedIndex = options.findIndex((opt) => opt.id === displayMode);
  const safeIndex = selectedIndex >= 0 ? selectedIndex : 0;

  return (
    <div className="flex items-center bg-surface p-1 rounded-lg border border-border-color/20 h-14 w-40 select-none">
      <div className="relative flex w-full h-full">
        <motion.div
          className="absolute top-0 bottom-0 z-0 bg-bg-primary rounded-md shadow-sm"
          initial={false}
          animate={{
            x: `${safeIndex * 100}%`,
            width: `${100 / options.length}%`,
          }}
          transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
        />
        {options.map((opt) => {
          const Icon = opt.Icon;
          const isActive = displayMode === opt.id;
          return (
            <button
              key={opt.id}
              onClick={() => setDisplayMode(opt.id)}
              className={`relative z-10 flex-1 h-full flex items-center justify-center rounded-md transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer ${
                isActive ? 'text-text-primary' : 'text-text-secondary hover:text-text-primary'
              }`}
              data-tooltip={opt.tooltip}
              style={{ WebkitTapHighlightColor: 'transparent' }}
            >
              <Icon className="w-5 h-5" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ThumbnailProgressCount() {
  const current = useProcessStore((state) => state.thumbnailProgress?.current ?? 0);
  const total = useProcessStore((state) => state.thumbnailProgress?.total ?? 0);
  return (
    <Text variant={TextVariants.small} color={TextColors.secondary} className="whitespace-nowrap">
      ({current}/{total})
    </Text>
  );
}

export default function MainLibrary(props: MainLibraryProps) {
  const { t } = useTranslation();
  const setUI = useUIStore((state) => state.setUI);
  const [appVersion, setAppVersion] = useState('');
  const [isUpdateAvailable, setIsUpdateAvailable] = useState(false);
  const [latestVersion, setLatestVersion] = useState('');
  const [isBusyDelayed, setIsBusyDelayed] = useState(false);
  const [isBusyLoaderMounted, setIsBusyLoaderMounted] = useState(false);
  const [isProgressHovered, setIsProgressHovered] = useState(false);
  const [selectionModeActive, setSelectionModeActive] = useState(false);
  // P0-3: PTP/IP 无线相机导入页（仅 Android 图库入口）。
  const [isPtpImportOpen, setIsPtpImportOpen] = useState(false);
  const isSettingsOpen = useUIStore((state) => state.isSettingsOpen);
  const osPlatform = useSettingsStore((state) => state.osPlatform);

  // 自检修复（Android 返回键）：多选模式此前只能靠顶部 X 按钮退出，系统返回
  // 键不消费该层，还会把事件透传到 Escape 兜底。现注册退出层：返回 = 取消
  // 多选（与 X 按钮同语义：退出选择模式并清空已选）。
  const backSelectionRef = useRef<() => void>(() => {});
  backSelectionRef.current = () => {
    setSelectionModeActive(false);
    if (props.multiSelectedPaths.length > 0) props.onClearSelection();
  };
  useEffect(() => {
    if (!selectionModeActive || osPlatform !== 'android') return;
    const handler = () => backSelectionRef.current();
    pushExitLayer(handler);
    return () => removeExitLayer(handler);
  }, [selectionModeActive, osPlatform]);

  const libraryDisplayMode = props.appSettings?.libraryDisplayMode || LibraryDisplayMode.Grid;

  const setLibraryDisplayMode = (mode: LibraryDisplayMode) => {
    if (props.appSettings) {
      props.onSettingsChange({
        ...props.appSettings,
        libraryDisplayMode: mode,
      });
    }
  };

  const searchCriteria = useLibraryStore((state) => state.searchCriteria);
  const setLibrary = useLibraryStore((state) => state.setLibrary);
  const setFilterCriteria = useLibraryStore((state) => state.setFilterCriteria);
  const setSearchCriteria = useLibraryStore((state) => state.setSearchCriteria);

  const clearAllFilters = () => {
    setFilterCriteria({
      colors: [],
      rating: 0,
      rawStatus: RawStatus.All,
      editedStatus: EditedStatus.All,
      flagStatus: FlagStatus.All,
    });
  };

  const clearAllSearch = () => {
    setSearchCriteria({ tags: [], text: '', mode: 'OR' });
  };

  const translatedRatingFilterOptions = useMemo(
    () => [
      { value: 0, label: t('library.filters.rating.all') },
      { value: -1, label: t('library.filters.rating.unrated') },
      { value: 1, label: t('library.filters.rating.oneAndUp') },
      { value: 2, label: t('library.filters.rating.twoAndUp') },
      { value: 3, label: t('library.filters.rating.threeAndUp') },
      { value: 4, label: t('library.filters.rating.fourAndUp') },
      { value: 5, label: t('library.filters.rating.fiveOnly') },
    ],
    [t],
  );

  const translatedRawStatusOptions = useMemo(
    () => [
      { key: RawStatus.All, label: t('library.filters.raw.all') },
      { key: RawStatus.RawOnly, label: t('library.filters.raw.rawOnly') },
      { key: RawStatus.NonRawOnly, label: t('library.filters.raw.nonRawOnly') },
    ],
    [t],
  );

  const translatedEditedStatusOptions = useMemo(
    () => [
      { key: EditedStatus.All, label: t('library.filters.edited.all') },
      { key: EditedStatus.EditedOnly, label: t('library.filters.edited.editedOnly') },
      { key: EditedStatus.UneditedOnly, label: t('library.filters.edited.uneditedOnly') },
    ],
    [t],
  );

  const translatedFlagStatusOptions = useMemo(
    () => [
      { key: FlagStatus.All, label: t('library.filters.flag.all') },
      { key: FlagStatus.Picked, label: t('library.filters.flag.picked') },
      { key: FlagStatus.ExcludeRejected, label: t('library.filters.flag.excludeRejected') },
      { key: FlagStatus.Rejected, label: t('library.filters.flag.rejected') },
    ],
    [t],
  );

  const translatedThumbnailSizeOptions = useMemo(
    () => [
      { id: ThumbnailSize.Small, label: t('library.thumbnailSize.small'), size: 160 },
      { id: ThumbnailSize.Medium, label: t('library.thumbnailSize.medium'), size: 240 },
      { id: ThumbnailSize.Large, label: t('library.thumbnailSize.large'), size: 320 },
    ],
    [t],
  );

  const translatedThumbnailAspectRatioOptions = useMemo(
    () => [
      { id: ThumbnailAspectRatio.Contain, label: t('library.thumbnailFit.originalRatio') },
      { id: ThumbnailAspectRatio.Cover, label: t('library.thumbnailFit.fillSquare') },
      { id: ThumbnailAspectRatio.Justified, label: t('library.thumbnailFit.justified') },
    ],
    [t],
  );

  const translatedSortOptions = useMemo(
    () => [
      { key: 'name', label: t('library.sort.fileName') },
      { key: 'date', label: t('library.sort.dateModified') },
      { key: 'rating', label: t('library.sort.rating') },
      { key: 'date_taken', label: t('library.sort.dateTaken') },
      { key: 'focal_length', label: t('library.sort.focalLength') },
      { key: 'iso', label: t('library.sort.iso') },
      { key: 'shutter_speed', label: t('library.sort.shutterSpeed') },
      { key: 'aperture', label: t('library.sort.aperture') },
      { key: 'edited', label: t('library.sort.editedStatus') },
    ],
    [t],
  );

  const hasThumbnailWork = useProcessStore((state) => (state.thumbnailProgress?.total ?? 0) > 0);
  const isGeneratingThumbnails = useProcessStore(
    (state) =>
      (state.thumbnailProgress?.total ?? 0) > 0 &&
      (state.thumbnailProgress?.current ?? 0) < (state.thumbnailProgress?.total ?? 0),
  );
  const isBusy = props.isLoading || isGeneratingThumbnails;

  useEffect(() => {
    let timer: number | undefined;

    if (isBusy) {
      timer = window.setTimeout(() => setIsBusyDelayed(true), 1000);
    } else {
      timer = window.setTimeout(() => setIsBusyDelayed(false), 500);
    }

    return () => clearTimeout(timer);
  }, [isBusy]);

  useEffect(() => {
    if (isBusyDelayed) {
      setIsBusyLoaderMounted(true);
    }
  }, [isBusyDelayed]);

  useEffect(() => {
    const compareVersions = (v1: string, v2: string) => {
      const parts1 = v1.split('.').map(Number);
      const parts2 = v2.split('.').map(Number);
      const len = Math.max(parts1.length, parts2.length);
      for (let i = 0; i < len; i++) {
        const p1 = parts1[i] || 0;
        const p2 = parts2[i] || 0;
        if (p1 < p2) return -1;
        if (p1 > p2) return 1;
      }
      return 0;
    };

    const checkVersion = async () => {
      try {
        const currentVersion = await getVersion();
        setAppVersion(currentVersion);

        const response = await fetch('https://api.github.com/repos/CyberTimon/RapidRAW/releases/latest');
        if (!response.ok) {
          console.error('Failed to fetch latest release info from GitHub.');
          return;
        }
        const data = await response.json();
        const latestTag = data.tag_name;
        if (!latestTag) return;

        const latestVersionStr = latestTag.startsWith('v') ? latestTag.substring(1) : latestTag;
        setLatestVersion(latestVersionStr);

        if (compareVersions(currentVersion, latestVersionStr) < 0) {
          setIsUpdateAvailable(true);
        }
      } catch (error) {
        console.error('Error checking for updates:', error);
      }
    };

    checkVersion();
  }, []);

  if (!props.rootPaths || props.rootPaths.length === 0) {
    if (!props.appSettings) {
      return null;
    }
    const hasLastPath = !!props.appSettings.lastRootPath || !!props.appSettings.rootFolders?.length;
    // R20-主题统一：Android 图库域整体挂入 Crystal 黑金作用域（App.tsx
    // .crystal-scope），启动页背景图同步取暗色资产，避免亮色 splash 照片
    // 在暗色 UI 下形成亮度跳变；桌面端仍跟随用户主题。
    const currentThemeId = (props.isAndroid ? Theme.Dark : props.theme) || DEFAULT_THEME_ID;
    const selectedTheme: ThemeProps | undefined =
      THEMES.find((t: ThemeProps) => t.id === currentThemeId) ||
      THEMES.find((t: ThemeProps) => t.id === DEFAULT_THEME_ID);
    const splashImage = selectedTheme?.splashImage;

    return (
      <div className="flex-1 flex h-full p-2 bg-transparent">
        <div className="flex w-full h-full bg-bg-secondary rounded-lg border border-border-color/25 overflow-hidden">
          <div className="w-1/2 hidden md:block relative overflow-hidden bg-black">
            <AnimatePresence>
              <motion.img
                alt="Splash screen background"
                className="absolute inset-0 w-full h-full object-cover"
                key={splashImage}
                src={splashImage}
              />
            </AnimatePresence>
          </div>

          <div className="w-full md:w-1/2 relative overflow-hidden isolate rounded-lg md:rounded-l-none md:rounded-r-lg">
            <div className="absolute inset-0 -z-10 pointer-events-none overflow-hidden rounded-lg md:rounded-l-none md:rounded-r-lg">
              <AnimatePresence>
                {splashImage && (
                  <motion.img
                    key={splashImage + '-ambient'}
                    src={splashImage}
                    className="absolute inset-0 w-full h-full object-cover blur-2xl opacity-50 pointer-events-none scale-110"
                    aria-hidden="true"
                  />
                )}
              </AnimatePresence>
              <div className="absolute inset-0 bg-bg-secondary/90"></div>
            </div>

            <div className="w-full h-full flex flex-col p-4 sm:p-8 lg:p-16 overflow-y-auto custom-scrollbar relative z-10">
              {isSettingsOpen && props.appSettings ? (
                <SettingsPanel
                  appSettings={props.appSettings}
                  onBack={() => setUI({ isSettingsOpen: false })}
                  onLibraryRefresh={props.onLibraryRefresh}
                  onSettingsChange={props.onSettingsChange}
                  rootPaths={props.rootPaths}
                />
              ) : (
                <>
                  <div className="my-auto text-left relative z-10">
                    {/* v2.1.16：按产品要求移除首页封面上的“RapidRAW”品牌大字，仅保留欢迎语与操作入口 */}
                    <Text
                      variant={TextVariants.heading}
                      color={TextColors.secondary}
                      weight={TextWeights.normal}
                      className="mb-10 max-w-md drop-shadow-sm"
                    >
                      {hasLastPath ? (
                        <>
                          {t('library.splash.welcomeBack')}
                          <br />
                          {t('library.splash.welcomeBackDesc')}
                        </>
                      ) : props.isAndroid ? (
                        t('library.splash.descriptionAndroid')
                      ) : (
                        t('library.splash.descriptionDesktop')
                      )}
                    </Text>
                    <div className="flex flex-col w-full max-w-xs gap-4 relative z-10">
                      {hasLastPath && (
                        <Button
                          className="rounded-md h-11 w-full flex justify-center items-center shadow-md transition-transform duration-200 hover:scale-[1.01] active:scale-[.98]"
                          onClick={props.onContinueSession}
                          size="lg"
                        >
                          <RefreshCw size={20} className="mr-2" /> {t('library.splash.continueSession')}
                        </Button>
                      )}
                      <div className="flex items-center gap-2">
                        <Button
                          className={`rounded-md grow flex justify-center items-center shadow-md h-11 transition-transform duration-200 hover:scale-[1.01] active:scale-[.98] ${
                            hasLastPath ? 'bg-surface text-text-primary' : ''
                          }`}
                          onClick={props.onOpenFolder}
                          size="lg"
                        >
                          <Folder size={20} className="mr-2" />
                          {props.isAndroid
                            ? t('library.splash.openLibrary')
                            : hasLastPath
                              ? t('library.splash.addFolder')
                              : t('library.splash.openFolder')}
                        </Button>
                        <Button
                          className="px-3 bg-surface text-text-primary shadow-md h-11 transition-transform duration-200 hover:scale-[1.03] active:scale-[.96]"
                          onClick={() => setUI({ isSettingsOpen: true })}
                          size="lg"
                          data-tooltip={t('settings.general.title')}
                          variant="ghost"
                        >
                          <Settings size={20} />
                        </Button>
                      </div>
                    </div>
                  </div>

                  <Text
                    variant={TextVariants.small}
                    as="div"
                    className="absolute bottom-8 left-8 lg:left-16 space-y-1 z-10 drop-shadow-sm"
                  >
                    {appVersion && (
                      <div className="flex items-center space-x-2">
                        <p>
                          <span
                            className={`group transition-all duration-300 ease-in-out rounded-md py-1 ${
                              isUpdateAvailable
                                ? 'cursor-pointer border border-yellow-500 px-2 hover:bg-yellow-500/20'
                                : ''
                            }`}
                            onClick={() => {
                              if (isUpdateAvailable) {
                                open('https://github.com/CyberTimon/RapidRAW/releases/latest');
                              }
                            }}
                            data-tooltip={
                              isUpdateAvailable
                                ? t('library.splash.downloadVersion', { version: latestVersion })
                                : t('library.splash.latestVersion')
                            }
                          >
                            <span className={isUpdateAvailable ? 'group-hover:hidden' : ''}>
                              {t('library.splash.version', { version: appVersion })}
                            </span>
                            {isUpdateAvailable && (
                              <span className="hidden group-hover:inline text-yellow-400">
                                {t('library.splash.newVersionAvailable')}
                              </span>
                            )}
                          </span>
                        </p>
                        <span>-</span>
                        <p>
                          <a
                            href="https://ko-fi.com/cybertimon"
                            className="hover:underline"
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t('library.splash.donate')}
                          </a>
                          <span className="mx-1">{t('library.splash.or')}</span>
                          <a
                            href="https://github.com/CyberTimon/RapidRAW"
                            className="hover:underline"
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t('library.splash.contribute')}
                          </a>
                        </p>
                      </div>
                    )}
                  </Text>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative z-20 flex-1 flex flex-col min-w-0 min-h-0 bg-bg-secondary rounded-lg overflow-visible">
      <header
        className="p-3 shrink-0 flex justify-between items-center border-b border-surface gap-4"
        onMouseEnter={() => setIsProgressHovered(true)}
        onMouseLeave={() => setIsProgressHovered(false)}
      >
        {selectionModeActive && props.isAndroid ? (
          <>
            <div className="min-w-0">
              <Text variant={TextVariants.headline}>{t('library.header.selectItems')}</Text>
              {/* Android 长按 → 右键菜单（LibraryItems useTouchContextMenu）：
                  多选 + 长按菜单 = 批量效率/合并操作入口 */}
              <Text className="text-xs opacity-60 truncate">
                {t('library.header.selectionHint')}
              </Text>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {props.multiSelectedPaths.length < props.imageList.length && (
                <Button
                  className="h-12 px-4 bg-surface text-text-primary shadow-none"
                  onClick={() => setLibrary({ multiSelectedPaths: props.imageList.map((img: ImageFile) => img.path) })}
                >
                  <CheckCheck size={16} className="mr-2" />
                  {t('library.header.selectAll')}
                </Button>
              )}
              {props.multiSelectedPaths.length === props.imageList.length && props.imageList.length > 0 && (
                <Button
                  className="h-12 px-4 bg-surface text-text-primary shadow-none"
                  onClick={() => setLibrary({ multiSelectedPaths: [] })}
                >
                  {t('library.header.deselectAll')}
                </Button>
              )}
              <Button
                className="h-12 px-4 bg-surface text-text-primary shadow-none"
                onClick={() => {
                  setSelectionModeActive(false);
                  if (props.multiSelectedPaths.length > 0) props.onClearSelection();
                }}
              >
                <X size={16} className="mr-2" />
                {t('library.header.cancel')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="min-w-0">
              <Text variant={TextVariants.headline}>{t('library.header.title')}</Text>
              {!props.isAndroid && (
                <div className="flex items-center gap-2">
                  {props.currentFolderPath ? (
                    <Text className="truncate" data-tooltip={props.currentFolderPath}>
                      {props.currentFolderPath}
                    </Text>
                  ) : (
                    <p className="text-sm invisible select-none pointer-events-none h-5 overflow-hidden"></p>
                  )}
                  <div
                    className={`flex items-center gap-2 overflow-hidden transition-all duration-300 whitespace-nowrap ${
                      isBusyDelayed ? 'max-w-xs opacity-100' : 'max-w-0 opacity-0'
                    }`}
                    onTransitionEnd={(e) => {
                      if (e.propertyName === 'opacity' && !isBusyDelayed) {
                        setIsBusyLoaderMounted(false);
                      }
                    }}
                  >
                    {isBusyLoaderMounted && <Loader2 size={14} className="animate-spin text-text-secondary shrink-0" />}
                    <div
                      className={`flex items-center transition-all duration-300 ease-out overflow-hidden ${
                        isProgressHovered && isBusyDelayed && hasThumbnailWork
                          ? 'max-w-xs opacity-100'
                          : 'max-w-0 opacity-0'
                      }`}
                    >
                      <ThumbnailProgressCount />
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                className="flex items-center justify-center w-11 h-11 self-center bg-surface rounded-lg border border-border-color/20 text-text-secondary hover:text-text-primary transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-text-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                data-tooltip={t('survey.title')}
                disabled={props.imageList.length === 0}
                onClick={() =>
                  useUIStore.getState().setUI({
                    surveyMode: {
                      isOpen: true,
                      paths: props.imageList.map((img) => img.path),
                      title: props.currentFolderPath,
                      startInCompare: false,
                    },
                  })
                }
              >
                <Expand className="w-5 h-5" />
              </button>
              <button
                className="flex items-center justify-center w-11 h-11 self-center bg-surface rounded-lg border border-border-color/20 text-text-secondary hover:text-text-primary transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-text-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                data-tooltip={t('survey.compareEntry')}
                disabled={props.imageList.length < 2}
                onClick={() =>
                  useUIStore.getState().setUI({
                    surveyMode: {
                      isOpen: true,
                      paths: props.imageList.map((img) => img.path),
                      title: props.currentFolderPath,
                      startInCompare: true,
                    },
                  })
                }
              >
                <Columns2 className="w-5 h-5" />
              </button>
              <DisplayModeSwitch displayMode={libraryDisplayMode} setDisplayMode={setLibraryDisplayMode} t={t} />

              <div className="flex items-center bg-surface p-1 rounded-lg gap-1 border border-border-color/20">
                <SearchInput indexingProgress={props.aiTaggingJob?.progress} isIndexing={!!props.aiTaggingJob} />
                <ViewOptionsDropdown
                  libraryViewMode={props.libraryViewMode}
                  onSelectSize={props.onThumbnailSizeChange}
                  onSelectAspectRatio={props.onThumbnailAspectRatioChange}
                  onLibraryRefresh={props.onLibraryRefresh}
                  setLibraryViewMode={props.setLibraryViewMode}
                  thumbnailSize={props.thumbnailSize}
                  thumbnailAspectRatio={props.thumbnailAspectRatio}
                  thumbnailSizeOptions={translatedThumbnailSizeOptions}
                  thumbnailAspectRatioOptions={translatedThumbnailAspectRatioOptions}
                  ratingFilterOptions={translatedRatingFilterOptions}
                  rawStatusOptions={translatedRawStatusOptions}
                  editedStatusOptions={translatedEditedStatusOptions}
                  flagStatusOptions={translatedFlagStatusOptions}
                  sortOptions={translatedSortOptions}
                />
                <JobsMenu onNavigateToFolder={props.onNavigateToFolder} />
                {props.isAndroid && (
                  <Button
                    className="h-12 w-12 bg-accent text-button-text shadow-none p-0 flex items-center justify-center"
                    onClick={() => setSelectionModeActive(true)}
                    data-tooltip={t('library.tooltips.select')}
                  >
                    <CheckCheck className="w-6 h-6" />
                  </Button>
                )}
                {!props.isAndroid && (
                  <Button
                    className="h-12 w-12 bg-transparent text-text-primary shadow-none p-0 flex items-center justify-center"
                    onClick={props.onNavigateToStudio}
                    data-tooltip={t('library.tooltips.studio')}
                  >
                    <Sparkles className="w-5 h-5" />
                  </Button>
                )}
                {!props.isAndroid && (
                  <Button
                    className="h-12 w-12 bg-transparent text-text-primary shadow-none p-0 flex items-center justify-center"
                    onClick={props.onNavigateToCommunity}
                    data-tooltip={t('library.tooltips.communityPresets')}
                  >
                    <Users className="w-5 h-5" />
                  </Button>
                )}
                <Button
                  className="h-12 w-12 bg-transparent text-text-primary shadow-none p-0 flex items-center justify-center"
                  onClick={props.onGoHome}
                  data-tooltip={t('library.tooltips.goHome')}
                >
                  <Home className="w-5 h-5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </header>

      {props.imageList.length > 0 ? (
        libraryDisplayMode === LibraryDisplayMode.Cull ? (
          <CullingView {...props} />
        ) : (
          <LibraryGrid
            {...props}
            libraryDisplayMode={libraryDisplayMode}
            selectionModeActive={selectionModeActive}
            thumbnailSizeOptions={translatedThumbnailSizeOptions}
          />
        )
      ) : props.aiTaggingJob || props.aiModelDownloadStatus || props.importState.status === Status.Importing ? (
        <div className="flex-1 flex flex-col items-center justify-center" onContextMenu={props.onEmptyAreaContextMenu}>
          <Loader2 className="h-12 w-12 text-secondary animate-spin mb-4" />
          <Text variant={TextVariants.heading} color={TextColors.secondary}>
            {props.aiModelDownloadStatus
              ? t('library.status.downloading', { status: props.aiModelDownloadStatus })
              : props.aiTaggingJob
                ? t('library.status.indexing', {
                    current: props.aiTaggingJob.progress.current,
                    total: props.aiTaggingJob.progress.total,
                  })
                : props.importState.status === Status.Importing &&
                    props.importState?.progress?.total &&
                    props.importState.progress.total > 0
                  ? t('library.status.importing', {
                      current: props.importState.progress?.current,
                      total: props.importState.progress?.total,
                    })
                  : t('library.status.processing')}
          </Text>
          <Text className="mt-2">{t('library.status.moment')}</Text>
        </div>
      ) : searchCriteria.tags.length > 0 || searchCriteria.text ? (
        <div
          className="flex-1 flex flex-col items-center justify-center text-text-secondary text-center"
          onContextMenu={props.onEmptyAreaContextMenu}
        >
          <Search className="h-12 w-12 text-secondary mb-4" />
          <Text variant={TextVariants.heading} color={TextColors.secondary}>
            {t('library.search.noResults')}
          </Text>
          <Text className="mt-2 max-w-sm">
            {t('library.search.noResultsDesc')}
            {!props.appSettings?.enableAiTagging && t('library.search.noResultsAiHint')}
          </Text>
          <Button
            className="mt-6 bg-surface text-text-primary shadow-none"
            onClick={clearAllSearch}
            size="sm"
            variant="ghost"
          >
            <X size={14} className="mr-1" />
            {t('library.header.search.tooltipClearSearch')}
          </Button>
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center" onContextMenu={props.onEmptyAreaContextMenu}>
          <SlidersHorizontal className="h-12 w-12 mb-4 text-text-secondary" />
          <Text color={TextColors.secondary}>{t('library.filters.noMatch')}</Text>
          <Button
            className="mt-4 bg-surface text-text-primary shadow-none"
            onClick={clearAllFilters}
            size="sm"
            variant="ghost"
          >
            <SlidersHorizontal size={14} className="mr-1" />
            {t('library.filters.clearFilters')}
          </Button>
        </div>
      )}
      {props.isAndroid && (
        <Button
          className="absolute bottom-18 right-8 h-12 w-12 bg-accent text-button-text shadow-lg p-0 flex items-center justify-center z-50 border border-border-color/50"
          onClick={(e) => {
            e.stopPropagation();
            props.onImportClick();
          }}
          data-tooltip={t('library.tooltips.importImages')}
        >
          <FolderInput className="w-6 h-6" />
        </Button>
      )}
      {props.isAndroid && (
        <Button
          className="absolute bottom-33 right-8 h-12 w-12 bg-bg-secondary text-text-primary shadow-lg p-0 flex items-center justify-center z-50 border border-border-color/50"
          onClick={(e) => {
            e.stopPropagation();
            setIsPtpImportOpen(true);
          }}
          data-tooltip={t('ptp.openCamera')}
        >
          <Camera className="w-6 h-6" />
        </Button>
      )}
      {/* Android 设置入口：设置面板（含 Immich 服务器/API key、导入相关偏好）
          经 crystal-scope 主题复用，触屏按钮直达 */}
      {props.isAndroid && (
        <Button
          className="absolute bottom-48 right-8 h-12 w-12 bg-bg-secondary text-text-primary shadow-lg p-0 flex items-center justify-center z-50 border border-border-color/50"
          onClick={(e) => {
            e.stopPropagation();
            setUI({ isSettingsOpen: true });
          }}
          data-tooltip={t('settings.title')}
        >
          <Settings className="w-6 h-6" />
        </Button>
      )}
      {props.isAndroid && (
        <PtpImportPage
          open={isPtpImportOpen}
          onDownloaded={props.onLibraryRefresh}
          onClose={() => {
            setIsPtpImportOpen(false);
            props.onLibraryRefresh();
          }}
        />
      )}
    </div>
  );
}
