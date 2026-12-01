import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from 'react-i18next';
import { useSettingsStore } from '../../store/useSettingsStore';
import { pushExitLayer, removeExitLayer } from '../../utils/androidBackRegistry';
import {
  Camera,
  CheckCheck,
  ChevronLeft,
  Download,
  Folder,
  ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Wifi,
  X,
} from 'lucide-react';
import { toast } from 'react-toastify';

interface PtpCameraInfo {
  manufacturer: string;
  model: string;
  deviceVersion: string;
  host: string;
}

interface PtpObject {
  handle: number;
  parent: number;
  name: string;
  formatCode: number;
  isFolder: boolean;
  size: number;
  width: number;
  height: number;
}

const IMAGE_FORMAT_BASE = 0x3800;

function isImageLike(obj: PtpObject): boolean {
  return (
    !obj.isFolder &&
    /\.(jpe?g|tiff?|heic|heif|avif|jxl|webp|dng|cr2|cr3|nef|arw|orf|raf|rw2|erf|srw|pef)$/i.test(obj.name)
  );
}

function formatSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * P0-3: PTP/IP（Wi-Fi，TCP 15740）无线相机导入页。
 * Android 图库悬浮按钮进入：连接相机 → 浏览（含文件夹下钻）→ 下载原图到
 * 应用内部图库根目录（后端 temp+rename 原子落盘，流式进度事件
 * `ptp-download-progress`），下载成功即触发图库刷新。
 */
