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
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LutEntry {
    pub name: String,
    pub path: String,
    pub is_built_in: bool,
    pub is_scene_referred: bool,
    pub lut_log_type: LutLogType,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LutPreviewRequest {
    pub path: String,
    #[serde(default)]
    pub is_scene_referred: bool,
    #[serde(default)]
    pub lut_log_type: Option<LutLogType>,
}

/// LUT 的 log 输入族。仅 scene-referred LUT 有意义：渲染器把线性画面编码成
/// 对应 log 曲线后再采样 LUT。display-referred LUT 直接吃 sRGB 像素。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LutLogType {
    /// display-referred（头注释 `Gamma: sRGB to sRGB`），色调映射后应用。
    Display,
    /// Panasonic V-Log 输入（spektrafilm 系 LUT / 默认回退，保持历史行为）。
    VLog,
    /// Fujifilm F-Log2 输入（富士官方胶片模拟 LUT）。
    FLog2,
}

/// 检测 LUT 的挂载阶段与 log 输入族。读取头 12 行注释：
/// - `Gamma: sRGB to sRGB` → display-referred（色调映射后应用）；
/// - 注释含 `F-Log2`/`FLog2` → scene-referred + F-Log2 编码；
/// - 注释含 `V-Log`/`VLog` 或未标注 → scene-referred + V-Log 编码。
fn detect_lut_color_path(path: &Path) -> (bool, LutLogType) {
    let Ok(file) = File::open(path) else {
        return (true, LutLogType::VLog);
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    let mut inspected = 0;
    let mut scene_log: Option<LutLogType> = None;
    while inspected < 12 {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => return (true, scene_log.unwrap_or(LutLogType::VLog)),
        }
        inspected += 1;
        let trimmed = line.trim();
        if !trimmed.starts_with('#') {
            continue;
        }
        let compact = trimmed.replace(' ', "").to_lowercase();
        if compact.contains("gamma:srgbto") {
            return (false, LutLogType::Display);
        }
        if scene_log.is_none() {
            if compact.contains("f-log2") || compact.contains("flog2") {
                scene_log = Some(LutLogType::FLog2);
            } else if compact.contains("v-log") || compact.contains("vlog") {
                scene_log = Some(LutLogType::VLog);
            }
        }
    }
    (true, scene_log.unwrap_or(LutLogType::VLog))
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
            "cube" | "3dl" | "png" | "jpg" | "jpeg" | "tiff"
        );

        if is_supported {
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("LUT")
                .to_string();

            let (is_scene_referred, lut_log_type) = detect_lut_color_path(&path);
            entries.push(LutEntry {
                name,
                path: strip_verbatim(&path).to_string_lossy().into_owned(),
                is_built_in,
                is_scene_referred,
                lut_log_type,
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

fn parse_cube(reader: impl BufRead) -> anyhow::Result<Lut> {
    let mut size: Option<u32> = None;
    let mut data: Vec<f32> = Vec::new();
    let mut line_num = 0;

    for line in reader.lines() {
        line_num += 1;
        let line = line?;
        let trimmed = line.trim();

        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        if parts.is_empty() {
            continue;
        }

        match parts[0].to_uppercase().as_str() {
            "TITLE" | "DOMAIN_MIN" | "DOMAIN_MAX" => continue,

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
                        let r: f32 = chunk[0].parse().map_err(|e| {
                            anyhow!(
                                "Failed to parse R value on line {}: '{}'. Error: {}",
                                line_num,
                                line,
                                e
                            )
                        })?;
                        let g: f32 = chunk[1].parse().map_err(|e| {
                            anyhow!(
                                "Failed to parse G value on line {}: '{}'. Error: {}",
                                line_num,
                                line,
                                e
                            )
                        })?;
                        let b: f32 = chunk[2].parse().map_err(|e| {
                            anyhow!(
                                "Failed to parse B value on line {}: '{}'. Error: {}",
                                line_num,
                                line,
                                e
                            )
                        })?;
                        data.push(r);
                        data.push(g);
                        data.push(b);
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

    Ok(Lut {
        size: lut_size,
        data,
    })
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

    Ok(Lut { size, data })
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

    Ok(Lut { size, data })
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

    match extension.as_str() {
        "cube" => {
            if let Some(b) = bytes {
                parse_cube(BufReader::new(Cursor::new(b)))
            } else {
                let file = File::open(path_str)?;
                parse_cube(BufReader::new(file))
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
    }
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
            "cube" | "3dl" | "png" | "jpg" | "jpeg" | "tiff"
        );

        if is_supported {
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("LUT")
                .to_string();
            let (is_scene_referred, lut_log_type) = detect_lut_color_path(&path);
            entries.push(LutEntry {
                name,
                path: strip_verbatim(&path).to_string_lossy().into_owned(),
                is_built_in: false,
                is_scene_referred,
                lut_log_type,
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
                    "lutLogType": if request.is_scene_referred {
                        request.lut_log_type.unwrap_or(LutLogType::VLog)
                    } else {
                        LutLogType::Display
                    },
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
        let lut = parse_cube(Cursor::new(body.into_bytes())).expect("多三元组单行必须能被解析");
        assert_eq!(lut.size, 2);
        assert_eq!(lut.data.len(), 2 * 2 * 2 * 3);
    }

    #[test]
    fn parse_cube_rejects_incomplete_triplet() {
        let body = "LUT_3D_SIZE 2\n0 0 0 1 0\n".to_string();
        assert!(parse_cube(Cursor::new(body.into_bytes())).is_err());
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

    /// 写一个仅含头注释的最小 cube 文件供检测函数读取。
    fn write_header_cube(dir: &std::path::Path, name: &str, header: &str) -> std::path::PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, format!("{}LUT_3D_SIZE 2\n", header)).expect("写临时 LUT 失败");
        path
    }

    #[test]
    fn detects_display_vlog_and_flog2_luts() {
        let dir = std::env::temp_dir().join("anwraw_lut_detect_test");
        std::fs::create_dir_all(&dir).expect("创建临时目录失败");

        // display-referred：大师 LUT / RL· 相机 look 的头注释。
        let display = write_header_cube(
            &dir,
            "display.cube",
            "# Downsampled to 33 grid (trilinear) for size optimization\n#Gamma:sRGB to sRGB\n#Gamut:ITU-R BT.709 to ITU-R BT.709\n",
        );
        assert_eq!(
            detect_lut_color_path(&display),
            (false, LutLogType::Display),
            "Gamma: sRGB to sRGB 必须判定为 display-referred"
        );

        // F-Log2：富士官方胶片模拟 LUT。
        let flog2 = write_header_cube(
            &dir,
            "flog2.cube",
            "#title:FLog2_to_PROVIA\n#Gamma:F-Log2 to PROVIA\n#Gamut:F-Gamut to ITU-R BT.709\n",
        );
        assert_eq!(
            detect_lut_color_path(&flog2),
            (true, LutLogType::FLog2),
            "F-Log2 输入必须判定为 FLog2 编码"
        );

        // V-Log：spektrafilm 系（Input: Panasonic V-Log）。
        let vlog = write_header_cube(
            &dir,
            "vlog.cube",
            "# Bundle:  spektrafilm_v034_gold200_supraendura_1lut_vlog_srgb  (1lut, 25^3)\n# Input:   Panasonic V-Log  (cctf on)\n",
        );
        assert_eq!(
            detect_lut_color_path(&vlog),
            (true, LutLogType::VLog),
            "V-Log 输入必须判定为 VLog 编码"
        );

        // 未标注：保持历史默认（scene-referred + V-Log）。
        let unknown = write_header_cube(&dir, "unknown.cube", "# TITLE \"mystery\"\n");
        assert_eq!(
            detect_lut_color_path(&unknown),
            (true, LutLogType::VLog),
            "无注释标注时必须回退 V-Log（保持既有行为）"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn detects_bundled_film_lut_families() {
        // 内置资产族级回归：富士· 全部 FLog2、K-/F-Pro 全部 VLog、RL·/大师· 全部 Display。
        let film_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/film_luts");
        let master_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/master_luts");
        for entry in std::fs::read_dir(&film_dir).expect("film_luts 目录应存在") {
            let path = entry.expect("读取目录项失败").path();
            if path.extension().and_then(|e| e.to_str()) != Some("cube") {
                continue;
            }
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let (scene, log) = detect_lut_color_path(&path);
            if name.starts_with("富士·") {
                assert_eq!((scene, log), (true, LutLogType::FLog2), "富士 LUT 应为 F-Log2: {}", name);
            } else if name.starts_with("K-") || name.starts_with("F-Pro 400H") {
                assert_eq!((scene, log), (true, LutLogType::VLog), "spektrafilm LUT 应为 V-Log: {}", name);
            } else {
                assert_eq!((scene, log), (false, LutLogType::Display), "RL· LUT 应为 display-referred: {}", name);
            }
        }
        for entry in std::fs::read_dir(&master_dir).expect("master_luts 目录应存在") {
            let path = entry.expect("读取目录项失败").path();
            if path.extension().and_then(|e| e.to_str()) != Some("cube") {
                continue;
            }
            assert_eq!(
                detect_lut_color_path(&path),
                (false, LutLogType::Display),
                "大师 LUT 应为 display-referred: {:?}",
                path
            );
        }
    }
}
