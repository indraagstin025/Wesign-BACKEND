<#
.SYNOPSIS
    Analisis dependensi fitur Package Backend-DigiSign.
    Fitur:
    - Static import traversal (rekursif)
    - DI container resolution (var+new, alias, inline new)
    - Auto-classification (Package-Specific / Shared-* / Middleware / dst)

.EXAMPLE
    .\cekpackage.ps1 -ProjectRoot "C:\Proyek\Backend-DigiSign" `
                     -IncludeExternal -OutputCsv "out.csv"
#>

#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot,

    [string[]]$RootFiles = @(
        "src\application\packages\PackageUseCases.js",
        "src\controllers\packageController.js",
        "src\routes\packageRoutes.js"
    ),

    [string]$ContainerFile = "src\container.js",
    [int]$MaxDepth = 15,
    [switch]$IncludeExternal,
    [string]$OutputCsv
)

$ErrorActionPreference = 'Stop'

$ProjectRoot = (Resolve-Path -Path $ProjectRoot).Path.TrimEnd('\')
Write-Host "Project root : $ProjectRoot" -ForegroundColor Cyan

$script:Visited   = @{}
$script:ResultSet = New-Object System.Collections.Generic.List[object]
$script:External  = New-Object System.Collections.Generic.List[object]

# =====================================================================
#  UTIL
# =====================================================================
function Read-FileText {
    param([string]$File)
    try   { return Get-Content -LiteralPath $File -Raw -ErrorAction Stop }
    catch { return $null }
}

function Get-ImportSpecifiers {
    param([string]$File)
    $content = Read-FileText -File $File
    if (-not $content) { return @() }
    $regex = @'
(?sx)
(?:import|export)\s+
(?:
    (?:[^'"`]*?\s+from\s+)?
    |
    (?:type\s+)?
)
['"]([^'"]+)['"]
'@
    $ms = [regex]::Matches($content, $regex)
    $specs = New-Object System.Collections.Generic.List[string]
    foreach ($m in $ms) {
        $v = $m.Groups[1].Value
        if ($v) { $specs.Add($v) }
    }
    return $specs | Select-Object -Unique
}

function Resolve-ImportPath {
    param([string]$FromFile, [string]$Spec)
    if ([string]::IsNullOrWhiteSpace($Spec)) { return $null }
    if (-not ($Spec.StartsWith(".") -or $Spec.StartsWith("/"))) {
        return [PSCustomObject]@{ IsExternal = $true; Specifier = $Spec }
    }
    $baseDir = [System.IO.Path]::GetDirectoryName($FromFile)
    if ([string]::IsNullOrEmpty($baseDir)) { return $null }
    try {
        $resolved = [System.IO.Path]::GetFullPath(
            [System.IO.Path]::Combine($baseDir, $Spec))
    } catch { return $null }
    $candidates = @(
        $resolved,
        "$resolved.js", "$resolved.mjs", "$resolved.cjs",
        (Join-Path $resolved "index.js"),
        (Join-Path $resolved "index.mjs"),
        (Join-Path $resolved "index.cjs")
    )
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c -PathType Leaf) {
            return [PSCustomObject]@{
                IsExternal = $false
                Path       = (Resolve-Path -LiteralPath $c).Path
            }
        }
    }
    return $null
}

# =====================================================================
#  AUTO-CLASSIFICATION
# =====================================================================
function Get-FileCategory {
    param([string]$Rel)
    switch -Regex ($Rel) {
        '^src\\application\\packages\\'                            { return 'Package-Specific' }
        '^src\\controllers\\packageController\.js$'                { return 'Package-Specific' }
        '^src\\routes\\packageRoutes\.js$'                         { return 'Package-Specific' }
        '^src\\repository\\prisma\\PrismaPackageRepository\.js$'   { return 'Package-Specific' }
        '^src\\repository\\interface\\PackageRepository\.js$'      { return 'Package-Specific' }

        '^src\\controllers\\'                                      { return 'Presentation' }
        '^src\\routes\\'                                           { return 'Presentation' }
        '^src\\middleware\\'                                       { return 'Middleware' }

        '^src\\repository\\prisma\\PrismaUser'                     { return 'Shared-Repo' }
        '^src\\repository\\prisma\\'                               { return 'Shared-Repo' }
        '^src\\repository\\interface\\'                            { return 'Shared-Repo' }

        '^src\\infrastructure\\'                                   { return 'Shared-Infra' }
        '^src\\domain\\'                                           { return 'Shared-Domain' }
        '^src\\application\\'                                      { return 'Shared-UseCase' }
        '^src\\lib\\'                                              { return 'Shared-Lib' }
        '^src\\config\\'                                           { return 'Config' }
        '^src\\errors\\'                                           { return 'Error' }
        '^src\\utils\\'                                            { return 'Utility' }
        default                                                    { return 'Other' }
    }
}

