/**
 * 生成 icons/icon{16,32,48,128}.png 与 icons/icon.svg。
 * 原理：把内联 SVG 包进一个无背景 HTML，用本机 Edge / Chrome 无头截图，
 * 借助浏览器自身的矢量渲染得到边缘平滑的 PNG。
 *
 * 用法：node scripts/generate-icons.mjs
 * 可用环境变量 EDGE_PATH / CHROME_PATH 指定浏览器可执行文件。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ICON_DIR = path.join(ROOT, 'icons');
const SIZES = [16, 32, 48, 128];

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="bg" x1="14" y1="8" x2="114" y2="122" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#1D6F60"/>
      <stop offset="0.52" stop-color="#0F463D"/>
      <stop offset="1" stop-color="#082A25"/>
    </linearGradient>
    <linearGradient id="shield" x1="40" y1="22" x2="88" y2="108" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="0.48" stop-color="#D8F9EE"/>
      <stop offset="1" stop-color="#86E2CC"/>
    </linearGradient>
    <radialGradient id="glow" cx="0" cy="0" r="1" gradientTransform="translate(104 22) rotate(132) scale(82)" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#7FE8D1" stop-opacity="0.5"/>
      <stop offset="1" stop-color="#7FE8D1" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="clip"><rect width="128" height="128" rx="29"/></clipPath>
  </defs>
  <g clip-path="url(#clip)">
    <rect width="128" height="128" fill="url(#bg)"/>
    <rect width="128" height="128" fill="url(#glow)"/>
    <circle cx="111" cy="17" r="35" fill="none" stroke="#B9F5E7" stroke-opacity="0.13" stroke-width="1.5"/>
    <circle cx="111" cy="17" r="51" fill="none" stroke="#B9F5E7" stroke-opacity="0.07" stroke-width="1.5"/>
    <path d="M64 19.5c11.9 7.5 23.6 11.2 36.8 12.4v27.2c0 22.6-13.9 38.5-36.8 49-22.9-10.5-36.8-26.4-36.8-49V31.9C40.4 30.7 52.1 27 64 19.5Z" fill="url(#shield)"/>
    <path d="M64 27.1c9.8 5.9 19.5 9.3 29.6 11v21.4c0 18-10.5 31-29.6 40.3-19.1-9.3-29.6-22.3-29.6-40.3V38.1c10.1-1.7 19.8-5.1 29.6-11Z" fill="none" stroke="#0C4A40" stroke-opacity="0.12" stroke-width="2"/>
    <path d="M64 37.5c2.8 13.8 9.3 20.3 23.4 23.5C73.3 64.2 66.8 70.7 64 84.5 61.2 70.7 54.7 64.2 40.6 61 54.7 57.8 61.2 51.3 64 37.5Z" fill="#0E4E43"/>
    <circle cx="83" cy="45" r="4.6" fill="#2BBFA4"/>
  </g>
</svg>`;

function findBrowser() {
  const candidates = [
    process.env.EDGE_PATH,
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error('找不到 Edge / Chrome，请设置环境变量 EDGE_PATH 或 CHROME_PATH 后重试。');
    process.exit(1);
  }

  await writeFile(path.join(ICON_DIR, 'icon.svg'), `${SVG}\n`, 'utf8');

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'jingmu-icons-'));
  const pagePath = path.join(tmpDir, 'icon.html');

  try {
    for (const size of SIZES) {
      const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:${size}px;height:${size}px;overflow:hidden;background:transparent;}
svg{display:block;width:${size}px;height:${size}px;}
</style></head><body>${SVG}</body></html>`;
      await writeFile(pagePath, html, 'utf8');

      const outputPath = path.join(ICON_DIR, `icon${size}.png`);
      const profileDir = path.join(tmpDir, `profile-${size}`);
      const args = [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--default-background-color=00000000',
        '--force-device-scale-factor=1',
        `--window-size=${size},${size}`,
        `--user-data-dir=${profileDir}`,
        `--screenshot=${outputPath}`,
        pathToFileURL(pagePath).href,
      ];
      const result = spawnSync(browser, args, { encoding: 'utf8', timeout: 60000 });
      if (result.status !== 0) {
        throw new Error(`渲染 ${size}px 图标失败：${result.stderr || result.stdout}`);
      }
      const png = await readFile(outputPath);
      const width = png.readUInt32BE(16);
      const height = png.readUInt32BE(20);
      if (width !== size || height !== size) {
        throw new Error(`图标尺寸不符：期望 ${size}×${size}，实际 ${width}×${height}`);
      }
      console.log(`已生成 icons/icon${size}.png (${width}×${height}, ${png.length} 字节)`);
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

await main();
