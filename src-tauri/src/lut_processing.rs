use crate::android_integration::is_android_content_uri;
#[cfg(target_os = "android")]
use crate::android_integration::{
    get_android_cached_lut_path, read_android_content_uri, resolve_android_content_uri_name,
};
use anyhow::anyhow;
use image::{DynamicImage, GenericImageView, Rgb, Rgb32FImage};
use serde::{Deserialize, Serialize};
use std::fs::{File, copy, create_dir_all, read_dir};
use std::io::{BufRead, BufReader, Cursor};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::{Engine as _, engine::general_purpose};
use mozjpeg_rs::{Encoder, Preset};
use tauri::{AppHandle, Manager, State};

use crate::AppState;
use crate::cache_utils::calculate_transform_hash;
use crate::image_processing::{
    RenderRequest, get_all_adjustments_from_json, mark_baseline_exposure,
    process_and_get_dynamic_image, resolve_render_options_from_handle,
};

#[derive(Debug, Clone)]
pub struct Lut {
    pub size: u32,
    pub data: Vec<f32>,
    /// LUT 查找域（DOMAIN_MIN/DOMAIN_MAX）。非单位域的 LUT 在解析完成后会被
    /// 归一化重采样到 [0,1]（`normalize_lut_domain`），GPU 管线始终按单位域采样。
    pub domain_min: [f32; 3],
    pub domain_max: [f32; 3],
}

/// 契约解析的探测窗口（与旧启发式的 12 行一致）。
const LOOK_CONTRACT_PROBE_LINES: usize = 12;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LutEntry {
    pub name: String,
    pub path: String,
    pub is_built_in: bool,
    pub is_scene_referred: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LutPreviewRequest {
    pub path: String,
    #[serde(default)]
    pub is_scene_referred: bool,
}

/// Log-encoded LUTs (F-Log2 / V-Log) take a scene-referred input, so they run before tone mapping.
/// Display-referred LUTs declare `Gamma: sRGB to sRGB` and must run after tone mapping instead.
///
/// 判定已从单一启发式升级为结构化契约解析（对齐 RawLab 的 look contract）：
/// 优先读取 cube 头部的 `#Gamma: <in> to <out>` 声明，按输入侧 transfer 是否为
/// 显示域（sRGB / BT.709 / Rec.709 / display）判定；无 Gamma 声明时保持旧默认
/// （scene-referred），与全部内置 LUT 的历史行为一致。
#[derive(Debug, Clone, PartialEq)]
pub struct LutColorContract {
    pub gamma_in: Option<String>,
    pub gamma_out: Option<String>,
    pub gamut_in: Option<String>,
    pub gamut_out: Option<String>,
}

/// 从 cube 头部注释解析 `#Gamma: A to B` / `#Gamut: A to B` 色彩契约。
/// 与 RawLab 的 look 契约格式一致：键名不区分大小写、值内空格不敏感。
/// 只扫描文件头部 `LOOK_CONTRACT_PROBE_LINES` 行（与旧行为窗口一致）。
pub fn parse_lut_color_contract(path: &Path) -> LutColorContract {
    let mut contract = LutColorContract {
        gamma_in: None,
        gamma_out: None,
        gamut_in: None,
        gamut_out: None,
    };
    let Ok(file) = File::open(path) else {
        return contract;
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    for _ in 0..LOOK_CONTRACT_PROBE_LINES {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
        let trimmed = line.trim();
        if !trimmed.starts_with('#') {
            continue;
        }
        // 归一化 "#Gamma: F-Log2 to PROVIA" -> ("gamma", "f-log2 to provia")。
        let normalized = trimmed.trim_start_matches('#').trim();
        let Some((key, value)) = normalized.split_once(':') else {
            continue;
        };
        let key = key.trim().to_lowercase();
        let value = value
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        // 契约值为 "<in> to <out>"；"to" 大小写不敏感。
        let Some(split_at) = value.rfind(" to ") else {
            continue;
        };
        let (input, output) = (
            value[..split_at].trim().to_string(),
            value[split_at + 4..].trim().to_string(),
        );
        match key.as_str() {
            "gamma" => {
                contract.gamma_in = Some(input);
                contract.gamma_out = Some(output);
            }
            "gamut" => {
                contract.gamut_in = Some(input);
                contract.gamut_out = Some(output);
            }
            _ => {}
        }
    }
    contract
}

/// 显示域（display-referred）输入 transfer 关键词：sRGB、BT.709/Rec.709 与
/// 通用 display 标注。gamma 2.2/2.4（无色域标注的显示曲线）同样视为显示域。
fn is_display_referred_transfer(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("srgb")
        || n.contains("709")
        || n.contains("display")
        || n.contains("gamma 2.2")
        || n.contains("gamma 2.4")
        || n.contains("g2.2")
        || n.contains("g2.4")
        || n.contains("g22")
        || n.contains("g24")
}

/// 契约缺失或输入 transfer 无法识别时，保持旧行为：按 scene-referred 处理。
pub fn contract_is_scene_referred(contract: &LutColorContract) -> bool {
    match &contract.gamma_in {
        Some(gamma_in) => !is_display_referred_transfer(gamma_in),
        None => true,
    }
}

/// 供渲染器决定 LUT 应用阶段的入口：scene-referred 在 tone mapping 前采样。
pub fn detect_lut_is_scene_referred(path: &Path) -> bool {
    contract_is_scene_referred(&parse_lut_color_contract(path))
}

#[derive(Serialize)]
pub struct LutParseResult {
    pub size: u32,
}

#[derive(Serialize)]
pub struct LutPreview {
    pub path: String,
    pub thumb: Option<String>,
}

fn strip_verbatim(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s).to_string())
}

/// 构建期生成的内置 LUT 文件名清单（见 build.rs）。
/// Android 上 APK assets 无法枚举，运行时据此物化资源。
#[cfg(target_os = "android")]
static FILM_LUT_MANIFEST: &str = include_str!(concat!(env!("OUT_DIR"), "/film_luts_manifest.txt"));
#[cfg(target_os = "android")]
static MASTER_LUT_MANIFEST: &str =
    include_str!(concat!(env!("OUT_DIR"), "/master_luts_manifest.txt"));

/// Android：把 APK assets 内的内置 LUT 物化到应用数据目录（`resources/<subdir>`）。
/// bundle.resources 没有真实文件系统路径（std::fs 不可读，与 lensfun_db 走内嵌
/// 数据同因），物化后 list/preview/加载/删除保护全部复用既有文件链路。
/// 逐文件跳过已存在的，首次调用复制一次，后续调用仅做存在性检查。
#[cfg(target_os = "android")]
fn ensure_bundled_luts_materialized(
    data_dir: &Path,
    subdir: &str,
    manifest: &str,
) -> Option<PathBuf> {
    let target = data_dir.join("resources").join(subdir);
    create_dir_all(&target).ok()?;

    for name in manifest.lines().filter(|l| !l.trim().is_empty()) {
        let dest = target.join(name);
        if dest.exists() {
            // 上次写入若中断可能留下空文件，会导致后续 LUT 解析失败、画面异常。
            if let Ok(meta) = std::fs::metadata(&dest)
                && meta.len() > 0
            {
                continue;
            }
            let _ = std::fs::remove_file(&dest);
        }
        let asset_rel_path = format!("resources/{}/{}", subdir, name);
        if let Ok(bytes) = crate::android_integration::read_android_apk_asset(&asset_rel_path) {
            if !bytes.is_empty() {
                // 单个文件失败不阻断其余 LUT 的物化。
                let _ = std::fs::write(&dest, &bytes);
            }
        }
    }
    Some(target)
}

