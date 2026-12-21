use std::path::PathBuf;

fn main() -> Result<(), slint::PlatformError> {
    let dir = std::env::var_os("ARELSYNC_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("arelsync-data"));
    arelsync_app::run(dir)
}
