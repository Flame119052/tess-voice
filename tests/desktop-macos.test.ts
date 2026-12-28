import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { MacDesktop } from '../src/desktop/index.js'

// Exercise the native editor on every Mac test run, even on a machine that
// has not granted Accessibility. These never focus a window or type keys.
test(
  'native insertion accepts writable AppKit and browser fields and refuses stale selections',
  {
    skip: process.platform !== 'darwin' && 'Requires the macOS SDK and AppKit',
    timeout: 60_000,
  },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tess-test-fields-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    for (const name of ['AppKitEditorTest', 'BrowserEditorTest']) {
      const binary = join(dir, name)
      execFileSync('xcrun', [
        'clang',
        '-Os',
        '-fobjc-arc',
        '-fblocks',
        '-framework',
        'AppKit',
        '-framework',
        'ApplicationServices',
        '-framework',
        'Carbon',
        '-o',
        binary,
        join('tests', 'native', name + '.m'),
      ])
      t.diagnostic(execFileSync(binary, { encoding: 'utf8', timeout: 10_000 }).trim())
    }
  },
)

// Opt in only on a Mac with a desktop session and Accessibility already granted.
// No user document is opened, and the test checks a unique fixture app name
// before allowing a single replacement or testing a stale target.
const enabled = process.platform === 'darwin' && process.env.SUPERWHISPER_TEST_MAC_EDITOR === '1'

test(
  'Mac Accessibility replaces only an unchanged synthetic selection',
  {
    skip: !enabled && 'Requires SUPERWHISPER_TEST_MAC_EDITOR=1 on a Mac',
    timeout: 60_000,
  },
  async (t) => {
    execFileSync(process.execPath, ['scripts/build-desktop.mjs'])
    const bridge = new MacDesktop(join(process.cwd(), 'build/native'), () =>
      assert.fail('Unexpected shortcut'),
    )
    t.after(() => bridge.dispose())
    const status = await bridge.status()
    assert.equal(status.available, true, 'The signed helper did not start.')
    assert.equal(status.accessibility, true, 'Run on a desktop with Accessibility access enabled.')

    const dir = mkdtempSync(join(tmpdir(), 'dictation-ax-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const name = 'TestEditor' + randomUUID().slice(0, 8)
    const bundle = join(dir, name + '.app')
    const contents = join(bundle, 'Contents')
    const binary = join(contents, 'MacOS', name)
    mkdirSync(join(contents, 'MacOS'), { recursive: true })
    writeFileSync(
      join(contents, 'Info.plist'),
      `<plist version="1.0"><dict>
    <key>CFBundleName</key><string>${name}</string>
    <key>CFBundleExecutable</key><string>${name}</string>
    <key>CFBundleIdentifier</key><string>local.dictation.${name}</string>
    <key>CFBundlePackageType</key><string>APPL</string>
  </dict></plist>`,
    )
    execFileSync(
      'xcrun',
      [
        '--sdk',
        'macosx',
        'clang',
        '-x',
        'objective-c',
        '-fobjc-arc',
        '-fblocks',
        '-framework',
        'AppKit',
        '-',
        '-o',
        binary,
      ],
      { input: fixture },
    )
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bundle])
    const editor = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] })
    t.after(() => {
      editor.stdin.end()
      editor.kill()
    })
    const output = createInterface({ input: editor.stdout })[Symbol.asyncIterator]()
    const run = async (command: string) => {
      editor.stdin.write(command + '\n')
      const result = await output.next()
      assert.ok(!result.done)
      assert.notEqual(result.value, 'inactive', 'The synthetic window lost focus. Stopping.')
      return result.value
    }
    async function reserve() {
      assert.equal(await run('reset'), 'Hello Earth!')
      const target = await bridge.capture()
      assert.ok(target, 'The selected text control must be writable and its selection verifiable.')
      assert.equal(target.app, name)
      return target.token
    }

    assert.equal((await output.next()).value, 'ready')
    const original = await reserve()
    assert.equal(await bridge.insert(original, 'World'), true)
    assert.equal(await run('read'), 'Hello World!')
    assert.equal(await bridge.insert(original, 'again'), false)
    const undo = await run('undo')
    if (undo === 'no undo') t.diagnostic('This NSTextView did not register a native undo action.')
    else assert.equal(undo, 'Hello Earth!')

    for (const change of ['caret', 'edit', 'focus']) {
      const token = await reserve()
      const before = await run(change)
      assert.equal(await bridge.insert(token, 'Never insert'), false, change)
      assert.equal(await run('read'), before)
    }
    await run('secure')
    assert.equal(await bridge.capture(), null)
  },
)

const fixture = String.raw`
#import <AppKit/AppKit.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static NSWindow *window;
static NSTextView *text;
static NSTextField *other;
static NSSecureTextField *password;

static void respond(const char *command) {
  if (!window.isKeyWindow || NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != getpid()) {
    puts("inactive");
    return;
  }
  if (!strcmp(command,"reset")) {
    [window makeFirstResponder:text];
    text.string = @"Hello Earth!";
    text.selectedRange = NSMakeRange(6,5);
    [text.undoManager removeAllActions];
  } else if (!strcmp(command,"undo")) {
    if (!text.undoManager.canUndo) { puts("no undo"); return; }
    [text.undoManager undo];
  } else if (!strcmp(command,"caret")) {
    text.selectedRange = NSMakeRange(3,0);
  } else if (!strcmp(command,"edit")) {
    text.string = @"Howdy Earth!";
    text.selectedRange = NSMakeRange(6,5);
  } else if (!strcmp(command,"focus")) {
    [window makeFirstResponder:other];
  } else if (!strcmp(command,"secure")) {
    [window makeFirstResponder:password];
  }
  puts(text.string.UTF8String);
}

int main(void) {
  @autoreleasepool {
    setbuf(stdout, NULL);
    [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyRegular];
    window = [[NSWindow alloc] initWithContentRect:NSMakeRect(100,100,480,220)
                styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    window.title = @"Dictation test";
    text = [[NSTextView alloc] initWithFrame:NSMakeRect(10,110,460,100)];
    text.allowsUndo = YES;
    text.richText = NO;
    other = [[NSTextField alloc] initWithFrame:NSMakeRect(10,60,460,30)];
    password = [[NSSecureTextField alloc] initWithFrame:NSMakeRect(10,10,460,30)];
    [window.contentView addSubview:text];
    [window.contentView addSubview:other];
    [window.contentView addSubview:password];
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidBecomeActiveNotification
      object:NSApp queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
        [window makeKeyAndOrderFront:nil];
        puts("ready");
      }];
    [NSApp finishLaunching];
    [window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
      char command[64];
      while (fgets(command, sizeof(command), stdin)) {
        command[strcspn(command,"\n")] = 0;
        const char *input = command;
        dispatch_sync(dispatch_get_main_queue(), ^{ respond(input); });
      }
      _exit(0);
    });
    [NSApp run];
  }
  return 0;
}
`
