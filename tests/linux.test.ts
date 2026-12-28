import { strict as assert } from 'node:assert'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { DesktopEvent } from '../src/desktop/index.js'
import { LinuxDesktop, parseX11Shortcut } from '../src/linux/index.js'

test('X11 accepts explicit modified chords and rejects ambiguous or unsafe ones', () => {
  assert.deepEqual(parseX11Shortcut('Control+Shift+Space'), { key: 'space', mask: 5 })
  assert.deepEqual(parseX11Shortcut('Alt+Space'), { key: 'space', mask: 8 })
  assert.deepEqual(parseX11Shortcut('CmdOrCtrl+Shift+D'), { key: 'd', mask: 5 })
  assert.deepEqual(parseX11Shortcut('Super+F12'), { key: 'F12', mask: 64 })
  assert.deepEqual(parseX11Shortcut('F8'), { key: 'F8', mask: 0 })
  for (const invalid of ['a','Ctrl','Shift+D','F21','Ctrl+A+B','Fn','Esc','Alt+Escape','Alt+alt+Space', '+Space']) {
    assert.equal(parseX11Shortcut(invalid), null)
  }
})

test('X11 does not activate on Wayland or claim unavailable editor access', async () => {
  const wayland = process.env.WAYLAND_DISPLAY
  process.env.WAYLAND_DISPLAY = 'synthetic-wayland-0'
  const desktop = new LinuxDesktop(resolve('src/linux'), () => assert.fail('Unexpected global shortcut'))
  try {
    assert.deepEqual(await desktop.configure('Control+Shift+Space'),
      { available: false, accessibility: false, shortcut: false })
    assert.equal(await desktop.capture(), null)
    assert.equal(await desktop.insert('unknown', 'text'), false)
  } finally {
    desktop.dispose()
    if (wayland === undefined) delete process.env.WAYLAND_DISPLAY
    else process.env.WAYLAND_DISPLAY = wayland
  }
})

// Never run this on a user's real display. The opt-in command creates a new X server and session bus.
test('Xvfb hold, release, cancellation, toggle and guarded GTK insertion',
  { skip: process.env.TEST_DICTATION_XVFB !== '1', timeout: 20_000 }, async t => {
  const x = (...args:string[]) => execFileSync('xdotool', args, { timeout: 2000 })
  const editor = spawn('/usr/bin/python3', ['-I', '-B', 'scripts/test-linux-editor.py'], {
    stdio:['pipe','pipe','inherit'],
  })
  t.after(() => editor.kill())
  const output = createInterface({input:editor.stdout})
  const read = async () => JSON.parse((await once(output, 'line'))[0] as string)
  const field = async (command: Record<string, unknown> = {}) => {
    const result = read()
    editor.stdin.write(JSON.stringify(command)+'\n')
    return result
  }
  const xid = await read()
  x('windowfocus','--sync',String(xid))

  const events: DesktopEvent[] = []
  const desktop = new LinuxDesktop(resolve('src/linux'), event => events.push(event))
  t.after(() => desktop.dispose())
  const next = async (type: DesktopEvent['type']) => {
    for(let i=0;i<200 && !events.length;i++) await delay(10)
    const event=events.shift()
    assert.equal(event?.type,type)
    return event?.type==='down'?event.target:null
  }
  const chord='Control+Shift+Space'
  const down=()=>x('keydown','ctrl+shift+space')
  const up=()=>x('keyup','space+shift+ctrl')
  const enabled=await desktop.configure(chord)
  assert.deepEqual(enabled,{available:true,accessibility:true,shortcut:true})
  const competing = new LinuxDesktop(resolve('src/linux'), () => assert.fail('Shortcut was already reserved'))
  t.after(() => competing.dispose())
  assert.equal((await competing.configure(chord)).shortcut,false)
  competing.dispose()
  assert.deepEqual(await field(),['One three',4])
  down()
  const original=await next('down')
  assert.ok(original)
  desktop.setActive(true)
  await delay(800) // exercise keyboard repeat
  up()
  await next('up')
  assert.deepEqual(await field(),['One three',4])
  assert.equal(await desktop.insert(original.token,'twó 💬 '),true)
  assert.equal(await desktop.insert(original.token,'again '),false)
  desktop.setActive(false)
  assert.deepEqual(await field(),['One twó 💬 three',10])

  // Toggle mode stops via a second down without replacing the original reservation.
  down()
  const toggle=await next('down')
  assert.ok(toggle)
  desktop.setActive(true)
  up()
  await next('up')
  down()
  assert.equal(await next('down'),null)
  up()
  await next('up')
  assert.equal(await desktop.insert(toggle.token,'and '),true)
  desktop.setActive(false)
  assert.deepEqual(await field(),['One twó 💬 and three',14])

  down()
  const cancelled=await next('down')
  assert.ok(cancelled)
  desktop.setActive(true)
  await desktop.status()
  x('key','Escape')
  await next('escape')
  up()
  assert.equal(await desktop.insert(cancelled.token,'late '),false)
  desktop.setActive(false)
  assert.deepEqual(await field(),['One twó 💬 and three',14])

  for(const steps of [
    [{position:0}],
    [{position:0},{position:4}],
    [{select:[1,3]}],
    [{text:'Two three',position:4}],
    [{index:1, focus:true,position:0}],
    [{index:1, focus:true,position:0},{focus:true,position:4}],
  ]){
    await field({focus:true,text:'One three',position:4})
    const target=await desktop.capture()
    assert.ok(target, 'Could not reserve '+JSON.stringify(steps))
    for (const step of steps) await field(step)
    assert.equal(await desktop.insert(target.token,'bad '),false,JSON.stringify(steps))
    assert.ok(!(await field())[0].includes('bad '))
    assert.equal((await field({index:1}))[0],'Do not touch')
  }

  await field({focus:true,select:[0,3]})
  assert.equal(await desktop.capture(),null)
  await field({index:2,focus:true,position:0})
  assert.equal(await desktop.capture(),null)

  await field({index:3,focus:true,position:4})
  const multi=await desktop.capture()
  assert.ok(multi)
  assert.equal(await desktop.insert(multi.token,'two\n'),true)
  assert.deepEqual(await field({index:3}),['One two\nthree',8])
  const dropped=await desktop.capture()
  assert.ok(dropped)
  desktop.release(dropped.token)
  assert.equal(await desktop.insert(dropped.token,'no'),false)
  assert.equal((await desktop.configure(null)).shortcut,false)
  assert.deepEqual(events,[])
})
