// Isolated Electron profile, synthetic microphone only. Pass SUPERWHISPER_TEST_MODELS
// for full local inference, or opt into one download with SUPERWHISPER_TEST_DOWNLOAD=1.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { _electron } from 'playwright'
import { COHERE_NANO_ID, DEFAULT_MODEL_ID, releaseFor } from '../dist/src/recognition/models.js'
import { S1_ID, S1_NAME } from '../dist/src/shared/normalizer.js'

const profile = await mkdtemp(join(tmpdir(), 'superwhisper-e2e-'))
const binary = process.env.SUPERWHISPER_TEST_EXECUTABLE
const modelRoot = process.env.SUPERWHISPER_TEST_MODELS
const pair = process.env.SUPERWHISPER_TEST_PAIR === '1'
const fromFile = !!modelRoot && process.env.SUPERWHISPER_TEST_IMPORT_MODEL === '1'
const download = process.env.SUPERWHISPER_TEST_DOWNLOAD === '1'
const full = !!modelRoot || download
const screenshots = process.env.SUPERWHISPER_TEST_SCREENSHOTS
const errors = []
let app, main, recorder
const button = (name, root = main) => root.getByRole('button', { name, exact: true })
const field = (name, root = main) => root.getByRole('textbox', { name, exact: true })
const dialog = (name) => main.getByRole('dialog', { name, exact: true })
const history = () => main.evaluate(() => window.whisper.history())
const clip = join(profile, 'speech.wav')
const technical = join(profile, 'technical.wav')
const synth = (file, text) =>
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    "flite=text='" + text + "':voice=slt",
    '-ar',
    '16000',
    '-ac',
    '1',
    file,
  ])
const shot = async (name, page = main) => {
  if (screenshots)
    await page.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })
}
async function sampleIdle() {
  const idle = await app.evaluate(async ({ app }) => {
    const snapshot = () =>
      app
        .getAppMetrics()
        .map((m) => ({ pid: m.pid, seconds: m.cpu.cumulativeCPUUsage, kb: m.memory.workingSetSize }))
    const start = snapshot()
    const time = performance.now()
    await new Promise((resolve) => setTimeout(resolve, 5000))
    const end = snapshot()
    const seconds = (performance.now() - time) / 1000
    let cpu = 0,
      kb = 0
    for (const row of end) {
      kb += row.kb
      const before = start.find((m) => m.pid === row.pid)
      if (before?.seconds === undefined || row.seconds === undefined)
        return { seconds, incomplete: true }
      cpu += row.seconds - before.seconds
    }
    return {
      seconds,
      cpuSeconds: cpu,
      oneCorePercent: +((100 * cpu) / seconds).toFixed(2),
      summedWorkingSetMiB: Math.round(kb / 1024),
    }
  })
  console.log('Electron at idle', JSON.stringify(idle))
}

