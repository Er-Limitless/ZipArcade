Add-Type -AssemblyName System.Drawing

function Draw-ZipArcadeLogo([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $scale = [float]($size / 256.0)

    # 1. Dark Rounded Background Container
    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 9, 9, 12))
    $rect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
    $radius = [int](56 * $scale)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $diameter = $radius * 2
    if ($diameter -lt 2) { $diameter = 2 }
    $path.AddArc(0, 0, $diameter, $diameter, 180, 90)
    $path.AddArc($size - $diameter, 0, $diameter, $diameter, 270, 90)
    $path.AddArc($size - $diameter, $size - $diameter, $diameter, $diameter, 0, 90)
    $path.AddArc(0, $size - $diameter, $diameter, $diameter, 90, 90)
    $path.CloseFigure()
    $g.FillPath($bgBrush, $path)

    # 2. Border
    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 39, 39, 42), [Math]::Max(1.0, [float](3.0 * $scale)))
    $g.DrawPath($borderPen, $path)

    # 3. Ambient Glow
    $glowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(60, 139, 92, 246))
    $g.FillEllipse($glowBrush, [float](40.0 * $scale), [float](40.0 * $scale), [float](176.0 * $scale), [float](176.0 * $scale))

    # 4. 3D Isometric Geometric Block
    # Top Face (Neon Molten Orange): (128, 44), (216, 92), (128, 140), (40, 92)
    $topPts = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF([float](128.0 * $scale), [float](44.0 * $scale))),
        (New-Object System.Drawing.PointF([float](216.0 * $scale), [float](92.0 * $scale))),
        (New-Object System.Drawing.PointF([float](128.0 * $scale), [float](140.0 * $scale))),
        (New-Object System.Drawing.PointF([float](40.0 * $scale),  [float](92.0 * $scale)))
    )
    $topBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 85, 0))
    $g.FillPolygon($topBrush, $topPts)

    # Top Face Accent Circle
    $circlePen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, [Math]::Max(1.0, [float](3.5 * $scale)))
    $cr = [float](16.0 * $scale)
    $g.DrawEllipse($circlePen, [float](128.0 * $scale - $cr / 2), [float](92.0 * $scale - $cr / 2), $cr, $cr)
    $dotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $dr = [float](6.0 * $scale)
    $g.FillEllipse($dotBrush, [float](128.0 * $scale - $dr / 2), [float](92.0 * $scale - $dr / 2), $dr, $dr)

    # Left Face (Vivid Electric Purple): (40, 92), (128, 140), (128, 228), (40, 180)
    $leftPts = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF([float](40.0 * $scale),  [float](92.0 * $scale))),
        (New-Object System.Drawing.PointF([float](128.0 * $scale), [float](140.0 * $scale))),
        (New-Object System.Drawing.PointF([float](128.0 * $scale), [float](228.0 * $scale))),
        (New-Object System.Drawing.PointF([float](40.0 * $scale),  [float](180.0 * $scale)))
    )
    $leftBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 139, 92, 246))
    $g.FillPolygon($leftBrush, $leftPts)

    # Left Face Stylized 'Z'
    if ($size -ge 32) {
        $fontFamily = [System.Drawing.FontFamily]::GenericSansSerif
        $fontSize = [float](36.0 * $scale)
        $font = New-Object System.Drawing.Font($fontFamily, $fontSize, [System.Drawing.FontStyle]::Bold)
        $textBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
        
        $state = $g.Save()
        $g.TranslateTransform([float](84.0 * $scale), [float](150.0 * $scale))
        $matrix = New-Object System.Drawing.Drawing2D.Matrix
        $matrix.Shear([float]0.0, [float]0.45)
        $g.MultiplyTransform($matrix)
        $format = New-Object System.Drawing.StringFormat
        $format.Alignment = [System.Drawing.StringAlignment]::Center
        $format.LineAlignment = [System.Drawing.StringAlignment]::Center
        $g.DrawString("Z", $font, $textBrush, [float]0.0, [float]0.0, $format)
        $g.Restore($state)
    }

    # Right Face (Deep Violet Shading): (128, 140), (216, 92), (216, 180), (128, 228)
    $rightPts = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF([float](128.0 * $scale), [float](140.0 * $scale))),
        (New-Object System.Drawing.PointF([float](216.0 * $scale), [float](92.0 * $scale))),
        (New-Object System.Drawing.PointF([float](216.0 * $scale), [float](180.0 * $scale))),
        (New-Object System.Drawing.PointF([float](128.0 * $scale), [float](228.0 * $scale)))
    )
    $rightBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 91, 33, 182))
    $g.FillPolygon($rightBrush, $rightPts)

    # Right Face Speed Slashes
    if ($size -ge 32) {
        $slashPenWhite = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(220, 255, 255, 255), [Math]::Max(1.0, [float](3.0 * $scale)))
        $slashPenOrange = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 255, 85, 0), [Math]::Max(1.0, [float](3.0 * $scale)))
        
        $g.DrawLine($slashPenWhite, [float](152.0 * $scale), [float](148.0 * $scale), [float](192.0 * $scale), [float](126.0 * $scale))
        $g.DrawLine($slashPenOrange, [float](152.0 * $scale), [float](168.0 * $scale), [float](192.0 * $scale), [float](146.0 * $scale))
        $g.DrawLine($slashPenWhite, [float](152.0 * $scale), [float](188.0 * $scale), [float](192.0 * $scale), [float](166.0 * $scale))
    }

    # Corner pixel cluster accents
    if ($size -ge 48) {
        $accentPixel = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(200, 255, 85, 0))
        $g.FillRectangle($accentPixel, [float](208.0 * $scale), [float](44.0 * $scale), [float](8.0 * $scale), [float](8.0 * $scale))
        $accentPixelPurple = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(200, 139, 92, 246))
        $g.FillRectangle($accentPixelPurple, [float](40.0 * $scale), [float](208.0 * $scale), [float](8.0 * $scale), [float](8.0 * $scale))
    }

    $g.Dispose()
    return $bmp
}

