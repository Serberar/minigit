# Icono de Minigit en la bandeja de Windows. Lo lanza la app de escritorio y habla con ella así:
# - escribe en su salida una orden por línea: ready (ya se ve), open, sync o quit;
# - lee los avisos que la app deja en el archivo -Messages (una línea por aviso: título<TAB>texto).
# Se cierra solo cuando el proceso de Minigit (-ParentPid) ya no existe.
# Con -ExportIcon <archivo.png> solo dibuja el icono en grande (para el acceso directo) y termina.
param(
  [int]$ParentPid = 0,
  [string]$Messages = '',
  [string]$ExportIcon = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# El icono: un cuadrado redondeado azul con una M blanca, dibujado aquí (sin archivos aparte).
function New-MinigitBitmap([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [int]($size / 2)
  $max = $size - 1
  $path.AddArc(0, 0, $d, $d, 180, 90)
  $path.AddArc($max - $d, 0, $d, $d, 270, 90)
  $path.AddArc($max - $d, $max - $d, $d, $d, 0, 90)
  $path.AddArc(0, $max - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 59, 91, 134))), $path)
  $font = New-Object System.Drawing.Font 'Segoe UI', ([single]($size * 0.5)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $format = New-Object System.Drawing.StringFormat
  $format.Alignment = [System.Drawing.StringAlignment]::Center
  $format.LineAlignment = [System.Drawing.StringAlignment]::Center
  $g.DrawString('M', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0, ([single]($size * 0.03)), $size, $size), $format)
  $g.Dispose()
  return $bmp
}

if ($ExportIcon) {
  $big = New-MinigitBitmap 256
  $big.Save($ExportIcon, [System.Drawing.Imaging.ImageFormat]::Png)
  $big.Dispose()
  exit 0
}
if ($ParentPid -le 0 -or -not $Messages) { throw 'Faltan -ParentPid y -Messages.' }

function Send([string]$command) {
  [Console]::Out.WriteLine($command)
  [Console]::Out.Flush()
}

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.Icon]::FromHandle((New-MinigitBitmap 32).GetHicon())
$icon.Text = 'Minigit'
$icon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Abrir Minigit')
$open.Font = New-Object System.Drawing.Font $open.Font, ([System.Drawing.FontStyle]::Bold)
$open.add_Click({ Send 'open' })
$sync = $menu.Items.Add('Poner al día ahora')
$sync.add_Click({ Send 'sync' })
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$quit = $menu.Items.Add('Salir de Minigit')
$quit.add_Click({ Send 'quit' })
$icon.ContextMenuStrip = $menu
$icon.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Send 'open' } })
$icon.add_BalloonTipClicked({ Send 'open' })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1500
$timer.add_Tick({
  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
    $timer.Stop()
    $icon.Visible = $false
    $icon.Dispose()
    [System.Windows.Forms.Application]::Exit()
    return
  }
  # Los avisos: se aparta el archivo antes de leerlo para no perder los que lleguen mientras.
  if (Test-Path -LiteralPath $Messages) {
    $reading = "$Messages.leyendo"
    try {
      Move-Item -LiteralPath $Messages -Destination $reading -Force
      $lines = @(Get-Content -LiteralPath $reading -Encoding UTF8)
      Remove-Item -LiteralPath $reading -Force
      $last = $lines | Where-Object { $_ -match "`t" } | Select-Object -Last 1
      if ($last) {
        $parts = $last -split "`t", 2
        $icon.BalloonTipTitle = $parts[0]
        $icon.BalloonTipText = $parts[1]
        $icon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
        $icon.ShowBalloonTip(8000)
      }
    } catch {
      # Si el archivo estaba en uso, se lee en la siguiente vuelta.
    }
  }
})
$timer.Start()
Send 'ready'
[System.Windows.Forms.Application]::Run()
