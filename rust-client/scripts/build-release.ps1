# 构建 Windows 正式便携包：dist/GridSheet-<version>-windows-x64.zip
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
Push-Location $root
try {
    if (-not (Test-Path (Join-Path $root 'assets\icon.ico'))) {
        & (Join-Path $PSScriptRoot 'make-icon.ps1')
    }

    cargo build --release
    if ($LASTEXITCODE -ne 0) { throw 'cargo build --release 失败' }

    $manifest = Get-Content Cargo.toml -Raw
    $version = [regex]::Match($manifest, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
    $exe = Join-Path $root 'target\release\gridsheet.exe'
    $info = (Get-Item $exe).VersionInfo
    if (-not $info.ProductVersion.StartsWith($version)) {
        throw "exe 版本信息不匹配：$($info.ProductVersion) != $version"
    }

    $dist = Join-Path $root 'dist'
    $stage = Join-Path $dist 'GridSheet'
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    New-Item -ItemType Directory -Path $stage | Out-Null

    Copy-Item $exe $stage
    Copy-Item (Join-Path $root 'README.md') $stage
    Copy-Item (Join-Path $root 'THIRD_PARTY.md') $stage
    Copy-Item (Join-Path $root '..\LICENSE') $stage
    Copy-Item (Join-Path $root 'assets\icon-256.png') (Join-Path $stage 'icon.png')
    Set-Content -Path (Join-Path $stage 'VERSION.txt') -Value "GridSheet $version" -Encoding utf8

    $zip = Join-Path $dist "GridSheet-$version-windows-x64.zip"
    Get-ChildItem $dist -Filter 'gridsheet-*-windows-x64.zip' -ErrorAction SilentlyContinue |
        Remove-Item -Force
    if (Test-Path $zip) { Remove-Item $zip -Force }
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
    $hash = (Get-FileHash $zip -Algorithm SHA256).Hash
    Set-Content -Path (Join-Path $dist 'SHA256SUMS.txt') -Value "$hash  $(Split-Path $zip -Leaf)" -Encoding utf8
    Write-Host "已生成 $zip"
    Write-Host "SHA256 $hash"
}
finally {
    Pop-Location
}
