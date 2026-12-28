import AppKit

// These checks are entered only with --self-test and a new private profile.
// Rendering reads the app's own, offscreen test views. It cannot sample the
// desktop or windows belonging to another app.
@MainActor struct TestViews {
    let directory:URL?
    init(_ profile:URL) throws {
        if CommandLine.arguments.contains("--render-fixtures") {
            let folder = profile.appendingPathComponent("fixtures",isDirectory:true)
            try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
            directory = folder
        } else { directory = nil }
    }
    func save(_ name:String,_ window:NSWindow) throws {
        guard let content = window.contentView else { throw messageError("Missing test view for "+name) }
        content.layoutSubtreeIfNeeded()
        guard let directory else { return }
        guard !window.isVisible, content.bounds.width > 0, content.bounds.height > 0 else {
            throw messageError("Fixture must be a nonempty hidden app view.")
        }
        try autoreleasepool {
            content.displayIfNeeded()
            guard let image = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:Int(content.bounds.width),
                    pixelsHigh:Int(content.bounds.height),bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,
                    isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0),
                  let graphics = NSGraphicsContext(bitmapImageRep:image) else { throw messageError("No test bitmap") }
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = graphics
            content.effectiveAppearance.performAsCurrentDrawingAppearance {
                Palette.canvas.setFill()
                content.bounds.fill()
                content.cacheDisplay(in:content.bounds,to:image)
                // Include layer-hosted meters, gradients and rounded surfaces.
                content.layer?.render(in:graphics.cgContext)
                // AppKit flattens hidden glass to white and omits its controls.
                // Use the app's paper for the backing and render the actual control layers.
                #if compiler(>=6.2) && TESS_GLASS_SDK
                if #available(macOS 26.0,*) {
                    for case let surface as Surface in [content] + content.subviews where !surface.isHidden {
                        guard let glass = surface.subviews.first as? NSGlassEffectView,
                              let layer = surface.content.layer else { continue }
                        let bounds = surface.content.bounds
                        let rect = surface.content.convert(bounds,to:content)
                        guard !rect.isEmpty else { continue }
                        let context = graphics.cgContext
                        context.saveGState()
                        context.translateBy(x:rect.minX,y:rect.minY)
                        let radius = glass.cornerRadius
                        context.addPath(CGPath(roundedRect:bounds,cornerWidth:radius,cornerHeight:radius,transform:nil))
                        context.clip()
                        context.setFillColor(Palette.paper.cgColor)
                        context.fill(bounds)
                        layer.render(in:context)
                        context.restoreGState()
                    }
                }
                #endif
            }
            NSGraphicsContext.restoreGraphicsState()
            guard let data = image.representation(using:.png,properties:[:]) else { throw messageError("Test image failed") }
            try data.write(to:directory.appendingPathComponent(name+".png"),options:.withoutOverwriting)
        }
    }
}