function Add-ResultFile {
    param([string]$FullPath, [int]$Depth, [string]$Source, [string]$Via = "")
    if ([string]::IsNullOrWhiteSpace($FullPath)) { return $false }
    if ($script:Visited.ContainsKey($FullPath))  { return $false }
    $script:Visited[$FullPath] = $true
    $rel = $FullPath.Substring($ProjectRoot.Length).TrimStart('\')
    $script:ResultSet.Add([PSCustomObject]@{
        Depth    = $Depth
        Source   = $Source
        Via      = $Via
        Category = Get-FileCategory -Rel $rel
        File     = $rel
        Full     = $FullPath
    }) | Out-Null
    return $true
}

function Walk-File {
    param([string]$File, [int]$Depth, [string]$Source = 'import')
    if ($Depth -gt $MaxDepth) { return }
    if (-not (Test-Path -LiteralPath $File)) { return }
    $full = (Resolve-Path -LiteralPath $File).Path
    $isNew = Add-ResultFile -FullPath $full -Depth $Depth -Source $Source
    if (-not $isNew) { return }
    foreach ($spec in (Get-ImportSpecifiers -File $full)) {
        $resolved = Resolve-ImportPath -FromFile $full -Spec $spec
        if ($null -eq $resolved) { continue }
        if ($resolved.IsExternal) {
            if ($IncludeExternal) {
                $rel = $full.Substring($ProjectRoot.Length).TrimStart('\')
                $script:External.Add([PSCustomObject]@{
                    From = $rel; Specifier = $resolved.Specifier
                }) | Out-Null
            }
            continue
        }
        Walk-File -File $resolved.Path -Depth ($Depth + 1) -Source $Source
    }
}

# =====================================================================
#  Build class index — semua pola export
# =====================================================================
function Build-ClassIndex {
    param([string]$SrcDir)
    $index = @{}
    $files = Get-ChildItem -LiteralPath $SrcDir -Recurse -Filter "*.js" -File `
                           -ErrorAction SilentlyContinue

    foreach ($f in $files) {
        $text = Read-FileText -File $f.FullName
        if (-not $text) { continue }

        # Pola 1: inline export
        $patternsInline = @(
            '(?m)^\s*export\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)',
            '(?m)^\s*export\s+(?:default\s+)?function\s+([A-Za-z_$][\w$]*)',
            '(?m)^\s*export\s+(?:default\s+)?const\s+([A-Za-z_$][\w$]*)\s*=',
            '(?m)^\s*export\s+(?:default\s+)?let\s+([A-Za-z_$][\w$]*)\s*='
        )
        foreach ($rx in $patternsInline) {
            foreach ($m in [regex]::Matches($text, $rx)) {
                $name = $m.Groups[1].Value
                if (-not $index.ContainsKey($name)) {
                    $index[$name] = $f.FullName
                }
            }
        }

        # Pola 2: local declaration + export default / export list
        $rxLocalClass = '(?m)^\s*(?:class|function)\s+([A-Za-z_$][\w$]*)'
        $localNames = @()
        foreach ($m in [regex]::Matches($text, $rxLocalClass)) {
            $localNames += $m.Groups[1].Value
        }
        if ($localNames.Count -eq 0) { continue }

        # export default IdentifierName;
        $rxExpDefault = '(?m)^\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*;?'
        foreach ($m in [regex]::Matches($text, $rxExpDefault)) {
            $name = $m.Groups[1].Value
            if ($localNames -contains $name -and -not $index.ContainsKey($name)) {
                $index[$name] = $f.FullName
            }
        }

        # export { Foo as default };
        $rxExpDefaultAlias = '(?m)^\s*export\s*\{\s*([A-Za-z_$][\w$]*)\s+as\s+default\s*\}\s*;?'
        foreach ($m in [regex]::Matches($text, $rxExpDefaultAlias)) {
            $name = $m.Groups[1].Value
            if ($localNames -contains $name -and -not $index.ContainsKey($name)) {
                $index[$name] = $f.FullName
            }
        }

        # export { Foo, Bar as Baz };
        $rxExpList = '(?m)^\s*export\s*\{([^}]+)\}\s*;?'
        foreach ($m in [regex]::Matches($text, $rxExpList)) {
            $body = $m.Groups[1].Value
            foreach ($part in ($body -split ',')) {
                $token = $part.Trim()
                if ([string]::IsNullOrEmpty($token)) { continue }
                $asMatch = [regex]::Match($token, '^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$')
                if ($asMatch.Success) {
                    $localName  = $asMatch.Groups[1].Value
                    $exportName = $asMatch.Groups[2].Value
                    if ($localNames -contains $localName -and -not $index.ContainsKey($exportName)) {
                        $index[$exportName] = $f.FullName
                    }
                }
                elseif ($token -match '^[A-Za-z_$][\w$]*$') {
                    if ($localNames -contains $token -and -not $index.ContainsKey($token)) {
                        $index[$token] = $f.FullName
                    }
                }
            }
        }
    }
    return $index
}

# =====================================================================
#  Container dep map — FIXED (tanpa lookahead, tanpa escape })
# =====================================================================
function Get-ContainerDepMap {
    param([string]$ContainerPath, [hashtable]$ClassIndex)
    $map = @{}
    if (-not (Test-Path -LiteralPath $ContainerPath)) {
        Write-Host "  [warn] container.js tidak ditemukan: $ContainerPath" -ForegroundColor DarkYellow
        return $map
    }
    $text = Read-FileText -File $ContainerPath
    if (-not $text) { return $map }

    # [1] const X = new Y(  →  X → Y
    $varToClass = @{}
    $rxVarNew = '(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Za-z_$][\w$]*)\s*\('
    foreach ($m in [regex]::Matches($text, $rxVarNew)) {
        $varToClass[$m.Groups[1].Value] = $m.Groups[2].Value
    }
    foreach ($k in $varToClass.Keys) { $map[$k] = $varToClass[$k] }

    # [2] Unified alias/inline: depName: identifier  OR  depName: new ClassName
    #     Regex simpel, tanpa lookahead, tanpa escape } / ) di char class.
    $rxAlias = '(\w+)\s*:\s*(?:new\s+)?([A-Za-z_$][\w$]*)'
    foreach ($m in [regex]::Matches($text, $rxAlias)) {
        $dep   = $m.Groups[1].Value
        $ident = $m.Groups[2].Value
        if ($map.ContainsKey($dep)) { continue }
        if ($varToClass.ContainsKey($ident)) { $map[$dep] = $varToClass[$ident]; continue }
        if ($ClassIndex.ContainsKey($ident))  { $map[$dep] = $ident }
    }
    return $map
}

# =====================================================================
#  Constructor deps
# =====================================================================
function Get-ConstructorDeps {
    param([string]$File)
    $text = Read-FileText -File $File
    if (-not $text) { return @() }
    $rx = 'constructor\s*\(\s*\{([\s\S]*?)\}\s*(?:=\s*\{[^}]*\})?\s*\)\s*\{'
    $ms = [regex]::Matches($text, $rx)
    $deps = New-Object System.Collections.Generic.List[string]
    foreach ($m in $ms) {
        $body = $m.Groups[1].Value
        foreach ($part in ($body -split ',')) {
            $token = ($part -split '=')[0].Trim()
            $token = ($token -split ':')[0].Trim()
            if ($token -match '^[A-Za-z_$][\w$]*$') {
                if (-not $deps.Contains($token)) { $deps.Add($token) }
            }
        }
    }
    return $deps
}

# =====================================================================
#  MAIN
# =====================================================================
Write-Host ""
Write-Host "[1/4] Static import scan..." -ForegroundColor Yellow

$missingRoots = New-Object System.Collections.Generic.List[string]
$foundAny = $false
foreach ($rel in $RootFiles) {
    $full = Join-Path $ProjectRoot $rel
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
        $missingRoots.Add($rel) | Out-Null
        continue
    }
    $foundAny = $true
    Write-Host "  → $rel" -ForegroundColor DarkGray
    Walk-File -File $full -Depth 0 -Source 'import'
}
if (-not $foundAny) { Write-Error "Tidak ada root file."; exit 1 }

Write-Host ""
Write-Host "[2/4] Building class index..." -ForegroundColor Yellow
$srcDir = Join-Path $ProjectRoot "src"
$classIndex = Build-ClassIndex -SrcDir $srcDir
Write-Host ("  Ditemukan {0} exported symbol" -f $classIndex.Count) -ForegroundColor DarkGray

Write-Host ""
Write-Host "[3/4] Parsing DI container..." -ForegroundColor Yellow
$containerPath = Join-Path $ProjectRoot $ContainerFile
$containerMap = Get-ContainerDepMap -ContainerPath $containerPath -ClassIndex $classIndex
Write-Host ("  Ditemukan {0} mapping dependency" -f $containerMap.Count) -ForegroundColor DarkGray

Write-Host "  Sampel mapping:" -ForegroundColor DarkGray
$containerMap.Keys | Sort-Object | Select-Object -First 15 | ForEach-Object {
    Write-Host ("    {0,-24} → {1}" -f $_, $containerMap[$_]) -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "[4/4] DI resolution..." -ForegroundColor Yellow

$diAdded = 0
$iteration = 0
$queue = New-Object System.Collections.Generic.Queue[string]
foreach ($row in $script:ResultSet) { $queue.Enqueue($row.Full) }

while ($queue.Count -gt 0) {
    $iteration++
    $file = $queue.Dequeue()
    if (-not (Test-Path -LiteralPath $file)) { continue }

    $parentDepth = ($script:ResultSet |
        Where-Object { $_.Full -eq $file } |
        Select-Object -First 1 -ExpandProperty Depth)
    if ($null -eq $parentDepth) { $parentDepth = 0 }

    $deps = Get-ConstructorDeps -File $file
    if ($deps.Count -eq 0) { continue }

    foreach ($dep in $deps) {
        if (-not $containerMap.ContainsKey($dep)) { continue }
        $clsName = $containerMap[$dep]
        if (-not $classIndex.ContainsKey($clsName)) { continue }
        $depFilePath = $classIndex[$clsName]

        $wasNew = Add-ResultFile -FullPath $depFilePath -Depth ($parentDepth + 1) `
                                 -Source 'di' -Via $dep
        if ($wasNew) {
            $diAdded++
            $rel = $depFilePath.Substring($ProjectRoot.Length).TrimStart('\')
            Write-Host ("  + [di] {0}" -f $rel) -ForegroundColor DarkCyan
            Write-Host ("         ← via '{0}'" -f $dep) -ForegroundColor DarkGray

            foreach ($spec in (Get-ImportSpecifiers -File $depFilePath)) {
                $r = Resolve-ImportPath -FromFile $depFilePath -Spec $spec
                if ($null -eq $r) { continue }
                if ($r.IsExternal) {
                    if ($IncludeExternal) {
                        $script:External.Add([PSCustomObject]@{
                            From = $rel; Specifier = $r.Specifier
                        }) | Out-Null
                    }
                    continue
                }
                if (-not $script:Visited.ContainsKey($r.Path)) {
                    Walk-File -File $r.Path -Depth ($parentDepth + 2) -Source 'di'
                }
            }
            $queue.Enqueue($depFilePath)
        }
    }
}

# ── OUTPUT ───────────────────────────────────────────────────────
$ordered = $script:ResultSet | Sort-Object Category, Depth, File

Write-Host ""
Write-Host "=== FILE YANG DIPAKAI FITUR PACKAGE ===" -ForegroundColor Green
$ordered | Format-Table -Property Depth, Source, Category, File -AutoSize

Write-Host ""
Write-Host ("Total file          : {0}" -f $ordered.Count) -ForegroundColor Green
Write-Host ("  via static import : {0}" -f ($ordered | Where-Object { $_.Source -eq 'import' }).Count) -ForegroundColor Green
Write-Host ("  via DI container  : {0}" -f ($ordered | Where-Object { $_.Source -eq 'di' }).Count) -ForegroundColor Green

Write-Host ""
Write-Host "=== BREAKDOWN PER CATEGORY ===" -ForegroundColor Green
$ordered |
    Group-Object -Property Category |
    Sort-Object Count -Descending |
    Select-Object Count, Name |
    Format-Table -AutoSize

Write-Host ""
Write-Host "=== PACKAGE-SPECIFIC (file inti fitur) ===" -ForegroundColor Green
$ordered |
    Where-Object { $_.Category -eq 'Package-Specific' } |
    Select-Object Depth, Source, File |
    Format-Table -AutoSize

Write-Host ""
Write-Host "=== SHARED DEPENDENCIES ===" -ForegroundColor Green
$ordered |
    Where-Object { $_.Category -notin @('Package-Specific','Other') } |
    Group-Object -Property Category |
    Sort-Object Name |
    ForEach-Object {
        Write-Host ""
        Write-Host ("  [{0}] — {1} file" -f $_.Name, $_.Count) -ForegroundColor Yellow
        $_.Group | Select-Object -ExpandProperty File |
            ForEach-Object { Write-Host "    - $_" -ForegroundColor Gray }
    }

if ($IncludeExternal -and $script:External.Count -gt 0) {
    Write-Host ""
    Write-Host "=== NPM PAKET EKSTERNAL ===" -ForegroundColor Green
    $script:External |
        Select-Object -ExpandProperty Specifier -Unique |
        Sort-Object | Format-Table -AutoSize
}

if ($OutputCsv) {
    $ordered |
        Select-Object Depth, Source, Via, Category, File |
        Export-Csv -Path $OutputCsv -NoTypeInformation -Encoding UTF8
    Write-Host ""
    Write-Host "Hasil diekspor ke: $OutputCsv" -ForegroundColor Cyan
}

if ($missingRoots.Count -gt 0) {
    Write-Host ""
    Write-Host "Root file berikut tidak ditemukan:" -ForegroundColor DarkYellow
    foreach ($m in $missingRoots) { Write-Host "  - $m" -ForegroundColor DarkYellow }
}