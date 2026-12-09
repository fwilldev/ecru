// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some("mcp-stdio") {
        std::process::exit(ecru_lib::mcp_stdio());
    }
    ecru_lib::run()
}