fn film_luts_dir(app_handle: &AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "android")]
    {
        let data_dir = app_handle.path().app_data_dir().ok()?;
        ensure_bundled_luts_materialized(&data_dir, "film_luts", FILM_LUT_MANIFEST)
    }
    #[cfg(not(target_os = "android"))]
    {
        app_handle
            .path()
            .resolve("resources/film_luts", tauri::path::BaseDirectory::Resource)
            .ok()
            .map(|p| strip_verbatim(&p))
    }
}

/// 大师配方专属 LUT 目录。与胶片 LUT 分离，避免混入胶片配方列表。
fn master_luts_dir(app_handle: &AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "android")]
    {
        let data_dir = app_handle.path().app_data_dir().ok()?;
        ensure_bundled_luts_materialized(&data_dir, "master_luts", MASTER_LUT_MANIFEST)
    }
    #[cfg(not(target_os = "android"))]
    {
        app_handle
            .path()
            .resolve(
                "resources/master_luts",
                tauri::path::BaseDirectory::Resource,
            )
            .ok()
            .map(|p| strip_verbatim(&p))
    }
}

/// 大师配方 LUT 列表（`resources/master_luts`，全部为内置只读资源）。
#[tauri::command]
pub fn list_master_luts(app_handle: AppHandle) -> Result<Vec<LutEntry>, String> {
    if let Some(master_dir) = master_luts_dir(&app_handle) {
        return list_luts_in_dir(&master_dir, true).map_err(|e| e.to_string());
    }
    Ok(Vec::new())
}

pub fn get_luts_dir(app_data_dir: &Path) -> anyhow::Result<PathBuf> {
    let luts_dir = app_data_dir.join("luts");
    if !luts_dir.exists() {
        create_dir_all(&luts_dir)?;
    }
    Ok(luts_dir)
}

pub fn list_luts_in_dir(dir: &Path, is_built_in: bool) -> anyhow::Result<Vec<LutEntry>> {
    let mut entries: Vec<LutEntry> = Vec::new();
    if !dir.exists() {
        return Ok(entries);
    }
    for entry in read_dir(dir)? {
        let path = entry?.path();
        let extension = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();

        let is_supported = matches!(
            extension.as_str(),
            "cube" | "vlt" | "3dl" | "png" | "jpg" | "jpeg" | "tiff"
        );

        if is_supported {
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("LUT")
                .to_string();

            entries.push(LutEntry {
                name,
                path: strip_verbatim(&path).to_string_lossy().into_owned(),
                is_built_in,
                is_scene_referred: detect_lut_is_scene_referred(&path),
            });
        }
    }
    entries.sort_by_key(|a| a.name.to_lowercase());
    Ok(entries)
}

fn unique_lut_destination(dir: &Path, stem: &str, extension: &str) -> PathBuf {
    let mut candidate = dir.join(format!("{}.{}", stem, extension));
    let mut suffix = 1;
    while candidate.exists() && suffix < 1000 {
        candidate = dir.join(format!("{} ({}).{}", stem, suffix, extension));
        suffix += 1;
    }
    candidate
}

pub fn import_luts_to_dir(dir: &Path, source_paths: &[String]) -> anyhow::Result<Vec<LutEntry>> {
    for source in source_paths {
        if let Err(error) = parse_lut_file(source) {
            log::warn!("Skipping invalid LUT '{}': {}", source, error);
            continue;
        }

        #[cfg(target_os = "android")]
        if is_android_content_uri(source) {
            if let Err(error) = import_android_lut(source) {
                log::error!("Failed to import LUT from '{}': {}", source, error);
            }
            continue;
        }

        let source_path = Path::new(source);
        let stem = source_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("LUT");
        let extension = source_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("cube")
            .to_lowercase();
        let destination = unique_lut_destination(dir, stem, &extension);
        if let Err(error) = copy(source_path, &destination) {
            log::error!("Failed to copy LUT '{}': {}", source, error);
        }
    }
    list_luts_in_dir(dir, false)
}

