// Cek siapa yang masih import dari src/services/*.
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const servicesDir = path.join(rootDir, "src/services");

// 1. Daftar semua file di services/
const serviceFiles = fs
  .readdirSync(servicesDir)
  .filter((f) => f.endsWith(".js"));

// 2. Semua file JS di src/, scripts/, __test__/, root
const searchDirs = ["src", "scripts", "__test__"];
const allFiles = [];
for (const dir of searchDirs) {
  const full = path.join(rootDir, dir);
  if (fs.existsSync(full)) walkDir(full, allFiles);
}

function walkDir(dir, result) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkDir(full, result);
    else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
      result.push(full);
    }
  }
}

// 3. Untuk tiap service file, cari siapa yang import
console.log("");
console.log("================================================================");
console.log("  AUDIT SERVICES USAGE");
console.log("================================================================");
console.log(`  File di services/: ${serviceFiles.length}`);
console.log(`  File yang di-scan: ${allFiles.length}`);
console.log("");

const results = [];

for (const serviceFile of serviceFiles) {
  const baseName = path.basename(serviceFile, ".js");
  const servicePath = `services/${serviceFile}`;
  const servicePathNoExt = `services/${baseName}`;

  const usages = [];

  for (const file of allFiles) {
    // Skip file di dalam services/ sendiri (self-reference)
    if (file.includes(`${path.sep}services${path.sep}`)) continue;

    const content = fs.readFileSync(file, "utf8");
    const lines = content.split("\n");

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*\/\//.test(line) || /^\s*\*/.test(line)) continue;

      if (
        line.includes(servicePath) ||
        line.includes(servicePathNoExt)
      ) {
        usages.push({
          file: path.relative(rootDir, file),
          line: i + 1,
          content: line.trim(),
        });
      }
    }
  }

  results.push({
    service: serviceFile,
    usages,
  });
}

// 4. Print hasil
let deadCount = 0;
let usedCount = 0;

for (const { service, usages } of results) {
  console.log("----------------------------------------------------------------");
  console.log(`[SERVICE] ${service}`);

  if (usages.length === 0) {
    console.log("   STATUS: DEAD CODE (tidak ada yang import)");
    deadCount++;
  } else {
    console.log(`   STATUS: MASIH DIPAKAI (${usages.length} hit)`);
    usedCount++;
    for (const u of usages) {
      console.log(`     -> ${u.file}:${u.line}`);
      console.log(`        ${u.content}`);
    }
  }
  console.log("");
}

console.log("================================================================");
console.log(`  RINGKASAN`);
console.log(`  Dead code     : ${deadCount} file`);
console.log(`  Masih dipakai : ${usedCount} file`);
console.log("================================================================");