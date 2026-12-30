/**
 * 微信开发者工具“构建 npm”会把 tdesign-miniprogram 整包复制到 miniprogram_npm（约 1.5 MB）。
 * 这个项目只用到少量组件，构建后运行本脚本，仅保留实际用到的组件，降低主包体积。
 *
 *   npm run prune:tdesign
 *
 * 页面里新增 t-xxx 组件时，记得把对应目录加进 KEEP_COMPONENTS。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageDir = path.join(root, 'miniprogram_npm', 'tdesign-miniprogram')
const KEEP_COMPONENTS = ['button', 'icon', 'loading', 'tag', 'segmented', 'notice-bar', 'common']

if (!fs.existsSync(packageDir)) {
  console.error('找不到 miniprogram_npm/tdesign-miniprogram，请先在微信开发者工具中执行“构建 npm”。')
  process.exit(1)
}

let removed = 0
for (const entry of fs.readdirSync(packageDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  if (entry.name === 'miniprogram_npm') continue
  if (KEEP_COMPONENTS.includes(entry.name)) continue
  fs.rmSync(path.join(packageDir, entry.name), { recursive: true, force: true })
  removed += 1
}

// 组件编译后仍 import "tslib"，构建产物把它放在 tdesign-miniprogram/miniprogram_npm 下。
const nestedDir = path.join(packageDir, 'miniprogram_npm')
if (fs.existsSync(nestedDir)) {
  for (const entry of fs.readdirSync(nestedDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (entry.name === 'tslib') continue
    fs.rmSync(path.join(nestedDir, entry.name), { recursive: true, force: true })
  }
}

function totalBytes(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
    const full = path.join(dir, entry.name)
    return sum + (entry.isDirectory() ? totalBytes(full) : fs.statSync(full).size)
  }, 0)
}

const kb = Math.round(totalBytes(path.join(root, 'miniprogram_npm')) / 1024)
console.log(`已清理 ${removed} 个未使用的组件目录，miniprogram_npm 当前约 ${kb} KB。`)
