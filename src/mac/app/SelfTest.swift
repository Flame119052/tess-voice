import AppKit

// Headless, synthetic and isolated. An ordinary launch never enters this code.
// No microphone, event tap, screenshot, real document, general clipboard or user profile.
extension VoiceApp {
    func selfTest(profile:URL) {
        do {
            let fixtures = try TestViews(profile)
            try testShortcutRecorder()
            guard TVTestEditorGuard() else { throw messageError("Editor identity or selection guard failed.") }
            print("native text replacement, stale window, field, caret and same-length edit checks passed")
            guard TVTestPrivatePaste() else { throw messageError("Private clipboard transaction failed.") }
            print("private paste, restore, changed selection and newer copy passed")
            let actualSystem = system
            if fixtures.directory != nil { useExampleModels() }
            try testInk()
            try testMeetingAudio()
            // Verify each layout without putting windows onscreen or touching
            // any system permissions. Stop if main actions are clipped.
            let originalFrame = main.frame
            for size in [originalFrame.size,main.minSize] {
                main.setFrame(NSRect(origin:originalFrame.origin,size:size),display:false)
                for index in 0...1 {
                    tab.selectedSegment = index
                    refresh()
                    main.contentView?.layoutSubtreeIfNeeded()
                    if size == originalFrame.size && index == 1 { try fixtures.save("meeting",main) }
                    guard record.bounds.width > 20, record.bounds.height > 15, tab.bounds.width > 150,
                          library.visibleRect.width >= 100, empty.bounds.width >= 200,
                          modes.bounds.width >= 132, modes.numberOfItems > 0, !options.isHidden,
                          notesCard.isHidden == (index == 0) else {
                        throw messageError("Layout collapsed. Record \(record.bounds), tabs \(tab.bounds), history \(library.visibleRect), empty \(empty.bounds), mode \(modes.bounds).")
                    }
                }
            }
            if MeetingAudio.supported {
                guard includeMac.state == .off, !includeMac.isHidden, includeMac.bounds.width > 50 else {
                    throw messageError("Mac audio must be opt-in on a new meeting.")
                }
                includeMac.state = .on
                audioChoiceChanged()
                guard emptyLine.stringValue.contains("all apps") else { throw messageError("Missing Mac audio disclosure.") }
            }
            tab.selectedSegment = 0
            refresh()
            guard includeMac.state == .off && includeMac.isHidden else { throw messageError("Mac audio leaked into Dictation.") }
            try testRecorderFeedback(fixtures)
            main.setFrame(originalFrame,display:false)
            try testInterface(fixtures)
            if fixtures.directory != nil { system = actualSystem; refresh() }
            let prompts = (0..<10).map { Practice.prompt($0,"tess-1") }
            guard Set(prompts).count == 10, prompts.prefix(8).allSatisfy({ $0.contains("tess-1") }),
                  prompts.suffix(2).allSatisfy({ !$0.contains("tess-1") }),
                  Practice.prompt(10,"tess-1").contains("Train") else {
                throw messageError("Guided practice must end with two independent controls.")
            }
            print("native UI, two workspaces, settings, training, audio mixer and synthetic Draw passed")
            guard let file = CommandLine.arguments.firstIndex(of:"--sample") else {
                engine.close()
                exit(0)
            }
            let clip = try Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[file+1]))
            var modes = prefs.rows("modes")
            modes[0]["languageModel"] = s1ID
            modes[0]["language"] = "en"
            let accelerator = CommandLine.arguments.contains("--ane") ? "neural" : "metal"
            let warm = !CommandLine.arguments.contains("--sequential")
            save(["modelId":nanoID,"modeId":"default","lowCPU":true,"modes":modes,
                  "keepReady":warm,"realtime":CommandLine.arguments.contains("--paced"),"accelerator":accelerator]) {
                if accelerator == "neural" && !self.system.flag("accelerated") { self.report("Core ML not selected"); return }
                self.testRound(clip,round:1)
            }
        } catch { report(error.localizedDescription) }
    }
    // Exercise live switches without activating a panel or taking a microphone.
    private func testRecorderFeedback(_ fixtures:TestViews) throws {
        let take = Take("dictation",target:nil,file:nil,training:false,key:true,trigger:"hold")
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        take.autoPaste = true
        take.clipboardGeneration = board.changeCount
        finishFeedback(take,"Sample text","",inserted:true,board:board)
        guard board.changeCount == take.clipboardGeneration else { throw messageError("Confirmed insertion changed clipboard.") }
        finishFeedback(take,"Sample text","Not inserted",inserted:false,board:board)
        guard board.string(forType:.string) == "Sample text",hud.window.contentView?.bounds.height == 38 else {
            throw messageError("Missing recovery copy or compact notice.")
        }
        try fixtures.save("copied",hud.window)
        hud.hide()
        take.autoPaste = false
        take.clipboardGeneration = board.changeCount
        finishFeedback(take,"Review only","",inserted:false,board:board)
        guard board.string(forType:.string) == "Sample text" else { throw messageError("Review replaced clipboard.") }
        hud.hide()
        print("automatic local copy, confirmed insertion and review-only clipboard checks passed")
        let visible = main.isVisible
        let recorder = hud.window.contentView
        for warning in ["Couldn’t paste.", ""] {
            finishFeedback(take,"Sample text",warning,inserted:false)
            hud.window.contentView?.layoutSubtreeIfNeeded()
            guard hud.showingNotice, !hud.window.isVisible, main.isVisible == visible,
                  hud.window.contentView !== recorder else { throw messageError("Review must stay in the recorder.") }
            hud.hide()
            guard hud.window.contentView === recorder else { throw messageError("Recorder controls did not return.") }
        }
        finishFeedback(take,"Sample text","",inserted:true)
        guard !hud.showingNotice else { throw messageError("Successful paste showed review.") }
        print("paste warning, review-only and silent success passed without opening the main window")
        live = take
        refresh()
        defer {
            end(take,refreshing:false)
            clearDocument()
            refresh()
        }
        main.contentView?.layoutSubtreeIfNeeded()
        hud.window.contentView?.layoutSubtreeIfNeeded()
        guard hud.window.styleMask.contains(.nonactivatingPanel), !hud.window.isVisible,
              keys.active, hud.stop.isEnabled, !hud.abort.isHidden, !cancel.isHidden,
              !hud.pause.isHidden, !pause.isHidden, record.bounds.width > 20,
              cancel.bounds.width > 20, wave.bounds.width >= 48 else {
            throw messageError("The recorder must expose Stop, Pause and Cancel without stealing focus.")
        }
        func sendPreview(_ id:String,_ revision:Int,_ tail:String) {
            event(["type":"preview","preview":["id":id,"revision":revision,"committed":"Call","tentative":tail]])
        }
        sendPreview(take.id,2," on Tuesday.")
        sendPreview(take.id,1," on Monday.")
        sendPreview("unrelated",3," on Friday.")
        guard liveText.string == "Call on Tuesday.", !hasEntry else {
            throw messageError("Only the newest provisional words should be visible.")
        }
        if fixtures.directory != nil {
            take.phase = "Listening"
            heading.stringValue = take.phase
            subtitle.stringValue = "On this Mac   ·   Review here"
            timer.stringValue = "0:03"
            hint.stringValue = "Hold Shift and drag to draw. Release Shift to attach."
            inform("Microphone on   ·   On this Mac")
            wave.update(0.65)
            try fixtures.save("recording",main)
            guard !titles.isHidden, heading.bounds.width >= 150 else {
                throw messageError("Recording status is clipped.")
            }
            hud.name.stringValue = "Listening"
            hud.detail.stringValue = "Notes"
            hud.clock.stringValue = "0:03"
            hud.previews = true
            hud.updatePreview("Call on Tuesday.")
            hud.progress.update(0.7)
            hud.window.setContentSize(hud.size(for:"classic"))
            try fixtures.save("floating",hud.window)
        }
        hud.window.setContentSize(hud.size(for:"mini"))
        for time in ["0:03","1:00:00"] {
            hud.clock.stringValue = time
            hud.window.contentView?.layoutSubtreeIfNeeded()
            guard hud.window.frame.width <= 170, hud.window.frame.height <= 42,
                  hud.stop.bounds.width >= 28, hud.abort.bounds.width >= 22,
                  hud.progress.bounds.width >= 18, !hud.clock.isHiddenOrHasHiddenAncestor,
                  hud.pause.isHiddenOrHasHiddenAncestor, hud.draw.isHiddenOrHasHiddenAncestor
            else { throw messageError("Compact controls clipped at \(time) in \(hud.window.frame).") }
            try fixtures.save(time == "0:03" ? "compact" : "compact-long",hud.window)
        }
        print("compact recorder timer, meter, stop and cancel passed at \(hud.window.frame.size)")
        hud.window.setContentSize(hud.size(for:"classic"))
        hud.hide()
        guard live === take, keys.active, !take.stopping, !hud.window.isVisible else {
            throw messageError("Hiding the recorder must preserve the take and its shortcut.")
        }
        take.stopping = true
        event(["type":"cleaning","id":take.id,"draft":"Call on Thursday."])
        sendPreview(take.id,4," on Sunday.")
        guard !skip.isHidden, hud.stop.isEnabled, liveText.string == "Call on Thursday.", !hasEntry else {
            throw messageError("Formatting must preserve a reversible draft and the Skip action.")
        }
    }
    private func testMeetingAudio() throws {
        guard let mix = TVMixNew(48000) else { throw messageError("Mix allocation failed.") }
        defer { TVMixFree(mix) }
        let sound = [Float](repeating:0.2,count:2048)
        var microphone = [Float](repeating:0.1,count:512)
        TVMixEnable(mix,true)
        guard TVMixWrite(mix,sound,2048), TVMixRead(mix,&microphone,512,false) == 512,
              microphone.allSatisfy({ abs($0 - 0.3) < 0.0001 }) else { throw messageError("Meeting mix failed.") }
        TVMixReset(mix)
        guard TVMixRead(mix,&microphone,512,true) == 0 else { throw messageError("Paused audio remained in the mix.") }
    }
    private func testInk() throws {
        let path = [CGPoint(x:65,y:40),CGPoint(x:25,y:10),CGPoint(x:6,y:70),CGPoint(x:65,y:40)]
        guard let bounds = Ink.region(path,in:CGRect(x:0,y:0,width:128,height:90)),
              bounds.minX == 0, bounds.width < 128, bounds.maxY == 90, Ink.region([],in:bounds) == nil,
              let context = CGContext(data:nil,width:Int(bounds.width),height:Int(bounds.height),bitsPerComponent:8,
                                      bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)
        else { throw messageError("Drawing crop limits failed.") }
        context.setFillColor(NSColor.white.cgColor)
        context.fill(bounds)
        let result = try Ink.composite(crop:context.makeImage()!,region:bounds,strokes:[path],offset:1250)
        let sketch = InkView(frame:CGRect(x:0,y:0,width:140,height:90))
        sketch.shift = true
        for x in [CGFloat(10),CGFloat(100)] {
            sketch.trace(CGPoint(x:x,y:20),begin:true)
            sketch.trace(CGPoint(x:x+5,y:20),begin:false)
        }
        guard sketch.strokes.count == 2, sketch.strokes.allSatisfy({ $0.count == 2 }),
              Ink.region(sketch.strokes[0],in:sketch.bounds) != nil,
              Ink.region([CGPoint(x:8,y:9)],in:sketch.bounds) == nil,
              let region = Ink.region(sketch.strokes.flatMap({ $0 }),in:sketch.bounds) else {
            throw messageError("Two short strokes should make one freehand drawing.")
        }
        let page = try Ink.composite(crop:nil,region:region,strokes:sketch.strokes,offset:15)
        guard page.offsetMs == 15, let bitmap = NSBitmapImageRep(data:page.jpeg),
              let blank = bitmap.colorAt(x:bitmap.pixelsWide/2,y:bitmap.pixelsHigh/2)?.usingColorSpace(.deviceRGB),
              blank.greenComponent > 0.94 else { throw messageError("Pen lifts must not join separate strokes.") }
        print("ink-only short drag, pen lift and cropped background passed")
        let rich = RichTranscript.render("Circle this. Next.",drawings:[result],
                  words:[["text":"Circle","endMs":400],["text":"this","endMs":1200],["text":"Next","endMs":2100]],width:400)
        let back = Drawing(result.json)
        let data = try rich.data(from:NSRange(location:0,length:rich.length),documentAttributes:[.documentType:NSAttributedString.DocumentType.rtfd])
        let reopened = try NSAttributedString(data:data,options:[.documentType:NSAttributedString.DocumentType.rtfd],documentAttributes:nil)
        var imagePresent = false
        reopened.enumerateAttribute(.attachment,in:NSRange(location:0,length:reopened.length)) { value,_,_ in
            if let attachment = value as? NSTextAttachment,
               let bytes = attachment.fileWrapper?.regularFileContents,
               NSImage(data:bytes) != nil { imagePresent = true }
        }
        guard back?.jpeg == result.jpeg, rich.string == "Circle this.\n\u{fffc}\n Next.", data.count > 200,
              imagePresent, let bitmap = NSBitmapImageRep(data:result.jpeg), bitmap.pixelsWide == Int(bounds.width) else {
            throw messageError("Drawing encode, placement or rich-text export failed.")
        }
    }
    private func testRound(_ clip:Data, round:Int) {
        let take = Take("dictation",target:nil,file:nil,training:false,key:false,trigger:"hold")
        live = take
        activity = ProcessInfo.processInfo.beginActivity(options:[.userInitiated,.idleSystemSleepDisabled],reason:"Testing local speech with generated audio")
        refresh()
        let began = ProcessInfo.processInfo.systemUptime
        finishedTest = { [weak self] in
            guard let self else { return }
            let elapsed = Int(1000*(ProcessInfo.processInfo.systemUptime-began))
            let expected = "hello there i would like to schedule a meeting for tomorrow afternoon"
            @MainActor func words(_ key:String)->String {
                self.entry.str(key).lowercased().split { !$0.isLetter }.joined(separator:" ")
            }
            guard words("raw") == expected, words("text") == expected,
                  self.entry.str("formatter").contains("S1"), !self.entry.flag("audio") else {
                self.report("The generated speech did not round-trip through both models.")
                return
            }
            let release = Int(1000*(ProcessInfo.processInfo.systemUptime-take.requestedStop))
            print("round \(round) \(elapsed) ms, ASR \(self.entry.number("voiceMs")) ms, cleanup \(self.entry.number("cleanupMs")) ms, after release \(release) ms, \(self.system.str("engine"))")
            fflush(stdout)
            if round == 1 { self.testRound(clip,round:2); return }
            if round == 2 && CommandLine.arguments.contains("--verify-standby") {
                // The normal idle timeout, observed externally with the same
                // process tree, without an artificial release or memory signal.
                print("standby started")
                fflush(stdout)
                let seconds:Double = self.prefs.flag("keepReady") ? 12 : 6
                DispatchQueue.main.asyncAfter(deadline:.now()+seconds) {
                    if CommandLine.arguments.contains("--after-standby") {
                        self.testRound(clip,round:3)
                        return
                    }
                    self.engine.close()
                    print("synthetic on-device pipeline and standby window completed")
                    exit(0)
                }
                return
            }
            self.engine.send("releaseIdle") { _,_ in
                self.engine.close()
                print("synthetic on-device pipeline passed")
                exit(0)
            }
        }
        engine.send("begin",["id":take.id,"kind":"dictation"]) { [weak self] _,problem in
            guard let self else { return }
            if let problem { self.report(problem); return }
            if CommandLine.arguments.contains("--paced") {
                self.pace(clip, take, 0)
                return
            }
            for start in stride(from:0,to:clip.count,by:32_000) {
                self.captured(take.id,Data(clip[start..<min(start+32_000,clip.count)]),0.2)
            }
            take.stopping = true
            take.silenced = true
            take.requestedStop = ProcessInfo.processInfo.systemUptime
            self.finalize(take)
        }
    }
    private func pace(_ clip:Data,_ take:Take,_ offset:Int) {
        guard live === take else { return }
        let next = min(clip.count,offset+4096)
        let due = take.created + Double(next)/64000
        let wait = max(0,due-ProcessInfo.processInfo.systemUptime)
        DispatchQueue.main.asyncAfter(deadline:.now()+wait) {
            guard self.live === take else { return }
            self.captured(take.id,Data(clip[offset..<next]),0.2)
            if next < clip.count { self.pace(clip,take,next); return }
            take.stopping = true
            take.silenced = true
            take.requestedStop = ProcessInfo.processInfo.systemUptime
            self.finalize(take)
        }
    }
}
