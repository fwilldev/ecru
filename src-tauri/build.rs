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
fn direct_ml() {
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    // OUT_DIR = target/<profile>/build/ecru-<hash>/out
    let Some(profile) = out.ancestors().nth(3) else {
        return;
    };
    let dll = profile.join("DirectML.dll");
    let dest = PathBuf::from("binaries/DirectML.dll");
    if dll.exists() {
        std::fs::create_dir_all("binaries").expect("binaries dir");
        std::fs::copy(&dll, &dest).expect("copy DirectML.dll");
    } else {
        println!(
            "cargo:warning=DirectML.dll not found in {}; the Windows bundle will miss it",
            profile.display()
        );
    }
}