export default function PtpImportPage({
  open,
  onClose,
  onDownloaded,
}: {
  open: boolean;
  onClose: () => void;
  onDownloaded?: () => void;
}) {
  const { t } = useTranslation();
  const [host, setHost] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [camera, setCamera] = useState<PtpCameraInfo | null>(null);
  const [objects, setObjects] = useState<PtpObject[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [folderStack, setFolderStack] = useState<number[]>([]);
  const [downloadingHandle, setDownloadingHandle] = useState<number | null>(null);
  const [progressPct, setProgressPct] = useState<Record<number, number>>({});
  const [discovering, setDiscovering] = useState(false);
  const [discoveredIps, setDiscoveredIps] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const mountedRef = useRef(true);
  const osPlatform = useSettingsStore((s) => s.osPlatform);

  // 自检修复（Android 返回键）：导入页此前未注册退出层——系统返回既不关闭页面，
  // 还会把返回事件透传到 Escape 兜底，在弹层背后触发无关快捷键。现注册
  // 退出层消费返回事件并等价于右上角 X（会话保持，重开页面继续浏览）。
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open || osPlatform !== 'android') return;
    const handler = () => onCloseRef.current();
    pushExitLayer(handler);
    return () => removeExitLayer(handler);
  }, [open, osPlatform]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 后端流式下载进度事件（received/total 字节）→ 百分比。
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const promise = listen<{ handle: number; received: number; total: number }>('ptp-download-progress', (event) => {
      if (disposed || !mountedRef.current) return;
      const { handle, received, total } = event.payload;
      const pct = total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0;
      setProgressPct((prev) => ({ ...prev, [handle]: pct }));
    });
    return () => {
      disposed = true;
      void promise.then((unlisten) => unlisten());
    };
  }, [open]);

  const handleError = useCallback(
    (message: unknown) => {
      toast.error(t('ptp.failed', { message: String(message) }));
    },
    [t],
  );

  // SSDP M-SEARCH 自动发现：局域网内响应 UPnP 的相机 IP chips，点选即填入。
  const handleDiscover = useCallback(async () => {
    setDiscovering(true);
    try {
      const ips = await invoke<string[]>('ptp_ip_discover', { timeoutMs: 2500 });
      if (!mountedRef.current) return;
      setDiscoveredIps(ips);
      if (ips.length === 0) toast.info(t('ptp.discoverNone'));
    } catch (err) {
      handleError(err);
    } finally {
      if (mountedRef.current) setDiscovering(false);
    }
  }, [handleError, t]);

  // GetThumb 缩略图懒加载：串行（后端 session 互斥）逐个取，失败置空串避免
  // 重复请求；仅对图片类对象、单目录上限 60 个。
  const loadThumbs = useCallback(async (list: PtpObject[]) => {
    const targets = list.filter((o) => !o.isFolder && isImageLike(o)).slice(0, 60);
    for (const o of targets) {
      if (!mountedRef.current) return;
      let known: string | undefined;
      setThumbs((prev) => {
        known = prev[o.handle];
        return prev;
      });
      if (known !== undefined) continue;
      try {
        const bytes = await invoke<number[]>('ptp_ip_get_thumbnail', { handle: o.handle });
        if (!mountedRef.current) return;
        const u8 = new Uint8Array(bytes);
        let bin = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < u8.length; i += CHUNK) {
          bin += String.fromCharCode(...u8.subarray(i, i + CHUNK));
        }
        const url = `data:image/jpeg;base64,${btoa(bin)}`;
        setThumbs((prev) => ({ ...prev, [o.handle]: url }));
      } catch {
        if (!mountedRef.current) return;
        setThumbs((prev) => ({ ...prev, [o.handle]: '' }));
      }
    }
  }, []);

  const toggleSelect = useCallback((handle: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(handle)) next.delete(handle);
      else next.add(handle);
      return next;
    });
  }, []);

  const selectAllImages = useCallback(() => {
    setSelected(new Set(objects.filter((o) => !o.isFolder && isImageLike(o)).map((o) => o.handle)));
  }, [objects]);

  const handleConnect = useCallback(async () => {
    const target = host.trim();
    if (!target) return;
    setConnecting(true);
    try {
      const info = await invoke<PtpCameraInfo>('ptp_ip_connect', { host: target });
      if (!mountedRef.current) return;
      setCamera(info);
      const roots = await invoke<PtpObject[]>('ptp_ip_list_objects', { parent: null });
      if (!mountedRef.current) return;
      setObjects(roots);
      setFolderStack([]);
      void loadThumbs(roots);
    } catch (err) {
      handleError(err);
    } finally {
      if (mountedRef.current) setConnecting(false);
    }
  }, [handleError, host, loadThumbs]);

  const handleDisconnect = useCallback(async () => {
    try {
      await invoke('ptp_ip_disconnect');
    } catch {
      /* session already gone */
    }
    setCamera(null);
    setObjects([]);
    setFolderStack([]);
    setThumbs({});
    setSelected(new Set());
    setDiscoveredIps([]);
  }, []);

  const refreshList = useCallback(
    async (parent: number | null) => {
      setLoadingList(true);
      try {
        const list = await invoke<PtpObject[]>('ptp_ip_list_objects', { parent });
        if (!mountedRef.current) return;
        setObjects(list);
        void loadThumbs(list);
      } catch (err) {
        handleError(err);
        // Session likely dead after a failed listing — reset to the connect screen.
        setCamera(null);
        setObjects([]);
        setFolderStack([]);
      } finally {
        if (mountedRef.current) setLoadingList(false);
      }
    },
    [handleError, loadThumbs],
  );

  const enterFolder = useCallback(
    (obj: PtpObject) => {
      // 自检修复：加载中重复下钻/上跳会产生并发 list_objects 竞态与
      // folderStack 重复压栈（返回需多按几次），统一在加载期间忽略导航。
      if (loadingList) return;
      setFolderStack((stack) => [...stack, obj.handle]);
      void refreshList(obj.handle);
    },
    [loadingList, refreshList],
  );

  const goUpFolder = useCallback(() => {
    if (loadingList) return;
    setFolderStack((stack) => {
      const next = stack.slice(0, -1);
      void refreshList(next.length ? next[next.length - 1] : null);
      return next;
    });
  }, [loadingList, refreshList]);

  const download = useCallback(
    async (obj: PtpObject) => {
      setDownloadingHandle(obj.handle);
      setProgressPct((prev) => ({ ...prev, [obj.handle]: 0 }));
      try {
        const result = await invoke<{ path: string; size: number }>('ptp_ip_download_object', {
          handle: obj.handle,
          filename: obj.name,
        });
        if (mountedRef.current) setProgressPct((prev) => ({ ...prev, [obj.handle]: 100 }));
        toast.success(t('ptp.downloaded', { name: obj.name }));
        // 即时刷新图库，下载完成的照片无需关闭导入页就能出现。
        onDownloaded?.();
        return result;
      } catch (err) {
        handleError(err);
        return null;
      } finally {
        if (mountedRef.current) {
          setDownloadingHandle(null);
          // 进度条停留一拍后清除，避免 100% 一闪而过。
          window.setTimeout(() => {
            if (mountedRef.current) {
              setProgressPct((prev) => {
                const next = { ...prev };
                delete next[obj.handle];
                return next;
              });
            }
          }, 600);
        }
      }
    },
    [handleError, onDownloaded, t],
  );

  // 批量下载：串行队列复用单文件 download（后端 session 互斥 + 原子落盘），
  // 整体进度 done/total；单个失败不中断队列。
  const downloadSelected = useCallback(async () => {
    const queue = objects.filter((o) => selected.has(o.handle) && !o.isFolder && isImageLike(o));
    if (queue.length === 0 || batch) return;
    setBatch({ done: 0, total: queue.length });
    let okCount = 0;
    for (const obj of queue) {
      const result = await download(obj);
      if (result) okCount += 1;
      if (!mountedRef.current) return;
      setBatch((prev) => (prev ? { ...prev, done: prev.done + 1 } : prev));
    }
    if (okCount > 1) toast.success(t('ptp.batchDone', { count: okCount }));
    setSelected(new Set());
    setBatch(null);
  }, [batch, download, objects, selected, t]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-bg-primary text-text-primary" role="dialog">
      {/* Header */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border-color px-3 py-2">
        {camera && folderStack.length > 0 ? (
          <button
            className="rounded-lg p-2 hover:bg-bg-secondary disabled:opacity-50"
            onClick={goUpFolder}
            disabled={loadingList}
            aria-label={t('ptp.back')}
          >
            <ChevronLeft size={20} />
          </button>
        ) : (
          <span className="p-2">
            <Camera size={20} />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold">
            {camera ? camera.model || t('ptp.openCamera') : t('ptp.openCamera')}
          </span>
          {camera && <span className="truncate text-xs text-text-secondary">{camera.host}</span>}
        </div>
        {camera && (
          <>
            <button
              className="rounded-lg p-2 hover:bg-bg-secondary disabled:opacity-50"
              onClick={() => void refreshList(folderStack.length ? folderStack[folderStack.length - 1] : null)}
              disabled={loadingList}
              aria-label={t('ptp.refresh')}
            >
              {loadingList ? <Loader2 size={18} className="animate-spin" /> : <RefreshCw size={18} />}
            </button>
            <button
              className="rounded-lg p-2 hover:bg-bg-secondary"
              onClick={() => void handleDisconnect()}
              aria-label={t('ptp.disconnect')}
            >
              <Wifi size={18} />
            </button>
          </>
        )}
        <button
          className="rounded-lg p-2 hover:bg-bg-secondary"
          onClick={onClose}
          aria-label={t('modals.confirm.cancel')}
        >
          <X size={20} />
        </button>
      </div>

      {/* Connect form */}
      {!camera && (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8">
          <Camera size={44} className="text-accent" />
          <div className="w-full max-w-sm">
            <label className="mb-1 block text-xs text-text-secondary" htmlFor="ptp-host">
              {t('ptp.hostLabel')}
            </label>
            <div className="flex gap-2">
              <input
                id="ptp-host"
                className="h-10 flex-1 rounded-lg border border-border-color bg-bg-secondary px-3 text-sm outline-none focus:border-accent"
                inputMode="url"
                placeholder={t('ptp.hostPlaceholder')}
                value={host}
                onChange={(e) => setHost(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleConnect();
                }}
              />
              <button
                className="flex h-10 items-center gap-1.5 rounded-lg bg-accent px-4 text-sm font-medium text-button-text disabled:opacity-50"
                onClick={() => void handleConnect()}
                disabled={connecting || !host.trim()}
              >
                {connecting ? <Loader2 size={15} className="animate-spin" /> : <Wifi size={15} />}
                {connecting ? t('ptp.connecting') : t('ptp.connect')}
              </button>
            </div>
            {/* SSDP 自动发现：点选响应 IP 直接填入地址框 */}
            <button
              className="mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-border-color bg-bg-secondary text-xs text-text-secondary disabled:opacity-50"
              onClick={() => void handleDiscover()}
              disabled={discovering}
            >
              {discovering ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
              {discovering ? t('ptp.discovering') : t('ptp.discover')}
            </button>
            {discoveredIps.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {discoveredIps.map((ip) => (
                  <button
                    key={ip}
                    className="rounded-full border border-accent/60 bg-bg-secondary px-3 py-1 text-xs text-accent"
                    onClick={() => setHost(ip)}
                  >
                    {ip}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-3 text-xs leading-relaxed text-text-secondary">{t('ptp.help')}</p>
          </div>
        </div>
      )}

      {/* Object browser */}
      {camera && (
        <div className="flex flex-1 min-h-0 flex-col">
          {/* 批量工具栏：多选 → 串行队列下载 */}
          <div className="flex shrink-0 items-center gap-2 border-b border-border-color px-3 py-1.5">
            <button
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-text-secondary hover:bg-bg-secondary"
              onClick={selectAllImages}
            >
              <CheckCheck size={14} />
              {t('ptp.selectAll')}
            </button>
            <button
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-text-secondary hover:bg-bg-secondary disabled:opacity-50"
              onClick={() => setSelected(new Set())}
              disabled={selected.size === 0}
            >
              <X size={14} />
              {t('ptp.clearSelection')}
            </button>
            <button
              className="ml-auto flex items-center gap-1 rounded-lg bg-accent px-3 py-1 text-xs font-medium text-button-text disabled:opacity-50"
              onClick={() => void downloadSelected()}
              disabled={selected.size === 0 || batch !== null || downloadingHandle !== null}
            >
              {batch ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {batch ? `${batch.done}/${batch.total}` : t('ptp.downloadSelected', { count: selected.size })}
            </button>
          </div>
          <div className="flex-1 overflow-y-auto">
            {objects.length === 0 && !loadingList && (
              <div className="flex h-full items-center justify-center text-sm text-text-secondary">
                {t('ptp.empty')}
              </div>
            )}
            <ul className="divide-y divide-border-color/60">
              {objects.map((obj) => (
                <li key={obj.handle} className="flex items-center gap-3 px-4 py-2.5">
                  {!obj.isFolder && isImageLike(obj) && (
                    <button
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                        selected.has(obj.handle) ? 'border-accent bg-accent text-button-text' : 'border-border-color'
                      }`}
                      onClick={() => toggleSelect(obj.handle)}
                      aria-label={obj.name}
                    >
                      {selected.has(obj.handle) && <CheckCheck size={12} />}
                    </button>
                  )}
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-bg-secondary text-text-secondary">
                    {!obj.isFolder && thumbs[obj.handle] ? (
                      thumbs[obj.handle] ? (
                        <img src={thumbs[obj.handle]} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <ImageIcon size={18} className="opacity-40" />
                      )
                    ) : obj.isFolder ? (
                      <Folder size={18} />
                    ) : (
                      <ImageIcon size={18} />
                    )}
                  </span>
                  <button
                    className="flex min-w-0 flex-1 flex-col items-start text-left"
                    onClick={() => obj.isFolder && enterFolder(obj)}
                  >
                    <span className="w-full truncate text-sm">{obj.name}</span>
                    <span className="text-xs text-text-secondary">
                      {obj.isFolder
                        ? t('ptp.folder')
                        : [formatSize(obj.size), obj.width > 0 ? `${obj.width}×${obj.height}` : '']
                            .filter(Boolean)
                            .join(' · ')}
                    </span>
                  </button>
                  {!obj.isFolder && isImageLike(obj) && (
                    <button
                      className="shrink-0 rounded-lg p-2 text-accent hover:bg-bg-secondary disabled:opacity-50"
                      onClick={() => void download(obj)}
                      disabled={downloadingHandle !== null}
                      aria-label={t('ptp.download')}
                      title={
                        downloadingHandle === obj.handle && progressPct[obj.handle] !== undefined
                          ? `${progressPct[obj.handle]}%`
                          : undefined
                      }
                    >
                      {downloadingHandle === obj.handle ? (
                        progressPct[obj.handle] !== undefined && progressPct[obj.handle] > 0 ? (
                          <span className="w-[17px] text-center text-[10px] font-semibold tabular-nums">
                            {progressPct[obj.handle]}%
                          </span>
                        ) : (
                          <Loader2 size={17} className="animate-spin" />
                        )
                      ) : (
                        <Download size={17} />
                      )}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
