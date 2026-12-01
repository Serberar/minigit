# Icono de Minigit en la bandeja de Windows. Lo lanza la app de escritorio y habla con ella así:
# - escribe en su salida una orden por línea: ready (ya se ve), open, sync o quit;
# - lee los avisos que la app deja en el archivo -Messages (una línea por aviso: título<TAB>texto).
# Se cierra solo cuando el proceso de Minigit (-ParentPid) ya no existe.
# Con -ExportIcon <archivo.png> solo dibuja el icono en grande (para el acceso directo) y termina.
# Con -Silent (para las pruebas) funciona igual pero sin icono visible ni avisos en pantalla.
param(
  [int]$ParentPid = 0,
  [string]$Messages = '',
  [string]$ExportIcon = '',
  [switch]$Silent
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# El icono: el mismo logotipo que web/favicon.svg (tres nodos unidos, sobre un cuadrado redondeado azul),
# dibujado aquí a cualquier tamaño. Las medidas son las del SVG (32 x 32) escaladas.
function New-MinigitBitmap([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.ScaleTransform([single]($size / 32), [single]($size / 32))
  # Fondo: rect width=32 height=32 rx=8 fill=#3a5a84
  $bg = New-Object System.Drawing.Drawing2D.GraphicsPath
  $bg.AddArc(0, 0, 16, 16, 180, 90)
  $bg.AddArc(16, 0, 16, 16, 270, 90)
  $bg.AddArc(16, 16, 16, 16, 0, 90)
  $bg.AddArc(0, 16, 16, 16, 90, 90)
  $bg.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 58, 90, 132))), $bg)
  # Nodos: circle r=3.2 en (10,10), (22,10) y (16,23).
  $white = [System.Drawing.Brushes]::White
  foreach ($c in @(@(10, 10), @(22, 10), @(16, 23))) { $g.FillEllipse($white, [single]($c[0] - 3.2), [single]($c[1] - 3.2), [single]6.4, [single]6.4) }
  # Unión: M10 13 v2.5 a4 4 0 0 0 4 4 h4 a4 4 0 0 0 4-4 V13, trazo blanco de 2.
  $line = New-Object System.Drawing.Drawing2D.GraphicsPath
  $line.AddLine([single]10, [single]13, [single]10, [single]15.5)
  $line.AddArc([single]10, [single]11.5, [single]8, [single]8, 180, -90)
  $line.AddLine([single]14, [single]19.5, [single]18, [single]19.5)
  $line.AddArc([single]14, [single]11.5, [single]8, [single]8, 90, -90)
  $line.AddLine([single]22, [single]15.5, [single]22, [single]13)
  $g.DrawPath((New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 2), $line)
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
$icon.Visible = -not $Silent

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
        if (-not $Silent) { $icon.ShowBalloonTip(8000) }
      }
    } catch {
      # Si el archivo estaba en uso, se lee en la siguiente vuelta.
    }
  }
})
$timer.Start()
Send 'ready'
[System.Windows.Forms.Application]::Run()