// Only send synthetic global keys inside an isolated X server and session bus.
async function verifyX11() {
  const x = (...args) => execFileSync('xdotool', args, { timeout: 3500 })
  const editor = spawn('/usr/bin/python3', ['-I', '-B', 'scripts/test-linux-editor.py'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const lines = createInterface({ input: editor.stdout })
  const read = async () =>
    JSON.parse((await once(lines, 'line', { signal: AbortSignal.timeout(15000) }))[0])
  const query = async (command = {}) => {
    const reply = read()
    editor.stdin.write(JSON.stringify(command) + '\n')
    return reply
  }
  try {
    const xid = await read()
    x('windowfocus', '--sync', String(xid))
    assert.deepEqual(await query(), ['One three', 4])
    await button('Dictation').waitFor()
    let releaseStarted
    x('keydown', 'ctrl+shift+space')
    try {
      await main.locator('.activity .live-text').waitFor()
      assert.deepEqual(await query(), ['One three', 4])
    } finally {
      releaseStarted = Date.now()
      x('keyup', 'space+shift+ctrl')
    }
    await finished()
    const [item] = await history()
    assert.ok(item.app)
    assert.equal((await query())[0], 'One ' + item.text + 'three')
    const edits = await query({ measure: true })
    assert.equal(edits.length, 1)
    assert.ok(edits[0] >= releaseStarted)
    console.log('Global shortcut release command to GTK edit in ms', edits[0] - releaseStarted)
    assert.equal(await dialog('Review transcript').count(), 0)
    console.log('Passed global push-to-talk into a separate GTK editor')
  } finally {
    editor.kill()
  }
}
async function open() {
  app = await _electron.launch({
    ...(binary ? { executablePath: resolve(binary) } : {}),
    chromiumSandbox: true,
    args: [
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--user-data-dir=' + profile,
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      ...(full ? ['--use-file-for-fake-audio-capture=' + clip] : []),
      ...(binary ? [] : ['.']),
    ],
    timeout: 75000,
  })
  await app.firstWindow()
  const check = (page) => {
    page.setDefaultTimeout(45000)
    page.on('pageerror', (error) => errors.push(String(error)))
  }
  const pages = app.windows()
  if (pages.length < 2) pages.push(await app.waitForEvent('window'))
  for (const page of pages) {
    check(page)
    await page.waitForURL(/index\.html(?:#recorder)?$/)
    if (page.url().endsWith('#recorder')) recorder = page
    else main = page
  }
  await main.locator('.app-shell').waitFor()
  await main.evaluate(() => document.fonts.ready)
  // The text node can overflow its selected background even when the
  // surrounding button still fits inside the sidebar.
  for (const name of ['Dictation', 'Meeting recorder']) {
    const gap = await button(name).evaluate((row) => {
      const label = document.createRange()
      label.selectNodeContents(row)
      return row.getBoundingClientRect().right - label.getBoundingClientRect().right
    })
    assert.ok(gap >= 6, name + ' needs room inside the navigation button')
  }
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
  assert.equal(await recorder.evaluate(() => typeof window.whisper), 'undefined')
  assert.equal(await main.evaluate(() => typeof window.require), 'undefined')
  await main.bringToFront()
}
async function finished() {
  await main.locator('.sidebar-mic').waitFor({ state: 'hidden', timeout: pair ? 160000 : 90000 })
  const error = dialog('Something went wrong')
  if (await error.count()) throw new Error(await error.innerText())
}
async function record(root = main) {
  await button(root === main ? 'Start dictation' : 'Dictate', root).click()
  await root.locator('.activity .pill.primary').waitFor()
}
async function importAudio(file, meeting = false) {
  const [picker] = await Promise.all([
    main.waitForEvent('filechooser'),
    button(meeting ? 'Import meeting' : 'Transcribe file')
      .first()
      .click(),
  ])
  await picker.setFiles(file)
  await main.waitForFunction(() => document.querySelector('.sidebar-mic,dialog[open]'))
  await finished()
}

async function checkPair() {
  if (!modelRoot) throw new Error('Set SUPERWHISPER_TEST_MODELS to a folder containing both models.')
  execFileSync(process.execPath, ['scripts/prepare-pair.mjs', profile, resolve(modelRoot)])
  synth(clip, 'Hello there. I would like to schedule a meeting for tomorrow afternoon.')
  await open()
  const { preferences, s1Installed } = await main.evaluate(() => window.whisper.init())
  assert.equal(preferences.modelId, COHERE_NANO_ID)
  assert.equal(preferences.modes.find((mode) => mode.id === preferences.modeId).languageModel, S1_ID)
  assert.equal(preferences.lowCPU, true)
  assert.equal(s1Installed, true)
  assert.deepEqual(await history(), [])
  await shot('pair-home')
  await importAudio(clip)
  const rows = await history()
  assert.equal(rows.length, 1)
  const [entry] = rows
  assert.match(entry.raw, /meeting for tomorrow afternoon/i)
  assert.match(entry.text, /meeting for tomorrow afternoon/i)
  assert.equal(entry.model, releaseFor(COHERE_NANO_ID).name)
  assert.equal(entry.formatter, S1_NAME)
  assert.equal(entry.audio, false)
  const details = await main.evaluate((id) => window.whisper.details(id), entry.id)
  assert.ok(details.words?.some((word) => word.endMs > word.startMs))
  await shot('pair-history')
  console.log('Passed Cohere and S1-mini file import, metadata, word timings and audio retention')
}

async function checkDesktop() {
  if (full) {
    synth(clip, 'Hello there. I would like to schedule a meeting for tomorrow afternoon.')
    synth(technical, 'Open speech service dot T S on Tess one.')
    if (modelRoot && !fromFile) {
      const file = releaseFor(DEFAULT_MODEL_ID).filename
      await mkdir(join(profile, 'models'))
      await copyFile(join(modelRoot, file), join(profile, 'models', file))
    }
  }
  await open()
  assert.deepEqual(await history(), [])
  if (process.env.SUPERWHISPER_TEST_IDLE === '1') await sampleIdle()
  await shot('home')
  if (fromFile) {
    const model = releaseFor(DEFAULT_MODEL_ID)
    await app.evaluate(
      ({ dialog }, path) => {
        const choose = dialog.showOpenDialog
        dialog.showOpenDialog = async () => {
          dialog.showOpenDialog = choose
          return { canceled: false, filePaths: [path] }
        }
      },
      join(modelRoot, model.filename),
    )
    await main.locator('.model-link').click()
    await button('Use an existing model file…').click()
    await button('Default model').waitFor()
    await button('Close settings').click()
    console.log('Passed offline model installation')
  } else if (!modelRoot) {
    await button('Download Moonshine Tiny').waitFor()
    if (download) {
      await button('Download Moonshine Tiny').click()
      await main.waitForFunction(
        () => document.querySelector('.empty button svg.lucide-mic,dialog[open]'),
        null,
        { timeout: 160000 },
      )
      await finished()
    }
  }
  await button('Settings').click()
  await button('Dictation modes').click()
  await main.getByRole('tab', { name: 'Mail', exact: true }).click()
  assert.equal(await field('Mode name').inputValue(), 'Mail')
  await button('Create mode').click()
  await button('List', dialog('New mode')).click()
  await field('Mode name').fill('Shopping')
  await field('Mode name').press('Enter')
  await button('Change mode').click()
  await field('Search modes').fill('Defa')
  await field('Search modes').press('Enter')
  await main.getByRole('tab', { selected: true, name: 'Default' }).waitFor()
  await shot('dictate')
  await button('Meeting recorder').click()
  await button('New meeting').first().click()
  await field('Meeting title').fill('Synthetic check-in')
  await main.keyboard.press('Escape')
  await button('Settings').click()
  await button('Vocabulary').click()
  await field('New word or replacement').fill('speech service dot ts')
  await main.locator('.word-form button[type=button]').click()
  await field('Replace with').fill('SpeechService.ts')
  await field('Replace with').press('Enter')
  await main.getByLabel('Vocabulary file').setInputFiles({
    name: 'words.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Spoken,Replacement\ntest one,tess-1\n'),
  })
  await button('Import', dialog('Import vocabulary?')).click()
  assert.equal(await main.locator('.word').count(), 2)
  await shot('vocabulary')
  await button('Dictation').click()
  await button('Settings').click()
  const settings = dialog('Settings')
  await button('Light', settings).click()
  await main.locator('html[data-theme=light]').waitFor({ state: 'attached' })
  await main.waitForFunction(() => {
    const active = document.querySelector('.previews button[aria-pressed=true]')
    return active && getComputedStyle(active).color === getComputedStyle(document.body).color
  })
  await shot('light')
  await button('Dark', settings).click()
  await button('Application', settings).click()
  await settings.getByRole('switch', { name: 'Limit CPU use' }).click()
  assert.equal(
    await settings.getByRole('switch', { name: 'Limit CPU use' }).getAttribute('aria-checked'),
    'true',
  )
  await button('Sound', settings).click()
  await button('Test microphone', settings).click()
  await settings.locator('progress').waitFor()
  await button('Stop test', settings).click()
  await button('Shortcuts', settings).click()
  await button('Models', settings).click()
  await field('Search models', settings).fill('Moonshine')
  assert.equal(await settings.locator('.model-item').count(), 1)
  await button('Close settings').click()
  console.log('Passed navigation, mode editing, themes, vocabulary, model search and microphone test')
  if (full) {
    await main.evaluate(() => {
      const request = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async (input) => {
        const stream = await request(input)
        window.testTracks = stream.getAudioTracks()
        return stream
      }
    })
    await record()
    await recorder.locator('.classic-recorder').waitFor()
    await shot('classic', recorder)
    await button('Mini recorder', recorder).click()
    await recorder.locator('.mini-recorder').waitFor()
    await shot('mini', recorder)
    await button('Expand recorder', recorder).click()
    await button('Hide recorder', recorder).click()
    await recorder.locator('main').waitFor({ state: 'detached' })
    await button('Pause').click()
    await button('Resume').click()
    await button('Pause').waitFor()
    await main.keyboard.press('Escape')
    await finished()
    assert.ok(
      await main.evaluate(
        () => window.testTracks.length && window.testTracks.every((t) => t.readyState === 'ended'),
      ),
    )
    assert.deepEqual(await history(), [])
    console.log('Passed recording, overlay hide, pause, resume and Escape')
    await importAudio(technical)
    const [item] = await history()
    assert.equal(item.kind, 'file')
    assert.equal(item.audio, false)
    assert.match(item.raw, /speech service/i)
    assert.match(item.text, /SpeechService\.ts on tess-1/)
    await button('Original').click()
    assert.equal(await main.locator('.expanded-text p').innerText(), item.raw)
    await button('Formatted').click()
    await button('Recording info').click()
    await main.locator('.drawer').getByText('Not saved').waitFor()
    await button('Close info').click()
    await button('Edit').click()
    await field('Edit transcript').fill('Edited text in the test profile.')
    await button('Save').click()
    await main.getByText('Edited text in the test profile.', { exact: true }).waitFor()
    await main.getByLabel('Process again').selectOption('code')
    await main.waitForFunction(
      (raw) => document.querySelector('.expanded-text p')?.textContent === raw,
      item.raw,
    )
    await button('Search history').click()
    await field('Search history').fill('no match 101')
    await main.getByText('No matches').waitFor()
    await button('Clear search').first().click()
    await shot('history')
    console.log('Passed local inference, exact replacements, history, editing and reprocessing')
    await button('New draft').click()
    const draft = dialog('Draft')
    const editor = field('Draft text', draft)
    const original = 'Before | after'
    await editor.fill(original)
    await editor.evaluate((input) => input.setSelectionRange(7, 8))
    await record(draft)
    await draft.locator('.live-text').waitFor()
    assert.equal(await editor.inputValue(), original)
    await shot('live-draft')
    await shot('live-recorder', recorder)
    await editor.evaluate((input) => {
      input.addEventListener(
        'input',
        () => {
          window.insertedAt = performance.now()
        },
        { once: true },
      )
      window.addEventListener(
        'click',
        () => {
          window.stopAt = performance.now()
        },
        { capture: true, once: true },
      )
    })
    await button('Stop', draft).click()
    await finished()
    await main.waitForFunction(
      (value) => document.querySelector('[data-dictation-target]')?.value !== value,
      original,
    )
    const value = await editor.inputValue()
    assert.match(value, /^Before .+ after$/s)
    const latency = await main.evaluate(() => Math.round(window.insertedAt - window.stopAt))
    assert.ok(Number.isFinite(latency) && latency >= 0)
    console.log('Single draft insertion, click to input event in ms', latency)
    await editor.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    assert.equal(await editor.inputValue(), original)
    await record(draft)
    await draft.locator('.live-text').waitFor()
    await editor.evaluate((input) => input.setSelectionRange(0, 0))
    await button('Stop', draft).click()
    await finished()
    const review = dialog('Review transcript')
    await review.getByText(/selection changed/).waitFor()
    await button('Close', review).last().click()
    assert.equal(await editor.inputValue(), original)
    await button('Close', draft).click()
    console.log('Passed real speech preview, reversible insertion and changed-selection review')
    await button('Settings').click()
    await button('Application', settings).click()
    await settings.getByRole('switch', { name: 'Save audio for playback' }).click()
    await button('Save audio').click()
    await button('Close settings').click()
    await button('Meeting recorder').click()
    await button('New meeting').first().click()
    await field('Meeting title').fill('Live check-in')
    await button('Start meeting').click()
    await field('Private meeting notes').fill('Private live note')
    await main.locator('.activity .live-text').waitFor()
    await button('Stop').click()
    await finished()
    await field('Meeting notes').waitFor()
    assert.equal(await field('Meeting notes').inputValue(), 'Private live note')
    assert.ok(!(await field('Meeting transcript').inputValue()).includes('Private live note'))
    await button('Back to meetings').click()
    await importAudio(clip, true)
    await main.locator('.meeting-panes').waitFor()
    const [meeting] = await history()
    assert.equal(meeting.kind, 'meeting')
    assert.equal(meeting.audio, true)
    assert.match(meeting.text, /meeting for tomorrow afternoon/i)
    await field('Meeting notes').fill('Write up the next steps.')
    await field('Meeting notes').blur()
    await button('Saved').waitFor()
    await button('Play audio').click()
    await button('Pause audio').click()
    await shot('meeting')
    await button('Back to meetings').click()
    await main.locator('.meeting-card').first().waitFor()
    await app.close()
    await open()
    const rows = await history()
    assert.equal(rows[0].notes, 'Write up the next steps.')
    assert.equal(rows.filter((row) => row.kind === 'dictation').length, 2)
    await button('Meeting recorder').click()
    await main.locator('.meeting-card').first().click()
    await button('Recording info').click()
    await button('Transcribe again').click()
    await button('Transcribe', dialog('Transcribe recording again?')).click()
    await main.locator('.meeting-detail input[aria-label="Meeting title"]').waitFor()
    await main.waitForFunction(() =>
      document.querySelector('.meeting-detail input')?.value.endsWith('(copy)'),
    )
    assert.equal((await history()).length, rows.length + 1)
    assert.equal((await history())[1].notes, 'Write up the next steps.')
    await button('Settings').click()
    const reopened = dialog('Settings')
    await button('Application', reopened).click()
    await button('Delete audio', reopened).click()
    await button('Delete audio', dialog('Delete saved audio?')).click()
    await button('Close settings').click()
    assert.ok((await history()).every((item) => !item.audio))
    console.log(
      'Passed live notes, playback, persistence across restart, repeat transcription and audio deletion',
    )
    await button('Dictation').click()
    if (process.platform === 'linux' && process.env.TEST_DICTATION_XVFB === '1') await verifyX11()
  } else
    console.log(
      'Speech checks skipped. Set SUPERWHISPER_TEST_MODELS to a model directory to include them.',
    )
}

try {
  if (screenshots) await mkdir(screenshots, { recursive: true })
  if (pair) await checkPair()
  else await checkDesktop()
  assert.deepEqual(errors, [])
} catch (error) {
  console.error('Renderer errors', errors)
  if (main && !main.isClosed()) {
    console.error((await main.locator('body').innerText()).slice(-900))
    await shot('failure').catch(() => {})
  }
  throw error
} finally {
  if (app && app.process().exitCode === null) await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 3 })
}