$baseDir = (Get-Location).Path
# Ensure destination directories exist
New-Item -ItemType Directory -Force -Path (Join-Path $baseDir "public"), (Join-Path $baseDir "resources"), (Join-Path $baseDir "build") | Out-Null

# 1. Generate 256x256 PNG
$bmp256 = Draw-ZipArcadeLogo 256
$bmp256.Save((Join-Path $baseDir "public/icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp256.Save((Join-Path $baseDir "resources/icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp256.Save((Join-Path $baseDir "build/icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp256.Dispose()
Write-Output "Saved 256x256 PNG to public/icon.png, resources/icon.png, and build/icon.png"

# 2. Build Multi-Resolution Windows .ico File
$sizes = @(256, 128, 64, 48, 32, 16)
$pngBytesList = @()

foreach ($s in $sizes) {
    $b = Draw-ZipArcadeLogo $s
    $ms = New-Object System.IO.MemoryStream
    $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngBytesList += ,$ms.ToArray()
    $b.Dispose()
    $ms.Dispose()
}

$icoStream = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($icoStream)

# ICONHEADER (6 bytes)
$bw.Write([uint16]0) # Reserved
$bw.Write([uint16]1) # Type: 1 = Icon
$bw.Write([uint16]$sizes.Length) # Image Count

# Calculate offsets
$headerSize = 6
$dirEntrySize = 16
$offset = $headerSize + ($dirEntrySize * $sizes.Length)

# ICONDIRENTRY (16 bytes per image)
for ($i = 0; $i -lt $sizes.Length; $i++) {
    $s = $sizes[$i]
    $bytes = $pngBytesList[$i]
    $bWidth = if ($s -ge 256) { [byte]0 } else { [byte]$s }
    $bHeight = if ($s -ge 256) { [byte]0 } else { [byte]$s }

    $bw.Write($bWidth)           # Width
    $bw.Write($bHeight)          # Height
    $bw.Write([byte]0)           # Color count
    $bw.Write([byte]0)           # Reserved
    $bw.Write([uint16]1)         # Planes
    $bw.Write([uint16]32)        # BitCount
    $bw.Write([uint32]$bytes.Length) # BytesInRes
    $bw.Write([uint32]$offset)   # ImageOffset

    $offset += $bytes.Length
}

# Image Data
for ($i = 0; $i -lt $sizes.Length; $i++) {
    $bw.Write($pngBytesList[$i])
}

$bw.Flush()
$icoBytes = $icoStream.ToArray()
$bw.Close()
$icoStream.Dispose()

[System.IO.File]::WriteAllBytes((Join-Path $baseDir "resources/icon.ico"), $icoBytes)
[System.IO.File]::WriteAllBytes((Join-Path $baseDir "build/icon.ico"), $icoBytes)
[System.IO.File]::WriteAllBytes((Join-Path $baseDir "public/icon.ico"), $icoBytes)

Write-Output "Successfully generated resources/icon.ico, build/icon.ico, and public/icon.ico ($($icoBytes.Length) bytes)"