#[cfg(target_os = "android")]
fn import_android_lut(source: &str) -> anyhow::Result<()> {
    let resolved_name = resolve_android_content_uri_name(source)
        .map_err(|e| anyhow!("Failed to resolve content URI: {}", e))?;
    let stem = Path::new(&resolved_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("LUT")
        .to_string();
    let extension = Path::new(&resolved_name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("cube")
        .to_lowercase();
    let bytes = read_android_content_uri(source)
        .map_err(|e| anyhow!("Failed to read content URI: {}", e))?;

    let cache_path = get_android_cached_lut_path(source, &extension)?;
    let cache_dir = cache_path
        .parent()
        .ok_or_else(|| anyhow!("Invalid cache path"))?
        .to_path_buf();
    let destination = unique_lut_destination(&cache_dir, &stem, &extension);
    std::fs::write(&destination, &bytes)?;
    Ok(())
}

/// Panasonic VLT（Varicam LUT）的固定分段格点：格点 i（0..16）对应 12bit 码值
/// i≤15 ? i*256 : 3840+(i-15)*255，前 15 格每格 256 码值、末格 255 码值。
/// 与 RawLab `vltCoordinate` 的坐标映射互逆，网格尺寸恒为 17³。
const VLT_GRID_SIZE: u32 = 17;

/// 判定文件是否为 Panasonic VLT：`.vlt` 扩展名（与 RawLab detectFormat 一致）。
fn is_vlt_path(path_str: &str) -> bool {
    Path::new(path_str)
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| e.eq_ignore_ascii_case("vlt"))
        .unwrap_or(false)
}

fn parse_cube(reader: impl BufRead, is_vlt: bool) -> anyhow::Result<Lut> {
    let mut size: Option<u32> = None;
    let mut data: Vec<f32> = Vec::new();
    let mut domain_min = [0.0f32; 3];
    let mut domain_max = [1.0f32; 3];
    let mut vlt_header_seen = false;
    let mut vlt_source_seen = false;
    let mut line_num = 0;

    for line in reader.lines() {
        line_num += 1;
        let line = line?;
        let trimmed = line.trim();

        if trimmed.is_empty() {
            continue;
        }

        if trimmed.starts_with('#') {
            // VLT 双头标记（RawLab 同款校验）：缺任一即为非法 .vlt 文件。
            let lower = trimmed.to_lowercase();
            if lower == "# panasonic vlt file version 1.0" {
                vlt_header_seen = true;
            }
            if trimmed.len() >= 19
                && trimmed.starts_with("# source vlt file \"")
                && trimmed.ends_with('"')
            {
                vlt_source_seen = true;
            }
            continue;
        }

        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        if parts.is_empty() {
            continue;
        }

        match parts[0].to_uppercase().as_str() {
            "TITLE" => continue,

            "DOMAIN_MIN" | "DOMAIN_MAX" => {
                // .vlt 禁止 DOMAIN 行（RawLab 同款）；cube 解析查找域，
                // 任一数值非法时保持该轴默认值，不让整个 LUT 失效。
                if is_vlt {
                    return Err(anyhow!(
                        "DOMAIN line is not allowed in a .vlt file (line {})",
                        line_num
                    ));
                }
                if parts.len() >= 4
                    && let Ok(values) = parts[1..4]
                        .iter()
                        .map(|v| v.parse::<f32>())
                        .collect::<Result<Vec<_>, _>>()
                    && let Ok(domain) = <[f32; 3]>::try_from(values)
                {
                    if parts[0].eq_ignore_ascii_case("DOMAIN_MIN") {
                        domain_min = domain;
                    } else {
                        domain_max = domain;
                    }
                }
                continue;
            }

            "LUT_3D_SIZE" => {
                if parts.len() < 2 {
                    return Err(anyhow!(
                        "Malformed LUT_3D_SIZE on line {}: '{}'",
                        line_num,
                        line
                    ));
                }
                size = Some(parts[1].parse().map_err(|e| {
                    anyhow!(
                        "Failed to parse LUT_3D_SIZE on line {}: '{}'. Error: {}",
                        line_num,
                        line,
                        e
                    )
                })?);
            }
            _ => {
                if size.is_some() {
                    if parts.len() < 3 {
                        return Err(anyhow!(
                            "Invalid data line on line {}: '{}'. Expected 3 float values, found {}",
                            line_num,
                            line,
                            parts.len()
                        ));
                    }
                    // .cube 格式允许一行写入多个 RGB 三元组：内置大师 LUT 就是
                    // 每个 z 切片用 33 行、每行 33 个像素（99 个数）。若只取前三个，
                    // 三元组数量只有 1/33，会触发下方 size mismatch 报错，整份 LUT
                    // 解析失败——这正是“应用大师配方后画面异常/全黑”的根因。
                    if !parts.len().is_multiple_of(3) {
                        return Err(anyhow!(
                            "Invalid data line on line {}: '{}'. Expected RGB triplets, found {} values",
                            line_num,
                            line,
                            parts.len()
                        ));
                    }
                    for chunk in parts.chunks(3) {
                        let mut rgb = [0.0f32; 3];
                        for (idx, raw) in chunk.iter().enumerate() {
                            let value: f32 = raw.parse().map_err(|e| {
                                anyhow!(
                                    "Failed to parse channel value on line {}: '{}'. Error: {}",
                                    line_num,
                                    line,
                                    e
                                )
                            })?;
                            if is_vlt {
                                // VLT 数据为 12bit 码值整数（0..4095），解析后归一化。
                                if !value.is_finite()
                                    || value < 0.0
                                    || value > 4095.0
                                    || value.fract() != 0.0
                                {
                                    return Err(anyhow!(
                                        "Invalid VLT code value {} on line {}: '{}' (expected integer 0..4095)",
                                        value,
                                        line_num,
                                        line
                                    ));
                                }
                                rgb[idx] = value / 4095.0;
                            } else {
                                rgb[idx] = value;
                            }
                        }
                        data.extend_from_slice(&rgb);
                    }
                }
            }
        }
    }

    let lut_size = size.ok_or(anyhow!("LUT_3D_SIZE not found in .cube file"))?;
    let expected_len = (lut_size * lut_size * lut_size * 3) as usize;
    if data.len() != expected_len {
        return Err(anyhow!(
            "LUT data size mismatch. Expected {} float values (for size {}), but found {}. The file may be corrupt or incomplete.",
            expected_len,
            lut_size,
            data.len()
        ));
    }

    if is_vlt {
        if !vlt_header_seen || !vlt_source_seen {
            return Err(anyhow!(
                "Invalid .vlt file: missing '# panasonic vlt file version 1.0' or '# source vlt file' header"
            ));
        }
        if lut_size != VLT_GRID_SIZE {
            return Err(anyhow!(
                "Invalid .vlt file: LUT_3D_SIZE must be {}, found {}",
                VLT_GRID_SIZE,
                lut_size
            ));
        }
    }

    let lut = Lut {
        size: lut_size,
        data,
        domain_min,
        domain_max,
    };
    if is_vlt {
        // VLT 非均匀格点（码值空间）在解析层展开为均匀 [0,1] 网格，
        // GPU shader 零改动即可正确采样（对齐 RawLab vltCoordinate 语义）。
        Ok(normalize_vlt_grid(lut))
    } else {
        Ok(lut)
    }
}

/// VLT 的归一化输入坐标：格点 i 对应 12bit 码值（i≤15 每格 256，
/// 末格 255），除以 4095。与 RawLab vltCoordinate 互逆。
fn vlt_grid_input(i: usize) -> f32 {
    let code = if i <= 15 {
        (i * 256) as f32
    } else {
        (3840 + (i - 15) * 255) as f32
    };
    code / 4095.0
}

/// 把 VLT 非均匀格点网格重采样为均匀 [0,1] 网格。
///
/// VLT 网格点 i 在输入空间的位置是 x_i = vlt_grid_input(i)（非均匀）。
/// shader 按 uv∈[0,1] 等距采样，因此新网格点 j 存原网格在输入
/// j/(N-1) 处的（线性插值）值。与 `normalize_lut_domain` 同为三轴
/// separable 1D 重采样，但位置映射按 VLT 码值序列分段查找。
fn normalize_vlt_grid(mut lut: Lut) -> Lut {
    let n = lut.size as usize;
    let xs: Vec<f32> = (0..n).map(vlt_grid_input).collect();
    // y -> 原索引位置：在非均匀 xs 序列中分段线性查找。
    let positions: Vec<f32> = (0..n)
        .map(|j| {
            let y = j as f32 / (n - 1) as f32;
            let y = y.clamp(xs[0], xs[n - 1]);
            let mut k = 0usize;
            while k + 2 < n && xs[k + 1] < y {
                k += 1;
            }
            let span = xs[k + 1] - xs[k];
            k as f32 + if span > 0.0 { (y - xs[k]) / span } else { 0.0 }
        })
        .collect();

    let strides = [1usize, n, n * n];
    let mut src = std::mem::take(&mut lut.data);
    let mut dst = vec![0.0f32; src.len()];

    for axis in 0..3usize {
        let stride = strides[axis];
        let cross_stride = 3 * stride;
        let others: Vec<usize> = (0..3).filter(|d| *d != axis).collect();
        for v in 0..n {
            for u in 0..n {
                let mut coord = [0usize; 3];
                coord[others[0]] = u;
                coord[others[1]] = v;
                let base = (coord[2] * n * n + coord[1] * n + coord[0]) * 3;
                for j in 0..n {
                    let pos = positions[j];
                    let i0 = pos.floor() as usize;
                    let i1 = (i0 + 1).min(n - 1);
                    let t = pos - i0 as f32;
                    for c in 0..3usize {
                        let a = src[base + i0 * cross_stride + c];
                        let b = src[base + i1 * cross_stride + c];
                        dst[base + j * cross_stride + c] = a + (b - a) * t;
                    }
                }
            }
        }
        std::mem::swap(&mut src, &mut dst);
    }

    lut.data = src;
    lut.domain_min = [0.0; 3];
    lut.domain_max = [1.0; 3];
    lut
}

/// 把非单位查找域 [low, high] 的 LUT 重采样到单位域 [0,1]。
///
/// GPU shader 固定按 uv∈[0,1] 等距采样（假定网格点 i 对应输入 i/(N-1)）。
/// 对 DOMAIN_MIN/MAX 非 [0,1] 的外部 LUT，正确的查询坐标应为 `(x-low)/span`；
/// 这里将该坐标变换一次性烘焙进网格数据：新网格点 j 存原网格在
/// `(j/(N-1) - low) / span * (N-1)` 处的（线性插值）值，渲染路径零改动。
///
/// 两个网格都是轴对齐等距网格，因此可分解为 R/G/B 三轴独立的 1D 重采样。
fn normalize_lut_domain(mut lut: Lut) -> Lut {
    let unit_min = |v: &[f32; 3]| v[0] == 0.0 && v[1] == 0.0 && v[2] == 0.0;
    let unit_max = |v: &[f32; 3]| v[0] == 1.0 && v[1] == 1.0 && v[2] == 1.0;
    if (unit_min(&lut.domain_min) && unit_max(&lut.domain_max)) || lut.size < 2 {
        return lut;
    }

    let n = lut.size as usize;
    let spans = [
        lut.domain_max[0] - lut.domain_min[0],
        lut.domain_max[1] - lut.domain_min[1],
        lut.domain_max[2] - lut.domain_min[2],
    ];
    // 退化域（span<=0 或非有限值）无法映射，保持原样交由 shader clamp。
    if spans.iter().any(|s| !s.is_finite() || *s <= 0.0) {
        return lut;
    }

    // .cube 数据布局：index = (b*N*N + g*N + r)，r 轴最快。
    // 沿某轴的“线”= 其余两轴固定的网格序列。逐枚举其余两维坐标并计算
    // 线首的浮点偏移，避免跨轴 base 步进不均导致的索引错误。
    let strides = [1usize, n, n * n];
    let mut src = std::mem::take(&mut lut.data);
    let mut dst = vec![0.0f32; src.len()];

    for axis in 0..3usize {
        let (low, span) = (lut.domain_min[axis], spans[axis]);
        let stride = strides[axis];
        let cross_stride = 3 * stride; // 同一条线内相邻网格点的浮点偏移
        // 沿轴提前算好全部目标位置（输入 0..1 均匀网格 -> 原索引）。
        let positions: Vec<f32> = (0..n)
            .map(|j| {
                let x = j as f32 / (n - 1) as f32;
                ((x - low) / span) * (n - 1) as f32
            })
            .collect();
        let others: Vec<usize> = (0..3).filter(|d| *d != axis).collect();
        for v in 0..n {
            for u in 0..n {
                let mut coord = [0usize; 3];
                coord[others[0]] = u;
                coord[others[1]] = v;
                let base = (coord[2] * n * n + coord[1] * n + coord[0]) * 3;
                for j in 0..n {
                    let pos = positions[j].clamp(0.0, (n - 1) as f32);
                    let i0 = pos.floor() as usize;
                    let i1 = (i0 + 1).min(n - 1);
                    let t = pos - i0 as f32;
                    for c in 0..3usize {
                        let a = src[base + i0 * cross_stride + c];
                        let b = src[base + i1 * cross_stride + c];
                        dst[base + j * cross_stride + c] = a + (b - a) * t;
                    }
                }
            }
        }
        std::mem::swap(&mut src, &mut dst);
    }

    lut.data = src;
    lut.domain_min = [0.0; 3];
    lut.domain_max = [1.0; 3];
    lut
}

/// 解析后的统一出口：保证进入 GPU 管线的 LUT 查找域恒为单位域。
fn finalize_lut(lut: Lut) -> Lut {
    normalize_lut_domain(lut)
}

fn parse_3dl(reader: impl BufRead) -> anyhow::Result<Lut> {
    let mut data: Vec<f32> = Vec::new();

    for line in reader.lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        if parts.len() == 3 {
            let r: f32 = parts[0].parse()?;
            let g: f32 = parts[1].parse()?;
            let b: f32 = parts[2].parse()?;
            data.push(r);
            data.push(g);
            data.push(b);
        }
    }

    let total_values = data.len();
    if total_values == 0 {
        return Err(anyhow!("No data found in 3DL file"));
    }
    let num_entries = total_values / 3;
    let size = (num_entries as f64).cbrt().round() as u32;

    if size * size * size != num_entries as u32 {
        return Err(anyhow!(
            "Invalid 3DL LUT data size: the number of entries ({}) is not a perfect cube.",
            num_entries
        ));
    }

    Ok(Lut {
        size,
        data,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
    })
}

