/** Physical macOS virtual key codes. No typed characters are needed from the event tap. */
const keys = new Map<string, number>(
  Object.entries({
    a: 0,
    s: 1,
    d: 2,
    f: 3,
    h: 4,
    g: 5,
    z: 6,
    x: 7,
    c: 8,
    v: 9,
    b: 11,
    q: 12,
    w: 13,
    e: 14,
    r: 15,
    y: 16,
    t: 17,
    '1': 18,
    '2': 19,
    '3': 20,
    '4': 21,
    '6': 22,
    '5': 23,
    '=': 24,
    '9': 25,
    '7': 26,
    '-': 27,
    '8': 28,
    '0': 29,
    ']': 30,
    o: 31,
    u: 32,
    '[': 33,
    i: 34,
    p: 35,
    return: 36,
    enter: 36,
    l: 37,
    j: 38,
    "'": 39,
    k: 40,
    ';': 41,
    '\\': 42,
    ',': 43,
    '/': 44,
    n: 45,
    m: 46,
    '.': 47,
    tab: 48,
    space: 49,
    '`': 50,
    backspace: 51,
    home: 115,
    pageup: 116,
    delete: 117,
    end: 119,
    pagedown: 121,
    left: 123,
    right: 124,
    down: 125,
    up: 126,
    f1: 122,
    f2: 120,
    f3: 99,
    f4: 118,
    f5: 96,
    f6: 97,
    f7: 98,
    f8: 100,
    f9: 101,
    f10: 109,
    f11: 103,
    f12: 111,
    f13: 105,
    f14: 107,
    f15: 113,
    f16: 106,
    f17: 64,
    f18: 79,
    f19: 80,
    f20: 90,
  }),
)

// The AppKit shortcut recorder reads physical key codes, never text. Supply
// the same canonical spelling that this parser will subsequently validate.
export const shortcutKeyNames = Object.fromEntries(
  [...keys].filter(([name]) => name !== 'enter').map(([name, code]) => [
    code,
    name[0].toUpperCase() + name.slice(1),
  ]),
)

// Only the chosen modifier bits in CGEventFlags participate in matching.
const modifiers = [
  { aliases: ['shift'], left: 56, right: 60, mask: 1 << 17 },
  { aliases: ['control', 'ctrl'], left: 59, right: 62, mask: 1 << 18 },
  { aliases: ['alt', 'option', 'opt'], left: 58, right: 61, mask: 1 << 19 },
  {
    aliases: ['command', 'cmd', 'super', 'meta', 'commandorcontrol', 'cmdorctrl'],
    left: 55,
    right: 54,
    mask: 1 << 20,
  },
  { aliases: ['fn', 'globe'], left: 63, right: 63, mask: 1 << 23 },
]

export type DesktopShortcut = {
  key: number
  modifiers: number
  modifierOnly: boolean
}

/**
 * Accept Electron accelerators and explicit modifier shortcuts. Never register
 * unmodified typing keys, Escape, or an approximation of an unknown chord.
 */
export function parseShortcut(accelerator: string): DesktopShortcut | null {
  const parts = accelerator
    .toLowerCase()
    .split('+')
    .map((part) => part.trim().replaceAll(' ', ''))
  let mask = 0
  let trigger: number | undefined
  let modifierOnly = false
  for (const [index, part] of parts.entries()) {
    const name = part.replace(/^(left|right)/, '')
    const modifier = modifiers.find(({ aliases }) => aliases.includes(name))
    const last = index === parts.length - 1
    if (modifier) {
      // A prefix like RightAlt+D can't be represented by an aggregate flag.
      if ((mask & modifier.mask) !== 0 || (!last && name !== part)) return null
      mask |= modifier.mask
      if (last) {
        if (parts.length === 1 && part === name && modifier.left !== 63) return null
        trigger = part.startsWith('right') ? modifier.right : modifier.left
        modifierOnly = true
      }
    } else {
      if (!last || (!(mask & ~(1 << 17)) && !/^f\d+$/.test(part))) return null
      trigger = keys.get(part)
    }
  }
  return trigger === undefined ? null : { key: trigger, modifiers: mask, modifierOnly }
}
