// Keep shared controls and styling decisions out of individual screens.
import assert from 'node:assert/strict'
import {glob, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {luminance, palette, paletteCSS} from '../src/palette.mjs'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const read = path => readFile(join(src, path), 'utf8')
const tokens = await read('tokens.css')
assert.ok(tokens.includes(paletteCSS()), 'tokens.css 色阶与 src/palette.mjs 的输出不一致')
for (const dark of [false,true]) {
  const scales = palette(dark)
  for (const [name,steps] of Object.entries(scales)) {
    const label = name + (dark ? ' 深色' : ' 浅色')
    assert.equal(steps.length,12,label)
    const values = steps.map(luminance)
    for (let i=1; i<values.length; i++) {
      assert.ok(dark ? values[i]>values[i-1] : values[i]<values[i-1], label+' 第 '+(i+1)+' 阶亮度顺序')
    }
    const [low,high] = [values[3],values[10]].sort((a,b)=>a-b)
    assert.ok((high+0.05)/(low+0.05)>=4.5,label+' 着色背景与文字对比度')
  }
  for (const color of scales.arcoblue.slice(8,10)) {
    assert.ok(1.05/(luminance(color)+0.05)>=4.5,'主按钮白字对比度')
  }
}
assert.match(tokens, /--s1:\s*4px;/)
const style=await read('style.css')
assert.match(style,/--spacing:\s*var\(--s1\)/)
assert.match(style,/@import "tailwindcss" source\(none\);/,'自动扫描会使 CSS 依赖前一次 dist 内容')
assert.deepEqual([...style.matchAll(/@source "([^"]+)"/g)].map(match=>match[1]),['./','../index.html'])
const registry = JSON.parse(await read('../components.json'))
assert.equal(registry.iconLibrary, 'lucide')
assert.equal(registry.style, 'base-mira')

const entry = await read('components/ui.tsx')
assert.doesNotMatch(entry, /@base-ui\/|@radix-ui\//, '共享入口仅导出本地 shadcn 组件')
for (const name of ['select','combobox','tabs','dropdown-menu','progress']) {
  const primitive = name==='dropdown-menu' ? 'menu' : name
  assert.match(await read('components/ui/'+name+'.tsx'), new RegExp('@base-ui/react/'+primitive+'["\']'))
}
for await (const path of glob('**/*.{css,tsx}', {cwd:src})) {
  const source = await read(path)
  if (path.endsWith('.css')) {
    if (path === 'tokens.css') continue
    assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i,
      path+' · 颜色需在 tokens.css 中定义')
    assert.doesNotMatch(source, /\b(?:margin|padding|gap|row-gap|column-gap)(?:-[a-z-]+)?\s*:[^;{}]*\d(?:px|rem)\b/,
      path+' · 布局间距需引用间距变量')
    continue
  }
  assert.doesNotMatch(source, /<(?:svg|path|IconPlaceholder)\b/, path+' · 请从 lucide-react 引入图标')
  assert.doesNotMatch(source, /\bNativeSelect\w*\b|native-select|<(?:select|option|optgroup|datalist)\b|\slist\s*=/,
    path+' · 固定选项使用 Select，搜索、输入或多选使用 Combobox')
  if (path.startsWith('components/ui/')) {
    const name = path.split('/').at(-1).slice(0,-4)
    assert.ok(entry.includes("'./ui/"+name+"'"), path+' · 缺少公共导出')
    assert.ok(source.startsWith('// shadcn/ui · base-mira · https://ui.shadcn.com/r/styles/base-mira/'+name+'.json\n'),
      path+' · 共享组件须记录对应的 shadcn Base UI 注册表来源')
    continue
  }
  if (path === 'components/ui.tsx') continue
  assert.doesNotMatch(source, /<(?:AlertDialog|Dialog|Sheet)\b[^>]*\sopen(?:\s|=\{true\})/,
    path+' · 弹层需要经过受控的打开和关闭阶段')
  for (const [cell] of source.matchAll(/<TableCell\b[^>]*\bdata-kind=["']actions["'][^>]*>[\s\S]*?<\/TableCell>/g)) {
    assert.doesNotMatch(cell, /<Button\b/, path+' · 表格操作使用 TableAction，保留图标、配色和提示')
  }
  for (const [tag] of source.matchAll(/<FieldDescription\b[^>]*>/g)) {
    assert.match(tag, /\sid=/, path+' · 字段说明需要提供可关联的 id')
  }
  assert.doesNotMatch(source,
    /<(?:button|input|textarea|label|dialog|fieldset|legend|details|summary|table|thead|tbody|tr|td|th)\b|\brole=["'](?:button|combobox|listbox|option|switch|checkbox|dialog|tooltip|menu|menuitem|radio|tab|tablist|tabpanel|progressbar)["']/,
    path+' · 使用共享 UI 组件')
  assert.doesNotMatch(source, /<(?:[a-z]\w*|Button|TableHead|TableCell|ComboboxTrigger)\b[^>]*\stitle\s*=/,
    path+' · 悬浮提示使用 Tooltip')
  assert.doesNotMatch(source, /from ['"](?:@base-ui\/|@radix-ui\/|[^'"]*components\/ui\/|\.\.?\/ui\/)/,
    path+' · 请从 @/components/ui 引入控件')
}
console.log('✓ shadcn Base UI 来源和入口、选择控件、Lucide 图标、颜色与间距变量检查通过')
