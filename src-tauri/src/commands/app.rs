use std::env;
use std::path::Path;

/// Checks if DualCrypt was launched via Windows Explorer file association double-click
#[tauri::command]
pub fn get_cli_launch_file() -> Result<Option<String>, String> {
    let args: Vec<String> = env::args().collect();
    if args.len() > 1 {
        let candidate = &args[1];
        let p = Path::new(candidate);
        if p.exists() && p.is_file() {
            if let Some(ext) = p.extension() {
                let ext_lower = ext.to_string_lossy().to_lowercase();
                if ext_lower == "denc" || ext_lower == "dkey" || ext_lower == "pqc" {
                    return Ok(Some(candidate.clone()));
                }
            }
        }
    }
    Ok(None)
}

#[derive(Debug, serde::Serialize)]
pub struct CollisionCheckResult {
    pub exists: bool,
    pub is_dir: bool,
    pub suggested_path: String,
}

/// Checks if target path exists and computes next non-conflicting suggested path
#[tauri::command]
pub fn check_path_collision(target_path: String) -> Result<CollisionCheckResult, String> {
    let p = Path::new(&target_path);
    if !p.exists() {
        return Ok(CollisionCheckResult {
            exists: false,
            is_dir: false,
            suggested_path: target_path,
        });
    }

    let is_dir = p.is_dir();
    let parent = p.parent().unwrap_or_else(|| Path::new(""));
    let file_stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let extension = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    let mut counter = 1;
    loop {
        let candidate_name = if is_dir {
            format!("{file_stem} ({counter})")
        } else {
            format!("{file_stem} ({counter}){extension}")
        };
        let candidate_path = parent.join(&candidate_name);
        if !candidate_path.exists() {
            return Ok(CollisionCheckResult {
                exists: true,
                is_dir,
                suggested_path: candidate_path.to_string_lossy().to_string(),
            });
        }
        counter += 1;
    }
}

#[derive(Debug, serde::Serialize)]
pub struct StagedPathInfo {
    pub path: String,
    pub name: String,
    pub is_directory: bool,
    pub size_bytes: u64,
    pub file_count: u64,
}

fn measure_directory(dir: &Path) -> (u64, u64) {
    let mut total_bytes = 0u64;
    let mut total_files = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(ft) = entry.file_type() {
                if ft.is_dir() {
                    let (sub_bytes, sub_files) = measure_directory(&entry.path());
                    total_bytes = total_bytes.saturating_add(sub_bytes);
                    total_files = total_files.saturating_add(sub_files);
                } else if ft.is_file() {
                    total_files = total_files.saturating_add(1);
                    if let Ok(meta) = entry.metadata() {
                        total_bytes = total_bytes.saturating_add(meta.len());
                    }
                }
            }
        }
    }
    (total_bytes, total_files)
}

/// Inspects a list of dropped or picked filesystem paths to determine file/folder type,
/// recursive byte size, and file count for the staging queue UI.
#[tauri::command]
pub fn inspect_input_paths(paths: Vec<String>) -> Result<Vec<StagedPathInfo>, String> {
    let mut results = Vec::with_capacity(paths.len());
    for raw_path in paths {
        let p = Path::new(&raw_path);
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| raw_path.clone());

        match std::fs::metadata(p) {
            Ok(meta) => {
                if meta.is_dir() {
                    let (size_bytes, file_count) = measure_directory(p);
                    results.push(StagedPathInfo {
                        path: raw_path,
                        name,
                        is_directory: true,
                        size_bytes,
                        file_count,
                    });
                } else {
                    results.push(StagedPathInfo {
                        path: raw_path,
                        name,
                        is_directory: false,
                        size_bytes: meta.len(),
                        file_count: 1,
                    });
                }
            }
            Err(_) => {
                results.push(StagedPathInfo {
                    path: raw_path,
                    name,
                    is_directory: false,
                    size_bytes: 0,
                    file_count: 1,
                });
            }
        }
    }
    Ok(results)
}