fn parse_hald(image: DynamicImage) -> anyhow::Result<Lut> {
    let (width, height) = image.dimensions();
    if width != height {
        return Err(anyhow!(
            "HALD image must be square, but dimensions are {}x{}",
            width,
            height
        ));
    }

    let total_pixels = width * height;
    let size = (total_pixels as f64).cbrt().round() as u32;

    if size * size * size != total_pixels {
        return Err(anyhow!(
            "Invalid HALD image dimensions: total pixels ({}) is not a perfect cube.",
            total_pixels
        ));
    }

    let mut data = Vec::with_capacity((total_pixels * 3) as usize);
    let rgb_image = image.to_rgb8();

    for pixel in rgb_image.pixels() {
        data.push(pixel[0] as f32 / 255.0);
        data.push(pixel[1] as f32 / 255.0);
        data.push(pixel[2] as f32 / 255.0);
    }

    Ok(Lut {
        size,
        data,
        domain_min: [0.0; 3],
        domain_max: [1.0; 3],
    })
}

pub fn parse_lut_file(path_str: &str) -> anyhow::Result<Lut> {
    let normalized_path_str = path_str.strip_prefix(r"\\?\").unwrap_or(path_str);

    if normalized_path_str.starts_with(r"\\") || normalized_path_str.starts_with("//") {
        return Err(anyhow!("Network paths (UNC) are not allowed for LUTs"));
    }

    if path_str.contains("..") {
        return Err(anyhow!("Directory traversal (..) is not allowed"));
    }

    let path = std::path::Path::new(path_str);
    if let Some(std::path::Component::Prefix(prefix)) = path.components().next() {
        match prefix.kind() {
            std::path::Prefix::UNC(_, _)
            | std::path::Prefix::VerbatimUNC(_, _)
            | std::path::Prefix::DeviceNS(_) => {
                return Err(anyhow!("Device/UNC prefix paths are not allowed"));
            }
            _ => {}
        }
    }

    let (extension, bytes): (String, Option<Vec<u8>>) =
        if cfg!(target_os = "android") && is_android_content_uri(path_str) {
            #[cfg(target_os = "android")]
            {
                let resolved_name = resolve_android_content_uri_name(path_str)
                    .unwrap_or_else(|_| path_str.to_string());
                let ext = Path::new(&resolved_name)
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("cube")
                    .to_lowercase();
                let uri_bytes = read_android_content_uri(path_str).map_err(|e| anyhow!("{}", e))?;
                (ext, Some(uri_bytes))
            }
            #[cfg(not(target_os = "android"))]
            {
                (String::new(), None)
            }
        } else {
            let ext = Path::new(path_str)
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_lowercase();
            (ext, None)
        };

    let lut = match extension.as_str() {
        "cube" | "vlt" => {
            let is_vlt = extension == "vlt";
            if let Some(b) = bytes {
                parse_cube(BufReader::new(Cursor::new(b)), is_vlt)
            } else {
                let file = File::open(path_str)?;
                parse_cube(BufReader::new(file), is_vlt)
            }
        }
        "3dl" => {
            if let Some(b) = bytes {
                parse_3dl(BufReader::new(Cursor::new(b)))
            } else {
                let file = File::open(path_str)?;
                parse_3dl(BufReader::new(file))
            }
        }
        "png" | "jpg" | "jpeg" | "tiff" => {
            let img = if let Some(b) = bytes {
                image::load_from_memory(&b)?
            } else {
                image::open(path_str)?
            };
            parse_hald(img)
        }
        _ => Err(anyhow!("Unsupported LUT file format: {}", extension)),
    }?;

    // 非 [0,1] 查找域的外部 LUT 在此归一化，GPU 管线恒按单位域采样。
    Ok(finalize_lut(lut))
}

pub fn generate_identity_lut_image(size: u32) -> DynamicImage {
    let width = size;
    let height = size * size;
    let mut img = Rgb32FImage::new(width, height);

    for z in 0..size {
        for y in 0..size {
            for x in 0..size {
                let r = x as f32 / (size - 1) as f32;
                let g = y as f32 / (size - 1) as f32;
                let b = z as f32 / (size - 1) as f32;

                img.put_pixel(x, z * size + y, Rgb([r, g, b]));
            }
        }
    }

    DynamicImage::ImageRgb32F(img)
}

pub fn convert_image_to_cube_lut(image: &DynamicImage, size: u32) -> Result<Vec<u8>, String> {
    let f32_image = image.to_rgb32f();
    let mut out = String::new();

    out.push_str(&format!("LUT_3D_SIZE {}\n", size));
    out.push_str("DOMAIN_MIN 0.0 0.0 0.0\n");
    out.push_str("DOMAIN_MAX 1.0 1.0 1.0\n");

    for z in 0..size {
        for y in 0..size {
            for x in 0..size {
                let pixel = f32_image.get_pixel(x, z * size + y);
                out.push_str(&format!(
                    "{:.6} {:.6} {:.6}\n",
                    pixel[0].clamp(0.0, 1.0),
                    pixel[1].clamp(0.0, 1.0),
                    pixel[2].clamp(0.0, 1.0)
                ));
            }
        }
    }

    Ok(out.into_bytes())
}

pub fn get_or_load_lut(state: &State<AppState>, path: &str) -> Result<Arc<Lut>, String> {
    let mut cache = state.lut_cache.lock().unwrap();
    if let Some(lut) = cache.get(path) {
        return Ok(lut.clone());
    }

    let lut = parse_lut_file(path).map_err(|e| {
        // 解析失败必须留痕：渲染侧会静默降级（不应用 LUT），无日志则极难定位
        // “应用大师配方后画面异常”一类问题（损坏/不完整/被安全策略拦截的文件）。
        log::error!("Failed to load LUT '{}': {}", path, e);
        e.to_string()
    })?;
    let arc_lut = Arc::new(lut);
    cache.insert(path.to_string(), arc_lut.clone());
    Ok(arc_lut)
}

#[tauri::command]
pub fn list_luts(app_handle: AppHandle) -> Result<Vec<LutEntry>, String> {
    let mut all_luts = Vec::new();

    if let Some(resource_path) = film_luts_dir(&app_handle)
        && let Ok(built_in) = list_luts_in_dir(&resource_path, true)
    {
        all_luts.extend(built_in);
    }

    let data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    let luts_dir = get_luts_dir(&data_dir).map_err(|e| e.to_string())?;

    #[cfg(target_os = "android")]
    {
        if let Ok(user_luts) = list_luts_in_dir(&luts_dir, false) {
            all_luts.extend(user_luts);
        }
        if let Ok(cached) = list_luts_in_cache() {
            all_luts.extend(cached);
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        if let Ok(user_luts) = list_luts_in_dir(&luts_dir, false) {
            all_luts.extend(user_luts);
        }
    }

    Ok(all_luts)
}

#[cfg(target_os = "android")]
fn get_lut_cache_dir() -> anyhow::Result<PathBuf> {
    let cache_path = get_android_cached_lut_path("_", "tmp")?;
    cache_path
        .parent()
        .ok_or_else(|| anyhow!("Invalid cache path"))
        .map(|p| p.to_path_buf())
}

#[cfg(target_os = "android")]
fn list_luts_in_cache() -> anyhow::Result<Vec<LutEntry>> {
    let cache_dir = get_lut_cache_dir()?;

    if !cache_dir.exists() {
        return Ok(Vec::new());
    }

    let mut entries: Vec<LutEntry> = Vec::new();
    for entry in read_dir(&cache_dir)? {
        let path = entry?.path();
        let extension = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();

        let is_supported = matches!(
            extension.as_str(),
            "cube" | "vlt" | "3dl" | "png" | "jpg" | "jpeg" | "tiff"
        );

        if is_supported {
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("LUT")
                .to_string();
            entries.push(LutEntry {
                name,
                path: strip_verbatim(&path).to_string_lossy().into_owned(),
                is_built_in: false,
                is_scene_referred: detect_lut_is_scene_referred(&path),
            });
        }
    }
    entries.sort_by_key(|a| a.name.to_lowercase());
    Ok(entries)
}

#[tauri::command]
pub fn import_luts(
    app_handle: AppHandle,
    source_paths: Vec<String>,
) -> Result<Vec<LutEntry>, String> {
    let data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    let luts_dir = get_luts_dir(&data_dir).map_err(|e| e.to_string())?;
    import_luts_to_dir(&luts_dir, &source_paths).map_err(|e| e.to_string())?;

    list_luts(app_handle)
}

#[tauri::command]
pub fn remove_lut(app_handle: AppHandle, path: String) -> Result<Vec<LutEntry>, String> {
    let data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    let luts_dir = strip_verbatim(&get_luts_dir(&data_dir).map_err(|e| e.to_string())?);
    let target_path = strip_verbatim(Path::new(&path));

    if let Some(resource_path) = film_luts_dir(&app_handle)
        && target_path.starts_with(&resource_path)
    {
        return Err("Cannot delete built-in film emulations".to_string());
    }

    #[cfg(target_os = "android")]
    {
        let cache_dir = strip_verbatim(&get_lut_cache_dir().map_err(|e| e.to_string())?);
        if !target_path.starts_with(&luts_dir) && !target_path.starts_with(&cache_dir) {
            return Err(
                "Access denied: Cannot remove files outside the user LUT directory".to_string(),
            );
        }
    }
    #[cfg(not(target_os = "android"))]
    if !target_path.starts_with(&luts_dir) {
        return Err(
            "Access denied: Cannot remove files outside the user LUT directory".to_string(),
        );
    }

    if target_path.exists() {
        std::fs::remove_file(&target_path).map_err(|e| e.to_string())?;
    } else {
        return Err("LUT file not found".to_string());
    }

    list_luts(app_handle)
}

fn render_lut_swatch(
    context: &crate::image_processing::GpuContext,
    state: &State<AppState>,
    base_image: &DynamicImage,
    transform_hash: u64,
    adjustments: crate::image_processing::AllAdjustments,
    lut_path: &str,
) -> Option<String> {
    let lut = get_or_load_lut(state, lut_path).ok()?;
    let processed = process_and_get_dynamic_image(
        context,
        state,
        base_image,
        transform_hash,
        RenderRequest {
            adjustments,
            mask_bitmaps: &[],
            mask_cache_key: None,
            lut: Some(lut),
            roi: None,
        },
        "generate_lut_previews",
    )
    .ok()?;

    let rgb = processed.to_rgb8();
    let (width, height) = rgb.dimensions();
    let bytes = Encoder::new(Preset::BaselineFastest)
        .quality(80)
        .encode_rgb(&rgb.into_vec(), width, height)
        .ok()?;
    Some(format!(
        "data:image/jpeg;base64,{}",
        general_purpose::STANDARD.encode(&bytes)
    ))
}

#[tauri::command]
pub async fn generate_lut_previews(
    luts: Vec<LutPreviewRequest>,
    size: u32,
    app_handle: AppHandle,
) -> Result<Vec<LutPreview>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_handle.state::<AppState>();
        let context = crate::image_processing::get_or_init_gpu_context(&state, &app_handle)?;
        let loaded_image = state
            .original_image
            .lock()
            .unwrap()
            .clone()
            .ok_or("No original image loaded for LUT previews")?;
        let is_raw = loaded_image.is_raw;

        let base_json = serde_json::json!({});
        let (base_image, _scale, _offset) =
            crate::generate_transformed_preview(&state, &loaded_image, &base_json, size)?;

        let render = resolve_render_options_from_handle(&app_handle, is_raw);
        let transform_hash = calculate_transform_hash(&base_json);

        let previews = luts
            .into_iter()
            .map(|request| {
                let mut swatch_lut_json = serde_json::json!({
                    "lutPath": "preview",
                    "lutIntensity": 100,
                    "lutIsSceneReferred": request.is_scene_referred,
                    "sectionVisibility": { "effects": true }
                });
                mark_baseline_exposure(&mut swatch_lut_json);
                let swatch_adjustments = get_all_adjustments_from_json(
                    &swatch_lut_json,
                    is_raw,
                    loaded_image.as_shot,
                    render,
                );

                let thumb = render_lut_swatch(
                    &context,
                    &state,
                    &base_image,
                    transform_hash,
                    swatch_adjustments,
                    &request.path,
                );
                LutPreview {
                    path: request.path,
                    thumb,
                }
            })
            .collect();

        Ok(previews)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn load_and_parse_lut(path: String, state: State<AppState>) -> Result<LutParseResult, String> {
    let lut = parse_lut_file(&path).map_err(|e| e.to_string())?;
    let lut_size = lut.size;

    let mut cache = state.lut_cache.lock().unwrap();
    cache.insert(path, Arc::new(lut));

    Ok(LutParseResult { size: lut_size })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn parse_cube_accepts_multiple_triplets_per_line() {
        // 2x2x2 恒等 LUT，把每 4 个像素写在同一行，模拟内置大师 LUT 的排版。
        let mut body = String::from("LUT_3D_SIZE 2\n");
        for z in 0..2 {
            for y in 0..2 {
                let line: Vec<String> = (0..2)
                    .map(|x| format!("{} {} {}", x as f32, y as f32, z as f32))
                    .collect();
                body.push_str(&line.join(" "));
                body.push('\n');
            }
        }
        let lut =
            parse_cube(Cursor::new(body.into_bytes()), false).expect("多三元组单行必须能被解析");
        assert_eq!(lut.size, 2);
        assert_eq!(lut.data.len(), 2 * 2 * 2 * 3);
    }

    #[test]
    fn parse_cube_rejects_incomplete_triplet() {
        let body = "LUT_3D_SIZE 2\n0 0 0 1 0\n".to_string();
        assert!(parse_cube(Cursor::new(body.into_bytes()), false).is_err());
    }

    #[test]
    fn parses_all_bundled_master_luts() {
        // 回归保护：内置大师 LUT 采用“每行 33 个像素”的排版，必须全部可解析，
        // 否则应用大师配方时 LUT 会被静默跳过（历史上表现为画面异常/全黑）。
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/master_luts");
        let mut checked = 0usize;
        for entry in std::fs::read_dir(&dir).expect("master_luts 目录应存在") {
            let path = entry.expect("读取目录项失败").path();
            if path.extension().and_then(|e| e.to_str()) != Some("cube") {
                continue;
            }
            let lut = parse_lut_file(path.to_str().expect("路径应为 UTF-8"))
                .unwrap_or_else(|e| panic!("内置 LUT 解析失败 {:?}: {}", path, e));
            assert_eq!(lut.size, 33, "内置 LUT 尺寸应为 33³: {:?}", path);
            assert_eq!(
                lut.data.len(),
                33 * 33 * 33 * 3,
                "LUT 数据量不完整: {:?}",
                path
            );
            checked += 1;
        }
        assert_eq!(checked, 14, "内置大师 LUT 数量应为 14");
    }

    #[test]
    fn master_luts_match_film_lut_counterparts() {
        // 回归保护：大师配方入口（master_luts）与特效 LUT 列表入口（film_luts 中
        // 同名「大师·」副本）必须逐值一致。历史上 master_luts 写盘时轴序颠倒
        // （红最快，违反 .cube 规范的蓝最快），按规范解析渲染时红蓝轴错乱，
        // 两个入口同名 LUT 效果完全不同。
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
        let master_dir = root.join("master_luts");
        let film_dir = root.join("film_luts");
        let mut checked = 0usize;
        for entry in std::fs::read_dir(&master_dir).expect("master_luts 目录应存在") {
            let path = entry.expect("读取目录项失败").path();
            if path.extension().and_then(|e| e.to_str()) != Some("cube") {
                continue;
            }
            let file_name = path.file_name().expect("应有文件名").to_os_string();
            let film_path = film_dir.join(&file_name);
            let master = parse_lut_file(path.to_str().expect("路径应为 UTF-8"))
                .unwrap_or_else(|e| panic!("master LUT 解析失败 {:?}: {}", path, e));
            let film = parse_lut_file(film_path.to_str().expect("路径应为 UTF-8"))
                .unwrap_or_else(|e| panic!("film 副本缺失或解析失败 {:?}: {}", film_path, e));
            assert_eq!(master.size, film.size, "尺寸不一致: {:?}", file_name);
            assert_eq!(
                master.data.len(),
                film.data.len(),
                "数据量不一致: {:?}",
                file_name
            );
            let mut worst = 0.0f32;
            for (a, b) in master.data.iter().zip(film.data.iter()) {
                worst = worst.max((a - b).abs());
            }
            assert!(
                worst <= 1e-5,
                "同名 LUT 逐值不一致 ({:?}): 最大偏差 {}",
                file_name,
                worst
            );
            checked += 1;
        }
        assert_eq!(checked, 14, "参与一致性校验的大师 LUT 数量应为 14");
    }

    #[test]
    fn contract_parses_gamma_and_gamut_declarations() {
        // 对齐 RawLab look contract：#Gamma/#Gamut 声明需被结构化解析。
        let dir = std::env::temp_dir().join("anwuraw_lut_contract_test");
        std::fs::create_dir_all(&dir).expect("创建临时目录");
        let cases: [(&str, &str, [Option<&str>; 4], bool); 3] = [
            (
                "display",
                "# Gamma: sRGB to sRGB\n# Gamut: ITU-R BT.709 to ITU-R BT.709\nLUT_3D_SIZE 2\n",
                [
                    Some("srgb"),
                    Some("srgb"),
                    Some("itu-r bt.709"),
                    Some("itu-r bt.709"),
                ],
                false, // 显示域输入 -> display-referred
            ),
            (
                "flog2",
                "#Gamma:F-Log2 to PROVIA\n#Gamut:F-Gamut to ITU-R BT.709\nLUT_3D_SIZE 2\n",
                [
                    Some("f-log2"),
                    Some("provia"),
                    Some("f-gamut"),
                    Some("itu-r bt.709"),
                ],
                true, // Log 输入 -> scene-referred
            ),
            (
                "nocontract",
                "LUT_3D_SIZE 2\n",
                [None, None, None, None],
                true, // 无声明 -> 保持旧默认 scene-referred
            ),
        ];
        for (name, body, expected, scene) in cases {
            let path = dir.join(format!("{name}.cube"));
            std::fs::write(&path, body).expect("写入测试 LUT");
            let contract = parse_lut_color_contract(&path);
            assert_eq!(contract.gamma_in.as_deref(), expected[0], "{name} gamma_in");
            assert_eq!(
                contract.gamma_out.as_deref(),
                expected[1],
                "{name} gamma_out"
            );
            assert_eq!(contract.gamut_in.as_deref(), expected[2], "{name} gamut_in");
            assert_eq!(
                contract.gamut_out.as_deref(),
                expected[3],
                "{name} gamut_out"
            );
            assert_eq!(
                contract_is_scene_referred(&contract),
                scene,
                "{name} scene 判定"
            );
            assert_eq!(
                detect_lut_is_scene_referred(&path),
                scene,
                "{name} detect 入口判定"
            );
        }
    }

    /// 旧启发式（升级前行为）：头 12 行出现 "gamma:srgbto" 即 display。
    /// 用于回归验证新契约解析对全部内置 LUT 的判定与历史行为一致。
    fn legacy_heuristic_is_scene_referred(path: &Path) -> bool {
        let Ok(file) = File::open(path) else {
            return true;
        };
        let mut reader = BufReader::new(file);
        let mut line = String::new();
        for _ in 0..12 {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {}
                Err(_) => return true,
            }
            let trimmed = line.trim();
            if !trimmed.starts_with('#') {
                continue;
            }
            if trimmed
                .replace(' ', "")
                .to_lowercase()
                .contains("gamma:srgbto")
            {
                return false;
            }
        }
        true
    }

    #[test]
    fn builtin_luts_contract_matches_legacy_and_domain_is_unit() {
        // 回归保护：契约解析升级后，全部内置 LUT 的 scene/display 判定必须与
        // 旧启发式一致，且查找域为单位域（归一化路径不得改变渲染行为）。
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
        let mut checked = 0usize;
        for subdir in ["film_luts", "master_luts"] {
            let dir = root.join(subdir);
            for entry in std::fs::read_dir(&dir).expect("内置 LUT 目录应存在") {
                let path = entry.expect("读取目录项失败").path();
                if path.extension().and_then(|e| e.to_str()) != Some("cube") {
                    continue;
                }
                assert_eq!(
                    detect_lut_is_scene_referred(&path),
                    legacy_heuristic_is_scene_referred(&path),
                    "判定与旧启发式不一致: {:?}",
                    path
                );
                let lut = parse_lut_file(path.to_str().expect("路径应为 UTF-8"))
                    .unwrap_or_else(|e| panic!("内置 LUT 解析失败 {:?}: {}", path, e));
                assert_eq!(
                    lut.domain_min, [0.0; 3],
                    "内置 LUT DOMAIN_MIN 应为单位域: {:?}",
                    path
                );
                assert_eq!(
                    lut.domain_max, [1.0; 3],
                    "内置 LUT DOMAIN_MAX 应为单位域: {:?}",
                    path
                );
                checked += 1;
            }
        }
        assert_eq!(
            checked, 74,
            "内置 cube LUT 总数应为 74（60 film + 14 master）"
        );
    }

    /// 构造 N³ identity-over-domain LUT：网格点 i 的三通道值 = 输入值
    /// (low + i/(N-1)*span)，即域内恒等映射。数据布局与 .cube 规范一致。
    fn build_identity_over_domain(n: u32, low: f32, span: f32) -> Vec<f32> {
        let mut data = Vec::new();
        for b in 0..n {
            for g in 0..n {
                for r in 0..n {
                    for coord in [r, g, b] {
                        data.push(low + (coord as f32 / (n - 1) as f32) * span);
                    }
                }
            }
        }
        data
    }

    #[test]
    fn normalize_lut_domain_resamples_non_unit_domain() {
        // domain [0.5, 1.0]、域内恒等的 3³ LUT：归一化后 shader 以 uv 直接采样，
        // 采样点 x 应得到原 LUT 在 clamp((x-0.5)/0.5, 0, 1) 输入处的值。
        let lut = Lut {
            size: 3,
            data: build_identity_over_domain(3, 0.5, 0.5),
            domain_min: [0.5; 3],
            domain_max: [1.0; 3],
        };
        let normalized = normalize_lut_domain(lut);
        assert_eq!(normalized.domain_min, [0.0; 3]);
        assert_eq!(normalized.domain_max, [1.0; 3]);

        let sample = |x: u32, y: u32, z: u32, c: usize| -> f32 {
            let n = normalized.size as usize;
            normalized.data[(z as usize * n * n + y as usize * n + x as usize) * 3 + c]
        };
        // j=0: 输入 0 -> clamp 到域低端 0.5 -> 值 0.5；
        // j=1: 输入 0.5 -> 原索引 (0.5-0.5)/0.5*2 = 0 -> 原网格值 0.5（恒等 LUT：LUT(0.5)=0.5）；
        // j=2: 输入 1 -> 原索引 2 -> 值 1.0。
        for axis_idx in 0..3usize {
            assert!((sample(0, 0, 0, axis_idx) - 0.5).abs() < 1e-6, "低端 clamp");
            assert!((sample(1, 1, 1, axis_idx) - 0.5).abs() < 1e-6, "中点映射");
            assert!((sample(2, 2, 2, axis_idx) - 1.0).abs() < 1e-6, "高端 clamp");
        }
    }

    #[test]
    fn normalize_lut_domain_keeps_unit_domain_untouched() {
        let data = build_identity_over_domain(3, 0.0, 1.0);
        let original = data.clone();
        let lut = Lut {
            size: 3,
            data,
            domain_min: [0.0; 3],
            domain_max: [1.0; 3],
        };
        let normalized = normalize_lut_domain(lut);
        assert_eq!(normalized.data, original, "单位域 LUT 数据必须逐值不变");
    }

    #[test]
    fn normalize_lut_domain_maps_each_axis_independently() {
        // 仅 R 轴非单位域：R 采样点应被重映射，G/B 保持恒等。
        let n = 3u32;
        let mut data = Vec::new();
        for b in 0..n {
            for g in 0..n {
                for r in 0..n {
                    let rr = 0.5 + (r as f32 / 2.0) * 0.5; // R 域 [0.5, 1.0]
                    data.push(rr);
                    data.push(g as f32 / 2.0);
                    data.push(b as f32 / 2.0);
                }
            }
        }
        let lut = Lut {
            size: n,
            data,
            domain_min: [0.5, 0.0, 0.0],
            domain_max: [1.0, 1.0, 1.0],
        };
        let normalized = normalize_lut_domain(lut);
        let sample = |x: u32, y: u32, z: u32| -> (f32, f32, f32) {
            let nn = normalized.size as usize;
            let i = (z as usize * nn * nn + y as usize * nn + x as usize) * 3;
            (
                normalized.data[i],
                normalized.data[i + 1],
                normalized.data[i + 2],
            )
        };
        // uv=(0,0.5,1) 查询：R 通道取原 LUT 在 clamp((uv-0.5)/0.5) 处 = 0.5/1.0 端点；
        let (r0, g0, b0) = sample(0, 1, 2);
        assert!((r0 - 0.5).abs() < 1e-6, "R 低端 clamp，得到 {}", r0);
        assert!((g0 - 0.5).abs() < 1e-6);
        assert!((b0 - 1.0).abs() < 1e-6);
        let (r1, g1, b1) = sample(2, 1, 0);
        assert!((r1 - 1.0).abs() < 1e-6, "R 高端 clamp，得到 {}", r1);
        assert!((g1 - 0.5).abs() < 1e-6);
        assert!((b1 - 0.0).abs() < 1e-6);
    }

    /// 构造合法 .vlt 文件体：头双标记 + LUT_3D_SIZE 17 + 整数码值数据。
    /// `value_of(i)` 给出格点 i 的码值（恒等 LUT 时为格点自身码值）。
    fn build_vlt_body(value_of: impl Fn(usize) -> u32) -> String {
        let mut body = String::from(
            "# panasonic vlt file version 1.0\n# source vlt file \"unit-test.vlt\"\nLUT_3D_SIZE 17\n",
        );
        let n = 17usize;
        for b in 0..n {
            for g in 0..n {
                let mut line_values = Vec::new();
                for r in 0..n {
                    // .cube 规范 r 最快；每行写一个三元组，行序 (b,g,r)。
                    line_values.push(format!("{} {} {}", value_of(r), value_of(g), value_of(b)));
                }
                body.push_str(&line_values.join("\n"));
                body.push('\n');
            }
        }
        body
    }

    #[test]
    fn vlt_identity_grid_resampled_to_uniform() {
        // 恒等 VLT：格点 i 的码值 = 格点自身码值（12bit 线性）。归一化展开后
        // shader 以均匀 uv 采样应精确得到 uv 本身（码值线性 -> 分段插值精确）。
        let body = build_vlt_body(|i| {
            if i <= 15 {
                (i * 256) as u32
            } else {
                (3840 + (i - 15) * 255) as u32
            }
        });
        let lut = parse_cube(Cursor::new(body.into_bytes()), true).expect("合法 VLT 必须可解析");
        assert_eq!(lut.size, 17);
        assert_eq!(lut.domain_min, [0.0; 3]);
        assert_eq!(lut.domain_max, [1.0; 3]);

        let n = lut.size as usize;
        for idx in 0..n {
            let expected = idx as f32 / 16.0;
            // 沿 r 轴取样，三个通道各自验证。
            let i = (0 * n * n + 0 * n + idx) * 3;
            assert!((lut.data[i] - expected).abs() < 1e-6, "r 网格点 {}", idx);
            assert!((lut.data[i + 1] - 0.0).abs() < 1e-6);
            // b 轴端点与中点
        }
        let last = ((n - 1) * n * n + (n - 1) * n + (n - 1)) * 3;
        for c in 0..3 {
            assert!((lut.data[last + c] - 1.0).abs() < 1e-6, "高端点通道 {}", c);
        }
        // 分段边界（3840/4095 ≈ 0.93773）附近的非端点插值保持线性精确。
        let mid = ((15 * n * n + 15 * n + 15) * 3) as usize;
        let expected = 15.0f32 / 16.0;
        for c in 0..3 {
            assert!((lut.data[mid + c] - expected).abs() < 1e-6);
        }
    }

    #[test]
    fn vlt_rejects_missing_headers() {
        let valid_body = build_vlt_body(|i| if i <= 15 { (i * 256) as u32 } else { 4095 });
        // 去掉两行头标记后应被拒绝；同一内容带完整标记则可解析。
        let without_headers = valid_body.lines().skip(2).collect::<Vec<_>>().join("\n") + "\n";
        assert!(parse_cube(Cursor::new(without_headers.into_bytes()), true).is_err());
        assert!(parse_cube(Cursor::new(valid_body.into_bytes()), true).is_ok());
    }

    #[test]
    fn vlt_rejects_domain_lines() {
        let data_lines = build_vlt_body(|i| if i <= 15 { (i * 256) as u32 } else { 4095 })
            .lines()
            .skip(3)
            .collect::<Vec<_>>()
            .join("\n");
        let mut body = String::from(
            "# panasonic vlt file version 1.0\n# source vlt file \"x.vlt\"\nLUT_3D_SIZE 17\nDOMAIN_MIN 0 0 0\n",
        );
        body.push_str(&data_lines);
        body.push('\n');
        assert!(parse_cube(Cursor::new(body.into_bytes()), true).is_err());
    }

    #[test]
    fn vlt_rejects_non_integer_or_out_of_range_codes() {
        // 分量值 4096 超出 12bit 范围。
        let body = build_vlt_body(|_| 4096);
        assert!(parse_cube(Cursor::new(body.clone().into_bytes()), true).is_err());
        // 普通 cube 模式下同样的数据是合法的浮点值（行为不变）。
        assert!(parse_cube(Cursor::new(body.into_bytes()), false).is_ok());
    }
}
