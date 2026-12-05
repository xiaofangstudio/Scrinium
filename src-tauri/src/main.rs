#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|argument| argument == "--mcp") {
        std::process::exit(scrinium_lib::mcp::run_stdio());
    }
    scrinium_lib::run()
}
