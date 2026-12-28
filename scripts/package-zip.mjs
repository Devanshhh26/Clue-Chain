import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const zipPath = path.join(rootDir, 'cluechain-youtube-playables.zip');

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('dist/index.html not found! Run `npm run build` first.');
  process.exit(1);
}

// 1. Audit bundle files for size limits, relative paths, and forbidden external URLs
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(full);
  }
}
walk(distDir);

let totalBytes = 0;
const issues = [];
for (const file of files) {
  const rel = path.relative(distDir, file).replace(/\\/g, '/');
  const size = fs.statSync(file).size;
  totalBytes += size;
  if (size > 512 * 1024) {
    issues.push(`File exceeds 512 KiB recommended limit: ${rel} (${(size / 1024).toFixed(1)} KiB)`);
  }
  if (/\.(html|js|css|json)$/i.test(file)) {
    const content = fs.readFileSync(file, 'utf8');
    // Check for forbidden absolute asset paths inside HTML
    if (rel === 'index.html') {
      if (/(?:src|href)=["']\/(?!\/)/i.test(content)) {
        issues.push(`Absolute root-relative path detected in ${rel}`);
      }
    }
    // Check for external URLs other than the official YouTube Playables SDK & w3 SVG namespace
    const urls = content.match(/https?:\/\/[^\s"'<>)]+/gi) || [];
    for (const url of urls) {
      if (
        url.startsWith('https://www.youtube.com/game_api/v1') ||
        url.startsWith('http://www.w3.org/2000/svg') ||
        url.startsWith('http://www.w3.org/1999/xlink')
      ) {
        continue;
      }
      issues.push(`Unexpected external URL in ${rel}: ${url}`);
    }
  }
}

const totalKb = (totalBytes / 1024).toFixed(1);
console.log(`\nBundle audit: ${files.length} files, ${totalKb} KiB total (limit: < 5120 KiB)`);
for (const f of files) {
  const rel = path.relative(distDir, f).replace(/\\/g, '/');
  const kb = (fs.statSync(f).size / 1024).toFixed(1);
  console.log(`  - ${rel.padEnd(38)} ${kb} KiB`);
}

if (totalBytes >= 5 * 1024 * 1024) {
  issues.push(`Total bundle exceeds 5 MiB target: ${totalKb} KiB`);
}

if (issues.length > 0) {
  console.error('\nBundle audit FAILED:');
  for (const iss of issues) console.error(`  [ERR] ${iss}`);
  process.exit(1);
}

// 2. Create ZIP with index.html at root using Python's built-in zipfile module
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

const pyScript = `
import os, zipfile
dist = ${JSON.stringify(distDir)}
out = ${JSON.stringify(zipPath)}
with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root, dirs, filenames in os.walk(dist):
        dirs.sort()
        for name in sorted(filenames):
            full = os.path.join(root, name)
            arc = os.path.relpath(full, dist).replace(os.sep, '/')
            zf.write(full, arc)
with zipfile.ZipFile(out, 'r') as zf:
    names = zf.namelist()
    assert 'index.html' in names, 'index.html missing from ZIP root!'
    print('ZIP entries:', names)
`;

execFileSync('python', ['-c', pyScript], { stdio: 'inherit' });
const zipKb = (fs.statSync(zipPath).size / 1024).toFixed(1);
console.log(`\nCreated ${path.basename(zipPath)} (${zipKb} KiB compressed) — index.html verified at root!\n`);
