fn main() {
    println!("cargo:rerun-if-changed=assets/icon.ico");
    println!("cargo:rerun-if-changed=assets/app.manifest");

    #[cfg(windows)]
    {
        let version = std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.1.0".to_owned());
        let mut parts = version
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0).min(u16::MAX as u64));
        let major = parts.next().unwrap_or(0);
        let minor = parts.next().unwrap_or(0);
        let patch = parts.next().unwrap_or(0);
        let packed = (major << 48) | (minor << 32) | (patch << 16);
        let dotted = format!("{major}.{minor}.{patch}.0");

        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/icon.ico");
        res.set_manifest_file("assets/app.manifest");
        res.set("ProductName", "GridSheet");
        res.set("FileDescription", "GridSheet · 格子");
        res.set("CompanyName", "GridSheet");
        res.set("LegalCopyright", "GPL-3.0-or-later");
        res.set("OriginalFilename", "gridsheet.exe");
        res.set("FileVersion", &dotted);
        res.set("ProductVersion", &dotted);
        res.set_version_info(winresource::VersionInfo::FILEVERSION, packed);
        res.set_version_info(winresource::VersionInfo::PRODUCTVERSION, packed);
        res.set_version_info(winresource::VersionInfo::FILEOS, 0x0004_0004);
        res.set_version_info(winresource::VersionInfo::FILETYPE, 0x0000_0001);
        if let Err(err) = res.compile() {
            panic!("编译 Windows 资源失败：{err}");
        }
    }
}
