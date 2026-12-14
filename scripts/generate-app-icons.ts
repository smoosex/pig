/** Build committed application icons (including macOS dynamic Light/Dark Assets.car); packaging itself needs no image tools. */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.platform !== 'darwin') {
  throw new Error('Generating the complete icon set requires macOS xcrun actool, iconutil, rsvg-convert and ImageMagick')
}

const root = resolve(import.meta.dirname, '..')
const build = join(root, 'build')
const rendererAssets = join(root, 'src/renderer/src/assets')
const work = mkdtempSync(join(tmpdir(), 'pig-app-icons-'))
const iconset = join(work, 'Pig.iconset')
const actoolOut = join(work, 'actool')
mkdirSync(build, { recursive: true })
mkdirSync(rendererAssets, { recursive: true })
mkdirSync(iconset)
mkdirSync(actoolOut)

try {
  // 1. Compile resources/Icon.icon into macOS Asset Catalog (build/Assets.car) with Light + Dark appearances
  const iconComposerCopy = join(work, 'Icon.icon')
  execFileSync('cp', ['-R', join(root, 'resources/Icon.icon'), iconComposerCopy], { stdio: 'inherit' })
  execFileSync(
    'xcrun',
    [
      'actool',
      iconComposerCopy,
      '--compile',
      actoolOut,
      '--output-format',
      'human-readable-text',
      '--notices',
      '--warnings',
      '--errors',
      '--output-partial-info-plist',
      join(actoolOut, 'assetcatalog_generated_info.plist'),
      '--app-icon',
      'Icon',
      '--include-all-app-icons',
      '--enable-on-demand-resources',
      'NO',
      '--development-region',
      'en',
      '--target-device',
      'mac',
      '--minimum-deployment-target',
      '13.0',
      '--platform',
      'macosx',
    ],
    { stdio: 'inherit' },
  )
  const compiledCar = join(actoolOut, 'Assets.car')
  if (statSync(compiledCar).size === 0) throw new Error('actool produced an empty Assets.car')
  copyFileSync(compiledCar, join(build, 'Assets.car'))

  // 2. Build static squircle icons for fallback macOS .icns, Linux .png and Windows .ico
  const master = join(work, 'master.png')
  execFileSync('rsvg-convert', ['--width', '1024', '--height', '1024', '--output', master, join(root, 'resources/icon.svg')], { stdio: 'inherit' })
  execFileSync('magick', [master, '-strip', join(build, 'icon.png')], { stdio: 'inherit' })
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const output = join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)
      execFileSync('magick', [master, '-resize', `${size * scale}x${size * scale}`, '-strip', output], { stdio: 'inherit' })
    }
  }
  execFileSync('iconutil', ['--convert', 'icns', '--output', join(build, 'icon.icns'), iconset], { stdio: 'inherit' })
  execFileSync('magick', [master, '-define', 'icon:auto-resize=256,128,64,48,32,16', join(build, 'icon.ico')], { stdio: 'inherit' })

  // 3. Build tight 256px squircle WebP assets (no outer shadow padding) for in-app Light/Dark branding
  for (const [variant, svgFile] of [['light', 'icon.svg'], ['dark', 'icon-dark.svg']] as const) {
    const tightSvg = readFileSync(join(root, 'resources', svgFile), 'utf8')
      .replace('viewBox="0 0 1024 1024"', 'viewBox="98 98 828 828"')
      .replace(' filter="url(#shadow)"', '')
    const svgPath = join(work, `ui-${variant}.svg`)
    const pngPath = join(work, `ui-${variant}.png`)
    writeFileSync(svgPath, tightSvg)
    execFileSync('rsvg-convert', ['--width', '256', '--height', '256', '--output', pngPath, svgPath], { stdio: 'inherit' })
    execFileSync(
      'magick',
      [
        pngPath,
        '-strip',
        '-quality',
        '92',
        '-define',
        'webp:alpha-quality=100',
        '-define',
        'webp:method=6',
        join(rendererAssets, `pig-icon-${variant}.webp`),
      ],
      { stdio: 'inherit' },
    )
  }

  // 4. Build Windows NSIS assisted-installer bitmaps (24-bit uncompressed BMP3: 164x314 sidebar & 150x57 header)
  const sidebarSvg = join(work, 'installer-sidebar.svg')
  const headerSvg = join(work, 'installer-header.svg')
  const sidebarBg = join(work, 'installer-sidebar-bg.png')
  const headerBg = join(work, 'installer-header-bg.png')
  const sidebarIcon = join(work, 'installer-sidebar-icon.png')
  const headerIcon = join(work, 'installer-header-icon.png')
  writeFileSync(
    sidebarSvg,
    `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="328" height="628" viewBox="0 0 328 628">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.25" y2="1">
      <stop offset="0%" stop-color="#f6faf7"/>
      <stop offset="52%" stop-color="#e8f1eb"/>
      <stop offset="100%" stop-color="#d7e5dd"/>
    </linearGradient>
    <radialGradient id="glowTop" cx="50%" cy="32%" r="48%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.92"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glowBottom" cx="15%" cy="94%" r="65%">
      <stop offset="0%" stop-color="#4e8068" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#4e8068" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="328" height="628" fill="url(#bg)"/>
  <rect width="328" height="628" fill="url(#glowTop)"/>
  <rect width="328" height="628" fill="url(#glowBottom)"/>
  <circle cx="52" cy="596" r="144" fill="none" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.5"/>
  <circle cx="52" cy="596" r="102" fill="none" stroke="#4a7a62" stroke-opacity="0.12" stroke-width="1.5"/>
  <circle cx="52" cy="596" r="60" fill="none" stroke="#ffffff" stroke-opacity="0.45" stroke-width="1.5"/>
  <text x="164" y="346" text-anchor="middle" font-family="SF Pro Display, Helvetica Neue, Segoe UI, Arial, sans-serif" font-size="48" font-weight="600" letter-spacing="-1" fill="#1b2b23">Pig</text>
  <rect x="140" y="372" width="48" height="3" rx="1.5" fill="#4a7a62" fill-opacity="0.4"/>
  <text x="164" y="408" text-anchor="middle" font-family="SF Pro Text, Helvetica Neue, Segoe UI, Arial, sans-serif" font-size="20" font-weight="500" letter-spacing="0.4" fill="#51675c">AI Coding Workspace</text>
  <rect x="326" y="0" width="2" height="628" fill="#d0ddd5"/>
</svg>`,
  )
  writeFileSync(
    headerSvg,
    `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="300" height="114" viewBox="0 0 300 114">
  <defs>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#4e8068" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#4e8068" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="300" height="114" fill="#ffffff"/>
  <circle cx="236" cy="57" r="46" fill="url(#halo)"/>
</svg>`,
  )
  execFileSync('rsvg-convert', ['--width', '328', '--height', '628', '--output', sidebarBg, sidebarSvg], { stdio: 'inherit' })
  execFileSync('rsvg-convert', ['--width', '300', '--height', '114', '--output', headerBg, headerSvg], { stdio: 'inherit' })
  execFileSync('magick', [master, '-filter', 'Lanczos', '-resize', '192x192', sidebarIcon], { stdio: 'inherit' })
  execFileSync('magick', [master, '-filter', 'Lanczos', '-resize', '88x88', headerIcon], { stdio: 'inherit' })
  execFileSync(
    'magick',
    [
      sidebarBg, sidebarIcon, '-gravity', 'North', '-geometry', '+0+88', '-composite',
      '-filter', 'Lanczos', '-resize', '164x314!',
      '-background', '#ffffff', '-alpha', 'remove', '-alpha', 'off',
      '-strip', '-type', 'TrueColor', '-compress', 'None',
      `BMP3:${join(build, 'installerSidebar.bmp')}`,
    ],
    { stdio: 'inherit' },
  )
  execFileSync(
    'magick',
    [
      headerBg, headerIcon, '-gravity', 'East', '-geometry', '+20+0', '-composite',
      '-filter', 'Lanczos', '-resize', '150x57!',
      '-background', '#ffffff', '-alpha', 'remove', '-alpha', 'off',
      '-strip', '-type', 'TrueColor', '-compress', 'None',
      `BMP3:${join(build, 'installerHeader.bmp')}`,
    ],
    { stdio: 'inherit' },
  )

  console.log('Generated build/Assets.car, build/icon.{png,icns,ico}, NSIS installer bitmaps and renderer pig-icon-{light,dark}.webp')
} finally {
  rmSync(work, { recursive: true, force: true })
}
