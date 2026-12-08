pub mod app;
pub mod core;
pub mod io;
pub mod render;
pub mod ui;

pub fn run() -> eframe::Result<()> {
    // 使用 OpenGL(glow) 后端：相比 wgpu(DX12) 少一整层 GPU 抽象与命令缓冲，
    // 常驻内存明显更低，对 2D 表格绘制也足够。若某机器驱动不兼容，
    // 把 renderer 换回 eframe::Renderer::Wgpu 即可（Cargo features 里加回 "wgpu"）。
    let options = eframe::NativeOptions {
        renderer: eframe::Renderer::Glow,
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1280.0, 820.0])
            .with_min_inner_size([720.0, 480.0])
            .with_title("GridSheet · 格子")
            .with_icon(window_icon()),
        ..Default::default()
    };
    eframe::run_native(
        "GridSheet · 格子",
        options,
        Box::new(|cc| Ok(Box::new(app::GridSheetApp::new(cc)))),
    )
}

/// 运行时窗口图标：与 exe 图标使用同一份 128×128 RGBA。
fn window_icon() -> egui::IconData {
    const RAW: &[u8] = include_bytes!("../assets/icon-128.rgba");
    egui::IconData {
        rgba: RAW.to_vec(),
        width: 128,
        height: 128,
    }
}