extension VoiceApp {
    // Describe the standard installation for rendered examples only. This
    // changes the in-memory view state, never the service or saved settings.
    func useExampleModels() {
        guard test, CommandLine.arguments.contains("--render-fixtures") else { return }
        var p = prefs
        var modes = p.rows("modes")
        for i in modes.indices where modes[i].str("id") == "default" {
            modes[i]["languageModel"] = s1ID
            modes[i]["language"] = "en"
        }
        p["modelId"] = nanoID
        p["modes"] = modes
        system["preferences"] = p
        system["s1Installed"] = true
        system["metalInstalled"] = true
        var inventory = system.rows("models")
        for i in inventory.indices where inventory[i].str("id") == nanoID { inventory[i]["installed"] = true }
        system["models"] = inventory
    }
    func testShortcutRecorder() throws {
        let shortcuts:[(String,NSEvent.ModifierFlags,UInt16,WindowCommand?)] = [
            ("q",.command,12,.quit), ("w",.command,13,.close), ("f",.command,3,.find),
            ("s",.command,1,.save), ("s",[.command,.control],1,.sidebar),
            ("Z",[.command,.shift],6,.redo), ("z",.command,6,.undo),
            ("1",.command,18,.dictation), ("2",.command,19,.meetings),
            ("v",.command,9,.paste), ("r",.command,15,.record),
            ("q",[],12,nil), ("q",[.command,.option],12,nil), ("\u{1b}",[],53,.escape)
        ]
        for (text,flags,code,expected) in shortcuts {
            guard let event = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,timestamp:0,
                    windowNumber:0,context:nil,characters:text,charactersIgnoringModifiers:text,isARepeat:false,keyCode:code),
                  WindowCommand(event) == expected else { throw messageError("Window shortcut routing failed for key \(code).") }
        }
        guard WindowCommand.selectAll.editorAction == NSSelectorFromString("selectAll:"),
              WindowCommand.undo.editorAction == NSSelectorFromString("undo:"),
              search.focusRingType == .none else { throw messageError("Editor shortcuts or search focus failed.") }
        print("Window shortcuts, modifier isolation and search focus passed")
        let saved = system
        defer { system = saved }
        var sample = prefs
        sample["modeId"] = "review"
        sample["modes"] = [
            ["id":"allowed","apps":["Synthetic Editor"],"autoPaste":true] as Fields,
            ["id":"review","apps":[],"autoPaste":false] as Fields
        ]
        sample["autoPaste"] = true
        system["preferences"] = sample
        guard insertsInEditor("synthetic editor"), !insertsInEditor("Other Editor") else {
            throw messageError("Review-only and editor-specific modes did not match.")
        }
        sample["autoPaste"] = false
        system["preferences"] = sample
        guard !insertsInEditor("Synthetic Editor") else { throw messageError("Global review must override editor modes.") }
        let map = system["shortcutKeyNames"] as? [String:String] ?? [:]
        let option:UInt = 1<<19, shift:UInt = 1<<17, fn:UInt = 1<<23
        var probe = ShortcutCapture(map)
        guard probe.key(58,flags:option,modifier:true) == .pending("LeftAlt"),
              probe.key(49,flags:option,modifier:false) == .picked("Alt+Space"),
              probe.key(58,flags:0,modifier:true) == .ignored,
              probe.key(61,flags:option,modifier:true) == .pending("RightAlt"),
              probe.key(61,flags:0,modifier:true) == .picked("RightAlt"),
              probe.key(63,flags:fn,modifier:true) == .pending("Fn"),
              probe.key(63,flags:0,modifier:true) == .picked("Fn"),
              probe.key(115,flags:option | fn,modifier:false) == .picked("Alt+Home"),
              probe.key(126,flags:option | fn,modifier:false) == .picked("Alt+Up"),
              probe.key(122,flags:fn,modifier:false) == .picked("F1"),
              probe.key(53,flags:option,modifier:false) == .cancelled,
              ShortcutCapture.display("Alt+Space") == "⌥ Space",
              ShortcutCapture.display("Alt+A",names:map).hasPrefix("⌥ ") else {
            throw messageError("Physical shortcut capture failed.")
        }
        probe = ShortcutCapture(map)
        guard case .invalid = probe.key(0,flags:shift,modifier:false),
              probe.key(56,flags:0,modifier:true) == .ignored,
              probe.key(51,flags:0,modifier:false) == .picked(""),
              probe.key(2,flags:option | shift,modifier:false) == .picked("Alt+Shift+D") else {
            throw messageError("Ordinary typing or a modifier release was mistaken for a shortcut.")
        }
        if CommandLine.arguments.contains("--check-keys") {
            guard TVKeys.verifySystemBinding() else { throw messageError("macOS did not deliver the test shortcut.") }
            print("System hotkey, modifier-only press, Shift sketch, release and review-only modes passed")
        }
    }
    func testInterface(_ views:TestViews) throws {
        guard test else { return }
        let settings = PreferencesPanel(self)
        try settings.testPages(views)
        let coach = Practice(self)
        try views.save("practice",coach.panel)
        try coach.testStages { name in try views.save(name,coach.panel) }
        if views.directory != nil {
            let appearance = main.appearance
            defer {
                main.appearance = appearance
                bound = false
                canInsert = false
                clearDocument()
                showRows([])
                tab.selectedSegment = 0
                refresh()
            }
            bound = true
            canInsert = true
            tab.selectedSegment = 0
            let now = Date().timeIntervalSince1970*1000
            let example:Fields = ["id":"demo","created":now,"text":"The new samples are ready. Can we review them on Thursday?",
                                  "raw":"The new samples are ready can we review them on Thursday","app":"Notes","duration":5.3,"mode":"Default"]
            showRows([example,["id":"second","created":now-85000000,"text":"Meet by the library at four.","app":"Mail","duration":2.1]])
            for dark in [false,true] {
                main.appearance = NSAppearance(named:dark ? .darkAqua : .aqua)
                refresh()
                try views.save(dark ? "dictation-dark" : "dictation",main)
            }
            canInsert = false
            bound = false
            let saved = system
            var sample = prefs
            sample["shortcut"] = "LeftAlt"
            system["preferences"] = sample
            system["shortcut"] = ["key":58,"modifiers":1<<19,"modifierOnly":true]
            refresh()
            guard !setupLine.isHidden, !standardShortcut.isHidden, !quickSetup.isHidden,
                  offerModifierAccess, emptyText.stringValue.contains("Left") else {
                throw messageError("Missing permission and system shortcut choices.")
            }
            try views.save("access",main)
            bound = true
            canMonitorModifiers = true
            refresh()
            guard !shortcutLine.isHidden, !offerModifierAccess, standardShortcut.isHidden,
                  !perAppSettings || setupLine.isHidden else {
                throw messageError("A working modifier was mistaken for a missing editor grant.")
            }
            canMonitorModifiers = false
            system = saved
            bound = true
            canInsert = true
            entry = example
            select(entry:"demo")
            display()
            try views.save("review",main)
        }
    }
}
