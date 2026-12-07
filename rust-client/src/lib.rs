pub mod app;
pub mod core;
pub mod io;
pub mod render;
pub mod ui;

pub fn run() -> eframe::Result<()> {
    // 某些 Windows 驱动在 wgpu 的 WGL/GL 后端上会栈溢出；默认优先 DirectX 12。
    if std::env::var_os("WGPU_BACKEND").is_none() {
        unsafe {
            std::env::set_var("WGPU_BACKEND", "dx12");
        }
    }

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1280.0, 820.0])
            .with_min_inner_size([720.0, 480.0])
            .with_title("GridSheet · 格子"),
        ..Default::default()
    };

    eframe::run_native(
        "GridSheet · 格子",
        options,
        Box::new(|cc| Ok(Box::new(app::GridSheetApp::new(cc)))),
    )
}
