# Peta dependency modul group: siapa import siapa.

Write-Host ""
Write-Host "=== DEPENDENCY MAP - MODUL GROUP ==="
Write-Host ""

$allJs = Get-ChildItem -Path src -Recurse -Include *.js

Write-Host "--- 1. Siapa yang MENG-IMPORT file Group ---"
Write-Host ""

$groupImports = $allJs | Select-String -Pattern 'from\s+["''].*group-(documents|management)' |
  Where-Object { $_.Line -notmatch "^\s*//" -and $_.Line -notmatch "^\s*\*" }

if ($groupImports.Count -eq 0) {
  Write-Host "  (tidak ada)"
} else {
  $groupImports | ForEach-Object {
    $rel = $_.Path.Replace((Get-Location).Path + "\", "")
    Write-Host "  $rel"
    Write-Host "    L$($_.LineNumber): $($_.Line.Trim())"
  }
}

Write-Host ""
Write-Host "--- 2. Dependency Internal (file Group import file Group lain) ---"
Write-Host ""

$groupFiles = Get-ChildItem -Path src/application/group-documents, src/application/group-management -Recurse -Include *.js

foreach ($file in $groupFiles) {
  $rel = $file.FullName.Replace((Get-Location).Path + "\", "")
  $imports = Get-Content $file.FullName | Select-String -Pattern 'from\s+["''](\./|\.\./)' |
    Where-Object { $_.Line -notmatch "^\s*//" }

  if ($imports.Count -gt 0) {
    Write-Host "  [FILE] $rel"
    foreach ($imp in $imports) {
      Write-Host "     -> $($imp.Line.Trim())"
    }
    Write-Host ""
  }
}

Write-Host "=== SELESAI ==="