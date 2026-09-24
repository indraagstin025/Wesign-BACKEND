# Static scan modul Group untuk pola bermasalah.
# Output ASCII-only, kompatibel PowerShell 5.1.

$folders = @(
  "src/application/group-documents",
  "src/application/group-management",
  "src/controllers",
  "src/routes",
  "src/services"
)

$files = @()
foreach ($folder in $folders) {
  if (Test-Path $folder) {
    if ($folder -eq "src/controllers") {
      $files += Get-ChildItem -Path $folder -Include *group*.js -Recurse
    } elseif ($folder -eq "src/routes") {
      $files += Get-ChildItem -Path $folder -Include *group*.js -Recurse
    } elseif ($folder -eq "src/services") {
      $files += Get-ChildItem -Path $folder -Include *group*.js -Recurse
    } else {
      $files += Get-ChildItem -Path $folder -Recurse -Include *.js
    }
  }
}

$checks = @(
  @{ Name = "console.* (should be logger)";          Pattern = 'console\.(log|warn|error|info)' },
  @{ Name = "this.context (service locator)";        Pattern = 'this\.context' },
  @{ Name = "String() comparison (should be isSameId)"; Pattern = 'String\([^)]+\)\s*[!=]==?\s*String\(' },
  @{ Name = "_shouldEnqueueJob (private by convention)"; Pattern = '_shouldEnqueueJob' },
  @{ Name = "...args or ...rest in facade";          Pattern = '\.\.\.args|\.\.\.rest' },
  @{ Name = "Hardcode TTL (3600/1800/7200)";         Pattern = '\b(3600|1800|7200)\b' },
  @{ Name = "Hardcode cache pattern docs:list";      Pattern = 'docs:list|groups:list|group_document' },
  @{ Name = "new AuditTrailUploader in method";      Pattern = 'new AuditTrailUploader' },
  @{ Name = "createdSignatures[index] (order assumption)"; Pattern = 'createdSignatures\[index\]|createdSignatures\[0\]' },
  @{ Name = "fileStorage.deleteFile direct";         Pattern = 'fileStorage\.deleteFile' },
  @{ Name = "DOCUMENT_STATUS (legacy)";              Pattern = 'DOCUMENT_STATUS' },
  @{ Name = "silent catch (empty or console only)";  Pattern = 'catch\s*\([^)]*\)\s*\{\s*\}' },
  @{ Name = "TODO/FIXME/HACK comments";              Pattern = 'TODO|FIXME|HACK|XXX' }
)

Write-Host ""
Write-Host "================================================================"
Write-Host "  STATIC AUDIT - MODUL GROUP"
Write-Host "================================================================"

foreach ($check in $checks) {
  Write-Host ""
  Write-Host "--- $($check.Name) ---"
  Write-Host ""

  $hits = $files | Select-String -Pattern $check.Pattern |
    Where-Object { $_.Line -notmatch "^\s*//" -and $_.Line -notmatch "^\s*\*" }

  if ($hits.Count -eq 0) {
    Write-Host "  (bersih)"
  } else {
    $hits | Group-Object Path | ForEach-Object {
      $rel = $_.Name.Replace((Get-Location).Path + "\", "")
      Write-Host "  $rel" -ForegroundColor Yellow
      $_.Group | ForEach-Object {
        Write-Host "     L$($_.LineNumber): $($_.Line.Trim())" -ForegroundColor Gray
      }
    }
    Write-Host "  Total: $($hits.Count) hit(s)"
  }
}

Write-Host ""
Write-Host "================================================================"
Write-Host "  END STATIC AUDIT"
Write-Host "================================================================"