fn main() {
    // Lets tests locate the fetched sidecar `binaries/ai-media-router-<triple>`.
    println!(
        "cargo:rustc-env=TARGET_TRIPLE={}",
        std::env::var("TARGET").unwrap()
    );
    tauri_build::build()
}
