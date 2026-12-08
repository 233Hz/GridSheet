# 生成 GridSheet 单色网格图标：PNG / ICO / 运行时 RGBA。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$assets = Join-Path $PSScriptRoot '..\assets'
New-Item -ItemType Directory -Path $assets -Force | Out-Null
$assets = (Resolve-Path $assets).Path
$sizes = @(16, 24, 32, 48, 64, 128, 256)

function New-RoundedPath([int]$size, [int]$radius) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = [Math]::Max(2, $radius * 2)
    $path.AddArc(0, 0, $d, $d, 180, 90)
    $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
    $path.AddArc(0, $size - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function New-IconBitmap([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $radius = [Math]::Max(2, [int]($size * 0.18))
    $path = New-RoundedPath $size $radius
    $bg = [System.Drawing.ColorTranslator]::FromHtml('#FAFAFA')
    $ink = [System.Drawing.ColorTranslator]::FromHtml('#111111')
    $line = [System.Drawing.ColorTranslator]::FromHtml('#C9C9C9')
    $g.FillPath((New-Object System.Drawing.SolidBrush($bg)), $path)
    $g.SetClip($path)

    # 深色表头
    $header = [Math]::Max(3, [int]($size * 0.30))
    $g.FillRectangle((New-Object System.Drawing.SolidBrush($ink)), 0, 0, $size, $header)

    # 4 列 × 4 行网格
    $gridPen = New-Object System.Drawing.Pen($line, [Math]::Max(1.0, [Math]::Round($size * 0.018)))
    for ($i = 1; $i -lt 4; $i++) {
        $x = [int]($size * $i / 4.0)
        $g.DrawLine($gridPen, $x, $header, $x, $size)
    }
    $body = $size - $header
    for ($i = 1; $i -lt 4; $i++) {
        $y = [int]($header + $body * $i / 4.0)
        $g.DrawLine($gridPen, 0, $y, $size, $y)
    }

    # 选中单元格：第 2 列、第 2 行，带白色填充柄
    $cellLeft = [int]($size * 1 / 4.0)
    $cellRight = [int]($size * 2 / 4.0)
    $cellTop = [int]($header + $body * 1 / 4.0)
    $cellBottom = [int]($header + $body * 2 / 4.0)
    $g.FillRectangle(
        (New-Object System.Drawing.SolidBrush($bg)),
        $cellLeft,
        $cellTop,
        $cellRight - $cellLeft,
        $cellBottom - $cellTop
    )
    $selectWidth = [Math]::Max(2.0, [Math]::Round($size * 0.05))
    $g.DrawRectangle(
        (New-Object System.Drawing.Pen($ink, $selectWidth)),
        $cellLeft + 1,
        $cellTop + 1,
        [Math]::Max(1, $cellRight - $cellLeft - 2),
        [Math]::Max(1, $cellBottom - $cellTop - 2)
    )

    $handle = [Math]::Max(2, [int]($size * 0.10))
    $hx = $cellRight - [int]($handle / 2)
    $hy = $cellBottom - [int]($handle / 2)
    $g.FillRectangle(
        (New-Object System.Drawing.SolidBrush($ink)),
        $hx,
        $hy,
        $handle,
        $handle
    )

    $g.ResetClip()
    $borderWidth = [Math]::Max(1.0, [Math]::Round($size * 0.035))
    $g.DrawPath((New-Object System.Drawing.Pen($ink, $borderWidth)), $path)

    $gridPen.Dispose()
    $g.Dispose()
    $path.Dispose()
    return $bmp
}

function Get-PngBytes([System.Drawing.Bitmap]$bmp) {
    $stream = New-Object System.IO.MemoryStream
    $bmp.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $stream.ToArray()
    $stream.Dispose()
    return $bytes
}

$entries = @()
foreach ($size in $sizes) {
    $bmp = New-IconBitmap $size
    $bytes = Get-PngBytes $bmp
    $entries += [pscustomobject]@{ Size = $size; Bytes = $bytes }
    if ($size -eq 256) {
        [System.IO.File]::WriteAllBytes((Join-Path $assets 'icon-256.png'), $bytes)
    }
    if ($size -eq 128) {
        $rect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
        $data = $bmp.LockBits(
            $rect,
            [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
            [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
        )
        $raw = New-Object byte[] ($data.Stride * $size)
        [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $raw, 0, $raw.Length)
        $bmp.UnlockBits($data)
        # System.Drawing 为 BGRA，egui 需要 RGBA
        for ($i = 0; $i -lt $raw.Length; $i += 4) {
            $tmp = $raw[$i]
            $raw[$i] = $raw[$i + 2]
            $raw[$i + 2] = $tmp
        }
        [System.IO.File]::WriteAllBytes((Join-Path $assets 'icon-128.rgba'), $raw)
    }
    $bmp.Dispose()
}

# 组装多尺寸 ICO（PNG 压缩条目）
$stream = New-Object System.IO.MemoryStream
$writer = New-Object System.IO.BinaryWriter($stream)
$writer.Write([UInt16]0)
$writer.Write([UInt16]1)
$writer.Write([UInt16]$entries.Count)
$offset = 6 + 16 * $entries.Count
foreach ($entry in $entries) {
    $dim = if ($entry.Size -eq 256) { 0 } else { $entry.Size }
    $writer.Write([byte]$dim)
    $writer.Write([byte]$dim)
    $writer.Write([byte]0)
    $writer.Write([byte]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]32)
    $writer.Write([UInt32]$entry.Bytes.Length)
    $writer.Write([UInt32]$offset)
    $offset += $entry.Bytes.Length
}
foreach ($entry in $entries) {
    $bytes = [byte[]]$entry.Bytes
    $writer.Write($bytes, 0, $bytes.Length)
}
$writer.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $assets 'icon.ico'), $stream.ToArray())
$writer.Dispose()
$stream.Dispose()

Write-Host "已生成 $assets\icon.ico, icon-256.png, icon-128.rgba"
