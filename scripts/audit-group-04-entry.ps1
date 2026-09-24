# Entry point modul Group: container, controllers, routes.

Write-Host ""
Write-Host "=== ENTRY POINT - MODUL GROUP ==="
Write-Host ""

Write-Host "--- 1. Import di src/container.js ---"
Write-Host ""
if (Test-Path "src/container.js") {
  $containerImports = Get-Content "src/container.js" | Select-String -Pattern "Group"
  if ($containerImports) {
    $containerImports | ForEach-Object {
      Write-Host "  L$($_.LineNumber): $($_.Line.Trim())"
    }
  } else {
    Write-Host "  (tidak ada referensi 'Group' di container.js)"
  }
}
Write-Host ""

Write-Host "--- 2. Controller Group ---"
Write-Host ""
$groupControllers = Get-ChildItem -Path src/controllers -Recurse -Include *.js | Where-Object { $_.Name -match "group" }
if ($groupControllers) {
  $groupControllers | ForEach-Object {
    $rel = $_.FullName.Replace((Get-Location).Path + "\", "")
    $lineCount = (Get-Content $_.FullName | Measure-Object -Line).Lines
    Write-Host ("  {0,-60} {1,5} baris" -f $rel, $lineCount)
  }
} else {
  Write-Host "  (tidak ada controller group)"
}
Write-Host ""

Write-Host "--- 3. Routes Group ---"
Write-Host ""
$groupRoutes = Get-ChildItem -Path src/routes -Recurse -Include *.js | Where-Object { $_.Name -match "group" }
if ($groupRoutes) {
  $groupRoutes | ForEach-Object {
    $rel = $_.FullName.Replace((Get-Location).Path + "\", "")
    Write-Host "  [FILE] $rel"
    Get-Content $_.FullName | Select-String -Pattern "router\.(get|post|put|patch|delete)" |
      ForEach-Object {
        Write-Host "     L$($_.LineNumber): $($_.Line.Trim())"
      }
  }
} else {
  Write-Host "  (tidak ada routes group)"
}
Write-Host ""

Write-Host "--- 4. Use Case Group di container.js ---"
Write-Host ""
if (Test-Path "src/container.js") {
  Get-Content "src/container.js" | Select-String -Pattern "new\s+Group\w+UseCases" |
    ForEach-Object {
      Write-Host "  L$($_.LineNumber): $($_.Line.Trim())"
    }
}

Write-Host ""
Write-Host "=== SELESAI ==="