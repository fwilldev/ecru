#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    const LOCK: &str = include_str!("../../scripts/router.lock.json");

    #[test]
    fn router_lock_pins_all_shipped_targets() {
        let lock: serde_json::Value = serde_json::from_str(LOCK).unwrap();
        for target in [
            "aarch64-apple-darwin",
            "x86_64-apple-darwin",
            "x86_64-unknown-linux-gnu",
            "x86_64-pc-windows-msvc",
        ] {
            let sha = lock["targets"][target]["sha256"].as_str().unwrap_or("");
            assert_eq!(sha.len(), 64, "missing or malformed sha256 for {target}");
            assert!(sha.chars().all(|c| c.is_ascii_hexdigit()));
        }
    }
}
