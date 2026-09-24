# Untuk tiap file Group, temukan siapa yang memakainya.

$groupFiles = Get-ChildItem -Path src/application/group-documents, src/application/group-management -Recurse -Include *.js
$allJs = Get-ChildItem -Path src -Recurse -Include *.js

Write-Host ""
Write-Host "=== REVERSE DEPENDENCY - MODUL GROUP ==="

foreach ($file in $groupFiles) {
  $className = $file.BaseName
  $fileName = $file.Name

  Write-Host ""
  Write-Host "[CLASS] $className"
  Write-Host "   Path: $($file.FullName.Replace((Get-Location).Path + '\', ''))"

  $references = $allJs | Select-String -Pattern @(
    "import\s+.*\b$className\b",
    "new\s+$className\b",
    "from\s+[""'].*$fileName[""']"
  ) | Where-Object { $_.Path -ne $file.FullName }

  if ($references.Count -eq 0) {
    Write-Host "   [WARN] TIDAK ADA yang memakai file ini"
  } else {
    Write-Host "   Dipakai oleh:"
    $references | Group-Object Path | ForEach-Object {
      $rel = $_.Name.Replace((Get-Location).Path + "\", "")
      Write-Host "     -> $rel"
      $_.Group | ForEach-Object {
        Write-Host "        L$($_.LineNumber): $($_.Line.Trim())"
      }
    }
  }
}

Write-Host ""
Write-Host "=== SELESAI ==="