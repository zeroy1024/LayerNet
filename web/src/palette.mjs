import * as radix from '@radix-ui/colors'

// Arco presets, ordered from surfaces to text in each theme.
// https://arco.design/react/docs/palette
// https://github.com/arco-design/arco-design/blob/main/components/style/theme/color/compiled-colors.less
const colors = {
  gray: {
    radix: 'slate',
    light: '#f7f8fa #f2f3f5 #e5e6eb #c9cdd4 #a9aeb8 #86909c #6b7785 #4e5969 #272e3b #1d2129',
    dark:  '#17171a #2e2e30 #484849 #5f5f60 #78787a #929293 #ababac #c5c5c5 #dfdfdf #f6f6f6',
  },
  arcoblue: {
    radix: 'indigo',
    light: '#e8f3ff #bedaff #94bfff #6aa1ff #4080ff #165dff #0e42d2 #072ca6 #031a79 #000d4d',
    dark:  '#000d4d #041b79 #0e32a6 #1d4dd2 #306eff #3c7eff #689fff #93beff #bedaff #eaf4ff',
  },
  blue: {
    radix: 'blue',
    light: '#e8f7ff #c3e7fe #9fd4fd #7bc0fc #57a9fb #3491fa #206ccf #114ba3 #063078 #001a4d',
    dark:  '#001a4d #052f78 #134ca3 #2971cf #4699fa #5aaafb #7dc1fc #a1d5fd #c6e8fe #eaf8ff',
  },
  cyan: {
    radix: 'teal',
    light: '#e8fffb #b7f4ec #89e9e0 #5edfd6 #37d4cf #14c9c9 #0da5aa #07828b #03616c #00424d',
    dark:  '#00424d #06616c #11838b #1fa6aa #30c9c9 #3fd4cf #66dfd7 #90e9e1 #bef4ed #f0fffc',
  },
  green: {
    radix: 'green',
    light: '#e8ffea #aff0b5 #7be188 #4cd263 #23c343 #00b42a #009a29 #008026 #006622 #004d1c',
    dark:  '#004d1c #046625 #0a802d #129a37 #1db440 #27c346 #50d266 #7ee18b #b2f0b7 #ebffec',
  },
  orange: {
    radix: 'orange',
    light: '#fff7e8 #ffe4ba #ffcf8b #ffb65d #ff9a2e #ff7d00 #d25f00 #a64500 #792e00 #4d1b00',
    dark:  '#4d1b00 #793004 #a64b0a #d26913 #ff8b1f #ff9626 #ffb357 #ffcd87 #ffe3b8 #fff7e8',
  },
  red: {
    radix: 'red',
    light: '#ffece8 #fdcdc5 #fbaca3 #f98981 #f76560 #f53f3f #cb272d #a1151e #770813 #4d000a',
    dark:  '#4d000a #770611 #a1161f #cb2e34 #f54e4e #f76965 #f98d86 #fbb0a7 #fdd1ca #fff0ec',
  },
}

function rgb(hex) {
  return hex.slice(1).match(/../g).map(x => parseInt(x,16))
}

function mix(a,b,t) {
  const end = rgb(b)
  return '#' + rgb(a).map((v,i) => Math.round(v+(end[i]-v)*t).toString(16).padStart(2,'0')).join('')
}

export function luminance(hex) {
  const [r,g,b] = rgb(hex).map(v => v/255).map(x => x<=0.04045 ? x/12.92 : ((x+0.055)/1.055)**2.4)
  return 0.2126*r + 0.7152*g + 0.0722*b
}

// Sample the Arco ramp at the lightness of each Radix step.
function sample(stops,target) {
  const i = stops.findIndex(color => luminance(color) >= target)
  if (i < 0) return stops.at(-1)
  if (i === 0) return stops[0]
  const a = stops[i-1], b = stops[i]
  return mix(a,b,(target-luminance(a))/(luminance(b)-luminance(a)))
}

function scale(name,dark) {
  const source = colors[name]
  const base = Object.values(radix[source.radix + (dark ? 'Dark' : '')])
  const light = source.light.split(' ')
  const theme = dark ? source.dark.split(' ') : light
  const neutral = name === 'gray'
  const stops = dark ? [radix.slateDark.slate1,...theme] : ['#ffffff',...theme].reverse()
  return base.map((color,index) => {
    const step = index+1
    const target = luminance(color)
    const swatch = sample(stops,target)
    if (neutral) return dark ? mix(color,swatch,0.5) : swatch

    // Radix 9 is the solid color. Keep Arco 6 stable across themes.
    if (step === 9) return light[5]
    if (step === 10) {
      // Limit the dark primary hover so its white label stays legible.
      const hover = dark ? theme[name === 'arcoblue' ? 4 : 5] : theme[6]
      return mix(light[5],hover,0.5)
    }
    // Leave contrast headroom for small text on tinted and selected surfaces.
    if (step === 11 && !dark) return sample(stops,Math.min(target,0.115))
    if (step >= 11) return swatch

    // Temper saturated Arco backgrounds, especially near black.
    if (dark) return mix(Object.values(radix.slateDark)[index],swatch,0.4)
    // Arco Cyan 6 is brighter than Teal 8. Preserve the lighter Arco border steps.
    if (name === 'cyan' && step >= 6) return light[step-4]
    return name === 'arcoblue' ? swatch : mix(color,swatch,0.5)
  })
}

export function palette(dark) {
  return Object.fromEntries(Object.keys(colors).map(name => [name,scale(name,dark)]))
}

export function paletteCSS() {
  return [false,true].map(dark => {
    const lines = [dark ? ':root.dark {' : ':root {']
    const scales = palette(dark)
    for (const [name,steps] of Object.entries(scales)) {
      const vars = steps.map((hex,i) => `--ln-${name}-${i+1}: ${hex};`)
      for (let i=0; i<vars.length; i+=4) lines.push('  '+vars.slice(i,i+4).join(' '))
    }
    // ECharts parses both the line and its gradient stops again on hover.
    // Resolve the sRGB mix here so it never receives CSS color functions.
    const {arcoblue,green} = scales
    lines.push(`  --plot-up: ${dark ? arcoblue[10] : mix(arcoblue[8],arcoblue[7],0.25)};`)
    lines.push(`  --plot-down: ${green[dark ? 10 : 9]};`)
    return [...lines,'}'].join('\n')
  }).join('\n\n')
}

if (import.meta.main) console.log(paletteCSS())
