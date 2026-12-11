/**
 * Ad-hoc signs the unpacked macOS app bundle before DMG creation.
 *
 * Passed via `-c.afterPack=./scripts/after-pack-adhoc-sign.cjs` alongside `-c.mac.identity=null`
 * in unsigned CI builds so Apple Silicon receives a valid on-disk signature without risking
 * electron-builder matching a local keychain certificate whose name contains `-`.
 */
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const appPath = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' })
}
