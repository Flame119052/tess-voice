import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('Mac recording completion and errors never activate the main window', () => {
  const app = readFileSync('src/mac/app/App.swift', 'utf8')
  const recording = readFileSync('src/mac/app/Recording.swift', 'utf8')
  const report = app.slice(app.indexOf('func report('), app.indexOf('func inform('))
  assert.ok(report.length > 0)
  for (const path of [recording, report]) {
    assert.doesNotMatch(path, /\bshow\(\)|makeKeyAndOrderFront|NSApp\.activate/)
  }
})

test('Mac launch and reopen stay in the menu bar until Open Tess Voice is chosen', () => {
  const app = readFileSync('src/mac/app/App.swift', 'utf8')
  const launch = app.slice(app.indexOf('func applicationDidFinishLaunching'), app.indexOf('func build()'))
  const reopen = app.slice(app.indexOf('func applicationShouldHandleReopen'), app.indexOf('func applicationDidBecomeActive'))
  assert.match(launch, /menus\(\)/)
  assert.doesNotMatch(launch + reopen, /\bshow\(\)|\.activate\(|makeKeyAndOrderFront/)
  assert.match(reopen, /false/)
  assert.match(app, /"Open Tess Voice",action:#selector\(show\)/)
  assert.match(readFileSync('assets/native-info.plist', 'utf8'), /<key>LSUIElement<\/key>\s*<true\/>/)
})

test('Mac recovery is limited to finished dictation and uses the local clipboard', () => {
  const recording = readFileSync('src/mac/app/Recording.swift', 'utf8')
  const feedback = recording.slice(recording.indexOf('func finishFeedback('), recording.indexOf('func abort('))
  const recovery = feedback.indexOf('TVCopyTranscript(')
  assert.ok(recovery > 0)
  assert.match(feedback.slice(0, recovery), /if inserted[\s\S]*return/)
  assert.match(feedback.slice(0, recovery), /take.kind == "dictation", take.file == nil/)
  assert.match(feedback.slice(0, recovery), /take.autoPaste/)
  const paste = readFileSync('src/mac/app/EditorPaste.m', 'utf8')
  const copy = paste.slice(paste.indexOf('BOOL TVCopyTranscript('), paste.indexOf('BOOL TVTestPrivatePaste('))
  assert.match(copy, /board.changeCount !=/)
  assert.match(copy, /NSPasteboardContentsCurrentHostOnly/)
})
