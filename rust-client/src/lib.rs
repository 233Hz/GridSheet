pub mod app;
pub mod core;
pub mod io;
pub mod render;
pub mod ui;

pub fn run() -> eframe::Result<()> {
    // 某些 Windows 驱动在 wgpu 的 WGL/GL 后端上会栈溢出；默认优先 DirectX 12，
    // 若初始化失败则清除强制后端并回退到系统默认。
    let forced_dx12 = cfg!(windows) && std::env::var_os("WGPU_BACKEND").is_none();
    if forced_dx12 {
        unsafe {
            std::env::set_var("WGPU_BACKEND", "dx12");
        }
    }

    let options = || eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1280.0, 820.0])
            .with_min_inner_size([720.0, 480.0])
            .with_title("GridSheet · 格子")
            .with_icon(window_icon()),
        ..Default::default()
    };
    let result = eframe::run_native(
        "GridSheet · 格子",
        options(),
        Box::new(|cc| Ok(Box::new(app::GridSheetApp::new(cc)))),
    );
    if result.is_err() && forced_dx12 {
        unsafe {
            std::env::remove_var("WGPU_BACKEND");
        }
        eframe::run_native(
            "GridSheet · 格子",
            options(),
            Box::new(|cc| Ok(Box::new(app::GridSheetApp::new(cc)))),
        )
    } else {
        result
    }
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
