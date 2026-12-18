use std::path::PathBuf;

fn main() {
    // Lets tests locate the fetched sidecar `binaries/ai-media-router-<triple>`.
    let target = std::env::var("TARGET").unwrap();
    println!("cargo:rustc-env=TARGET_TRIPLE={target}");
    if target.contains("apple-darwin") {
        clang_runtime();
    }
    if target.contains("windows") {
        direct_ml();
    }
    tauri_build::build()
}

/// ONNX Runtime's CoreML objects call `__isPlatformVersionAtLeast`, which only clang's runtime
/// library defines; LTO links fail without it (docs/editor-pro/decisions.md D1).
fn clang_runtime() {
    let out = std::process::Command::new("clang")
        .arg("--print-runtime-dir")
        .output()
        .expect("clang is needed to build Ecru on macOS");
    let dir = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
    let lib = dir.join("libclang_rt.osx.a");
    assert!(lib.exists(), "missing {}", lib.display());
    println!("cargo:rustc-link-arg={}", lib.display());
}

/// pyke's Windows ONNX Runtime links `DirectML.dll` without delay-loading, so `ecru.exe` does not
/// start without it next to the exe. ort-sys (feature `copy-dylibs`) put it into the profile dir
/// (ort-sys is a direct dependency, so its build script has run); copy it to `binaries/` for the
/// bundle resource in `tauri.windows.conf.json`.
/// Looks in every directory above OUT_DIR (the profile dir sits at a different depth with a target
/// triple), then in ort's download cache (`%LOCALAPPDATA%\ort.pyke.io\dfbin\<triple>\<hash>\`).
fn direct_ml() {
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let mut found = out
        .ancestors()
        .map(|d| d.join("DirectML.dll"))
        .find(|p| p.exists());
    if found.is_none() {
        let target = std::env::var("TARGET").unwrap_or_default();
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let cache = PathBuf::from(local)
                .join("ort.pyke.io")
                .join("dfbin")
                .join(target);
            found = std::fs::read_dir(&cache)
                .into_iter()
                .flatten()
                .flatten()
                .map(|e| e.path().join("DirectML.dll"))
                .find(|p| p.exists());
        }
    }
    let dest = PathBuf::from("binaries/DirectML.dll");
    match found {
        Some(dll) => {
            std::fs::create_dir_all("binaries").expect("binaries dir");
            std::fs::copy(&dll, &dest).expect("copy DirectML.dll");
        }
        None => println!(
            "cargo:warning=DirectML.dll not found above {} or in ort's cache; the Windows bundle will miss it",
            out.display()
        ),
    }
}
