# Daftar semua file di modul group.

$paths = @(
  "src/application/group-documents",
  "src/application/group-management"
)

Write-Host ""
Write-Host "=== DAFTAR FILE MODUL GROUP ==="
Write-Host ""

foreach ($path in $paths) {
  if (-not (Test-Path $path)) {
    Write-Host "[WARN] Folder tidak ditemukan: $path"
    continue
  }

  Write-Host "[DIR] $path"
  Write-Host ""

  $files = Get-ChildItem -Path $path -Recurse -Include *.js | Sort-Object FullName

  foreach ($file in $files) {
    $relative = $file.FullName.Replace((Get-Location).Path + "\", "")
    $lineCount = (Get-Content $file.FullName | Measure-Object -Line).Lines
    Write-Host ("  {0,-70} {1,5} baris" -f $relative, $lineCount)
  }

  Write-Host ""
  Write-Host "  Total: $($files.Count) file"
  Write-Host ""
}

Write-Host "=== SELESAI ==="