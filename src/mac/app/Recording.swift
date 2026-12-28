import AppKit
import UniformTypeIdentifiers

@MainActor final class Take {
    let id = UUID().uuidString.lowercased()
    let kind:String
    let target:AXTarget?
    let file:FileAudio?
    let training:Bool
    let created = ProcessInfo.processInfo.systemUptime
    let shortcut:Bool
    let trigger:String
    var samples = 0
    var stopping = false, paused = false, cleaning = false, silenced = false, finishing = false
    var autoPaste = false
    var clipboardGeneration:Int?
    var pendingResult: (() -> Void)?
    var macAudio = false
    var hudDismissed = false, pinnedHUD = false
    var phase = "Starting…"
    var requestedStop = 0.0
    var feedback = LiveFeedback()
    let shutdown = InputShutdown()
    init(_ kind:String, target:AXTarget?, file:FileAudio?, training:Bool, key:Bool, trigger:String) {
        self.kind = kind
        self.target = target
        self.file = file
        self.training = training
        shortcut = key
        self.trigger = trigger
    }
}
extension VoiceApp {
    // Match the service's per-app mode before asking macOS for an editor.
    // A review-only take needs the app name, never the field or selection.
    func insertsInEditor(_ name:String) -> Bool {
        guard prefs.flag("autoPaste") else { return false }
        let editorMode = prefs.rows("modes").first { candidate in
            let names = candidate["apps"] as? [String] ?? []
            return names.contains { $0.lowercased() == name.lowercased() }
        }
        return (editorMode ?? mode).flag("autoPaste")
    }

    func reserveEditor() -> AXTarget? {
        guard !test else { return nil }
        return TVReserve { name in self.insertsInEditor(name) }
    }

    private var canStartWithShortcut:Bool {
        guard atRest else { return false }
        if let modal = NSApp.modalWindow, modal !== tool?.panel { return false }
        return sheet == nil || tool?.canLeave == true
    }

    // Reserve the focused editor at the actual press. Return from the event
    // callback before building a HUD or starting a device. All deliveries use
    // the same FIFO, including a key-up during a slow device start.
    func receiveShortcut(_ action:String) {
        if action == "down" {
            if let take = live {
                DispatchQueue.main.async { [weak self,weak take] in
                    guard let self, let take, self.live === take, !take.stopping, take.file == nil, !take.training else { return }
                    self.stop()
                }
                return
            }
            if let tool, NSApp.isActive {
                DispatchQueue.main.async { [weak tool] in tool?.testPress() }
                return
            }
            guard canStartWithShortcut else { return }
            let target = reserveEditor()
            let generation = shortcutGeneration
            DispatchQueue.main.async { [weak self] in
                guard let self, self.shortcutGeneration == generation, self.canStartWithShortcut else {
                    target?.invalidate(); return
                }
                self.start(kind:"dictation",target:target,key:true)
            }
        } else {
            DispatchQueue.main.async { [weak self] in self?.shortcut(action) }
        }
    }

    func shortcut(_ action:String) {
        switch action {
        case "escape":
            abort()
        case "interrupted":
            guard live != nil else { return }
            abort("The shortcut stopped responding. Microphone stopped.")
        case "up":
            guard let take = live, take.shortcut, !take.stopping, take.trigger != "toggle" else { return }
            if take.trigger == "auto" && ProcessInfo.processInfo.systemUptime-take.created < 0.3 { return }
            stop()
        case "inkDown": draw(shift:true)
        case "inkUp": if pen.usingShift { pen.end() }
        default: break
        }
    }
    func toggle() {
        if live != nil { stop() }
        else {
            let systemSound = meeting && !hasEntry && !includeMac.isHidden && includeMac.state == .on
            start(kind:meeting ? "meeting" : "dictation",macAudio:systemSound)
        }
    }
    func start(kind:String, target:AXTarget? = nil, key:Bool = false,
               training:Bool = false, file:FileAudio? = nil, macAudio:Bool = false) {
        let fromPreferences = key && tool?.canLeave == true
        guard atRest, sheet == nil || training || fromPreferences else { target?.invalidate(); return }
        updates.interacted()
        if fromPreferences { tool?.dismiss() }
        let take = Take(kind,target:target,file:file,training:training,key:key,trigger:prefs.str("trigger"))
        take.autoPaste = prefs.flag("autoPaste") && mode.flag("autoPaste")
        if !test && kind == "dictation" && file == nil && !training && (key || target != nil) {
            let generation = NSPasteboard.general.changeCount
            take.clipboardGeneration = generation
            target?.clipboardGeneration = generation
        }
        let meetingNow = kind == "meeting"
        // Only a deliberate click in this meeting can request Mac audio.
        // Shortcuts, practice, file imports and the menu bar never inherit it.
        take.macAudio = meetingNow && macAudio && file == nil && !training && !key
        includeMac.state = .off
        let currentNotes = meetingNow && !hasEntry ? notes.string : (meetingNow ? draftNotes : "")
        let title = file?.source.deletingPathExtension().lastPathComponent ??
                    (meetingNow && !hasEntry ? titleField.stringValue : (meetingNow ? draftTitle : ""))
        if hud.showingNotice { hud.hide() }
        live = take
        keys.active = true
        activity = ProcessInfo.processInfo.beginActivity(options:[.userInitiated,.idleSystemSleepDisabled],reason:"Transcribing on this Mac")
        timer.stringValue = "0:00"
        hud.clock.stringValue = "0:00"
        hud.name.stringValue = take.phase
        hud.previews = prefs.flag("realtime") && kind == "dictation" && !training && file == nil
        hud.updatePreview("")
        wave.clear()
        let destination = target?.name ?? (take.macAudio ? "Microphone + Mac audio" : meetingNow ? "Meeting recorder" : "Review here")
        audioPlayer?.stop()
        if !training {
            if meeting && !hasEntry { draftTitle = titleField.stringValue; draftNotes = notes.string }
            hud.detail.stringValue = "On this Mac   ·   \(destination)"
        } else { self.training?.phase("Starting microphone…") }
        // Start both queues before rebuilding an old transcript, drawing
        // attachments and the history list. The visible capture state and
        // shortcut reservation are already bound to this take.
        connectInput(take,title:title,destination:destination)
        // Denied microphone access can synchronously cancel the take.
        guard live === take else { return }
        if !training {
            if file == nil && !main.isKeyWindow { hud.show(prefs.str("overlay")) }
            let changed = meetingNow != meeting
            lastTabMeeting = meetingNow
            tab.selectedSegment = meetingNow ? 1 : 0
            clearDocument()
            if changed { search.stringValue = ""; offset = 0; libraryPage() }
            notes.string = currentNotes
            titleField.stringValue = title
            heading.stringValue = file == nil ? "Starting…" : "Importing audio"
            subtitle.stringValue = "On this Mac   ·   \(destination)"
            hint.stringValue = prefs.flag("draw") && file == nil ? "Hold Shift and drag to draw. Release Shift to attach." : "Escape cancels."
            hint.isHidden = false
            inform(file == nil ? "Connecting to microphone…" : "Transcribing your file locally…")
        }
        refresh()
    }

    private func connectInput(_ take:Take,title:String,destination:String) {
        let kind = take.kind, target = take.target, file = take.file
        let training = take.training, meetingNow = kind == "meeting"
        let payload:Fields = ["id":take.id,"kind":kind,"app":target?.name ?? "","token":target?.token ?? "",
                              "training":training,"imported":file != nil,"title":title]
        engine.send("begin",payload) { [weak self] value,problem in
            guard let self, self.live === take else { return }
            if let problem { self.abort(problem); return }
            let details = object(value)
            take.autoPaste = details.flag("autoPaste")
            if !training && !take.stopping {
                let place = take.autoPaste || target == nil ? destination : "Review here"
                let label = "\(place)   ·   \(details.str("model"))   ·   \(details.str("mode"))"
                self.subtitle.stringValue = label
                self.hud.detail.stringValue = place
            }
            if let file {
                file.prepare { [weak self] error in
                    guard let self, self.live === take else { return }
                    if let error { self.abort(error) } else { self.readNext(take) }
                }
            }
        }
        guard file == nil else { return }
        // Permission and device start run alongside model initialization.
        mic.begin(id:take.id,device:prefs.str("microphone"),includeMac:take.macAudio,audio:{ [weak self] id,bytes,meter in
            self?.captured(id,bytes,meter)
        },ready:{ [weak self] name in
            guard let self, self.live === take && !take.stopping else { return }
            take.phase = take.macAudio ? "Mic + Mac" : "Listening"
            if training { self.training?.phase("Listening…   0:00 / 0:20") }
            else {
                self.heading.stringValue = meetingNow ? "Recording meeting" : take.phase
                self.hud.name.stringValue = take.phase
                self.inform("\(name)   ·   " + (take.macAudio ? "Mac audio included" : "On this Mac"))
            }
        },error:{ [weak self] id,problem in
            guard let self, self.live?.id == id else { return }
            self.abort(problem)
        })
    }

    func captured(_ id:String,_ data:Data,_ level:Float) {
        guard let take = live, take.id == id, !take.silenced, take.file == nil else { return }
        let maximum = (take.training ? 20 : 3600)*16000
        let count = min(maximum-take.samples,data.count/4)
        guard count > 0 else { return }
        guard engine.audio(count == data.count/4 ? data : Data(data.prefix(count*4)),id:id) else {
            abort("Speech processing fell behind. Your microphone is off."); return
        }
        take.samples += count
        let tick = take.feedback.tick(samples:take.samples,metering:!take.stopping && !take.paused)
        if tick.clock {
            let time = duration(Double(take.samples)/16000)
            if take.training { training?.phase("Listening…   \(time) / 0:20") }
            else {
                timer.stringValue = time
                hud.clock.stringValue = time
            }
        }
        // Audio drives the meter. No display timer or redundant clock layout.
        if tick.meter && take.training {
            training?.meter(level)
        } else if tick.meter {
            if main.occlusionState.contains(.visible) { wave.update(level) }
            if hud.window.isVisible { hud.progress.update(level) }
        }
        if take.samples == maximum { stop() }
    }

    func pauseRecording() {
        guard let take = live, !take.stopping && take.file == nil && !take.training else { return }
        take.paused.toggle()
        mic.setPaused(take.paused)
        if take.paused { if pen.drawing { pen.end() }; wave.clear(); hud.progress.clear() }
        else { take.feedback.resume() }
        take.phase = take.paused ? "Paused" : take.macAudio ? "Mic + Mac" : "Listening"
        heading.stringValue = take.phase
        hud.name.stringValue = take.phase
        refresh()
    }
    @objc func stop() {
        guard let take = live, !take.stopping else { return }
        take.stopping = true
        take.requestedStop = ProcessInfo.processInfo.systemUptime
        let drained = { [weak self] in
            guard let self, self.live === take, !take.silenced else { return }
            take.silenced = true
            self.finalize(take)
        }
        if take.file == nil {
            take.shutdown.begin()
            let overlap = take.kind == "dictation" && !take.training && !take.macAudio
            mic.stop(discard:false,drained:overlap ? drained : nil) { [weak self] in
                guard let self, self.live === take else { return }
                take.shutdown.stopped()
                guard self.live === take else { return }
                if !take.training { self.infoAfterStop(take) }
                drained()
            }
        }
        if pen.drawing { pen.end() }
        take.phase = "Transcribing…"
        if !take.training {
            heading.stringValue = take.phase
            infoAfterStop(take)
        } else { training?.phase(take.phase) }
        refresh()
        if take.file != nil { drained() }
    }
    func infoAfterStop(_ take:Take) {
        hud.name.stringValue = take.phase
        if take.shutdown.closing { hint.stringValue = "Stopping microphone…   ·   Escape cancels the result." }
        else { hint.stringValue = take.macAudio ? "Microphone and Mac audio off   ·   Escape cancels the result." : "Microphone off   ·   Escape cancels the result." }
        inform("Finishing locally…")
    }
    func finalize(_ take:Take) {
        guard live === take, take.silenced, !take.finishing else { return }
        take.finishing = true
        let body:Fields = ["id":take.id,"notes":take.kind == "meeting" ? notes.string : "",
                           "title":take.kind == "meeting" ? titleField.stringValue : ""]
        engine.send("finish",body) { [weak self] result,problem in
            guard let self, self.live === take else { return }
            take.shutdown.afterStop { [weak self,weak take] in
                guard let self, let take, self.live === take else { return }
                self.deliver(take,result,problem)
            }
        }
    }
    private func deliver(_ take:Take,_ result:Any?,_ problem:String?) {
        if let problem { self.abort(problem); return }
        let response = object(result)
        let item = response.fields("entry")
        guard item.str("id") == take.id else { self.abort("A different recording finished. Please try again."); return }
        if take.training {
            self.end(take)
            self.training?.review(item)
            return
        }
        let warning = response.str("warning")
        if let target = take.target, target.token == response.str("token"), warning.isEmpty,
           take.autoPaste, prefs.flag("autoPaste"), take.kind == "dictation", take.file == nil {
            TVInsert(target,item.str("text")) { [weak self] success in
                guard let self, self.live === take else { return }
                self.complete(take,item,success ? "" : (target.reviewReason ?? "Check the original editor before copying."),inserted:success)
            }
        } else {
            complete(take,item,warning,inserted:false)
        }
    }
    func end(_ take:Take, refreshing:Bool = true) {
        take.shutdown.cancel()
        take.target?.invalidate()
        take.file?.cancel()
        pen.cancel()
        live = nil
        take.pendingResult = nil
        hud.hide()
        if let activity { ProcessInfo.processInfo.endActivity(activity); self.activity = nil }
        configure()
        if refreshing { refresh() }
    }
    func complete(_ take:Take, _ item:Fields,_ warning:String,inserted:Bool) {
        // Screenshot encoding must never hold up transcription or insertion.
        if pen.saving {
            take.pendingResult = { [weak self,weak take] in
                guard let self, let take, self.live === take else { return }
                self.complete(take,item,warning,inserted:inserted)
            }
            return
        }
        entry = item
        if take.kind == "meeting" { draftNotes = ""; draftTitle = "" }
        end(take,refreshing:false)
        original = false
        display()
        if !illustrated.isEmpty {
            transient = [take.id:illustrated]
            if prefs.flag("keepDrawings") && prefs.str("retention") != "session" { persistDrawings(take.id) }
            getAnchors()
        }
        search.stringValue = ""
        offset = 0
        libraryPage()
        finishFeedback(take,item.str("text"),warning,inserted:inserted)
        if test { let callback = finishedTest; finishedTest = nil; callback?() }
    }
    func finishFeedback(_ take:Take,_ text:String,_ warning:String,inserted:Bool,board:NSPasteboard? = nil) {
        if inserted {
            inform("Inserted in " + (take.target?.name ?? "your editor"))
            return
        }
        guard take.kind == "dictation", take.file == nil else {
            if !warning.isEmpty { report(warning) }
            return
        }
        guard take.shortcut || !main.isKeyWindow || !warning.isEmpty else { return }
        if take.autoPaste, let initial = take.clipboardGeneration,
           let clipboard = board ?? (test ? nil : NSPasteboard.general),
           TVCopyTranscript(clipboard,take.target?.clipboardGeneration ?? initial,text) {
            let uncertain = take.target?.pasteUnconfirmed == true
            hud.notice(uncertain ? "Copied · Check before pasting" : "Copied · ⌘V to paste",onscreen:!test,copied:true)
            return
        }
        let message:String
        if take.target?.requiresAccess == true && take.autoPaste {
            message = "Editor access needed. Check Settings → Shortcuts."
        } else if take.target?.pasteUnconfirmed == true {
            message = "Couldn’t confirm paste. Check your editor."
        } else if let reason = take.target?.reviewReason {
            message = reason
        } else if !warning.isEmpty {
            message = "Not pasted. Review the transcript in Tess Voice."
        } else {
            message = "Ready to review in Tess Voice."
        }
        hud.notice(message,transcript:text,onscreen:!test)
    }
    func abort(_ problem:String? = nil) {
        guard let take = live else { return }
        if take.file == nil { mic.stop(discard:true) }
        take.target?.invalidate()
        engine.send("cancel",["id":take.id])
        let preserve = take.kind == "meeting"
        let before = preserve ? notes.string : ""
        let name = preserve ? titleField.stringValue : ""
        end(take,refreshing:take.training)
        if take.training {
            training?.cancelled(problem)
        } else {
            clearDocument()
            if preserve { notes.string = before; titleField.stringValue = name }
            refresh()
            inform("Cancelled. Nothing was inserted.")
        }
        if let problem { report(problem) }
    }
    func windowDidResignKey(_ notification:Notification) {
        guard !test, let take = live, !take.training, take.file == nil, !take.hudDismissed,
              !hud.window.isVisible, !pen.drawing else { return }
        hud.show(prefs.str("overlay"))
        hud.updatePreview(take.feedback.words)
    }
    func windowDidBecomeKey(_ notification:Notification) {
        if live?.pinnedHUD == false && hud.window.isVisible { hud.hide() }
    }
    func windowDidChangeOcclusionState(_ notification:Notification) {
        guard let take = live, !take.training, main.occlusionState.contains(.visible) else { return }
        renderPreview(take)
    }
    private func renderPreview(_ take:Take) {
        guard let text = take.feedback.pendingText(visible:test || main.occlusionState.contains(.visible)) else { return }
        let body = liveText.text
        let following = body.selectedRanges.allSatisfy({ $0.rangeValue.length == 0 }) &&
                        (body.string.isEmpty || body.visibleRect.maxY >= body.bounds.maxY-12)
        liveText.string = text
        if following { body.scrollRangeToVisible(NSRange(location:(text as NSString).length,length:0)) }
    }
    private func previewWords(_ text:String, for take:Take, revision:Int? = nil) {
        let first = take.feedback.words.isEmpty
        guard prefs.flag("realtime"), take.feedback.revise(text,revision:revision) else { return }
        if test && finishedTest != nil && first && revision != nil {
            print("first partial \(Int(1000*(ProcessInfo.processInfo.systemUptime-take.created))) ms")
        }
        if take.kind == "dictation" && take.file == nil && (hud.window.isVisible || test) {
            hud.updatePreview(text)
        }
        renderPreview(take)
    }
    func event(_ data:Fields) {
        switch data.str("type") {
        case "preview":
            let preview = data.fields("preview")
            guard let take = live, take.id == preview.str("id"), !take.training, !take.cleaning else { return }
            // Tentative text already includes any separating whitespace.
            previewWords(preview.str("committed")+preview.str("tentative"),for:take,revision:preview.number("revision"))
        case "cleaning":
            guard let take = live, take.id == data.str("id") else { return }
            take.cleaning = true
            previewWords(data.str("draft"),for:take)
            take.phase = "Formatting…"
            heading.stringValue = take.phase
            infoAfterStop(take)
            hud.detail.stringValue = (take.target?.name ?? "Review here") + "   ·   Skip to use the original words"
            refresh()
        case "failure":
            guard live?.id == data.str("id") else { return }
            abort(data.str("error"))
        case "memory":
            transient = transient.filter { $0.key == currentID }
            audioPlayer?.stop()
            audioPlayer = nil
        case "progress": tool?.progress(data.fields("progress"))
        default: break
        }
    }
    func draw(shift:Bool = false, pointer:CGPoint? = nil) {
        guard let take = live, keys.canDraw, !take.stopping, !take.training, !pen.drawing, !pen.saving else { return }
        guard illustrated.count < 8 else { inform("Eight drawings attached. Remove one to add another."); return }
        do { try pen.begin(shift:shift,covering:[main,hud.window],pointer:pointer) }
        catch { inform(error.localizedDescription); hud.detail.stringValue = error.localizedDescription }
    }
    func trace(_ point:CGPoint, begin:Bool) {
        guard let take = live, keys.canDraw else { return }
        // CGEvent uses the upper left of the primary display. Keep the tap
        // short and process strokes in the same FIFO as shortcut release.
        DispatchQueue.main.async { [weak self,weak take] in
            guard let self, let take, self.live === take, self.keys.canDraw,
                  let top = NSScreen.screens.first?.frame.maxY else { return }
            let cursor = CGPoint(x:point.x,y:top-point.y)
            if begin && !self.pen.drawing { self.draw(shift:true,pointer:cursor) }
            self.pen.trace(cursor,begin:begin)
        }
    }
    func receivedDrawing(_ result:Result<Drawing,Error>) {
        guard let take = live, !take.training else { return }
        switch result {
        case .success(let drawing):
            illustrated.append(drawing)
            hud.confirmDrawing()
            updatePictures()
            hud.detail.stringValue = "\(illustrated.count) attached   ·   ⇧ drag to draw"
            inform("Drawing attached. Click or drag it to copy.")
        case .failure(let problem): inform(problem.localizedDescription)
        }
        let pending = take.pendingResult
        take.pendingResult = nil
        pending?()
    }
    func updatePictures() {
        pictures.arrangedSubviews.forEach { pictures.removeArrangedSubview($0); $0.removeFromSuperview() }
        for item in illustrated {
            let thumb = PictureButton(frame:.zero)
            thumb.photo = item
            thumb.image = item.image
            thumb.imageScaling = .scaleProportionallyUpOrDown
            thumb.setAccessibilityLabel("Drawing at \(duration(Double(item.offsetMs)/1000))")
            thumb.toolTip = "Click to copy or drag this picture"
            thumb.copied = { [weak self] in self?.inform("Picture copied.") }
            pictures.addArrangedSubview(thumb.wide(43).tall(39))
        }
        pictureBar.isHidden = illustrated.isEmpty || editing
        undoInk.isHidden = illustrated.isEmpty || editing
    }
    func persistDrawings(_ id:String) {
        let frames = illustrated.map(\.json)
        engine.send("saveDrawings",["id":id,"drawings":frames]) { [weak self] value,problem in
            guard let self else { return }
            if let problem { self.report(problem); return }
            if value as? Bool == true {
                self.transient.removeValue(forKey:id)
                self.savedIDs.insert(id)
                if self.currentID == id { self.updateHint() }
            }
        }
    }
    func removeDrawing() {
        guard !illustrated.isEmpty else { return }
        illustrated.removeLast()
        updatePictures()
        guard hasEntry else { return }
        let id = currentID
        transient[id] = illustrated
        if savedIDs.contains(id) {
            if illustrated.isEmpty || !prefs.flag("keepDrawings") {
                engine.send("removeDrawings",["id":id])
                savedIDs.remove(id)
            } else { persistDrawings(id) }
        }
        renderText()
        updateHint()
    }
    func importFile() {
        guard atRest, sheet == nil else { return }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.audio,.movie,.mpeg4Movie]
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        start(kind:meeting ? "meeting" : "file",file:FileAudio(url))
    }
    func readNext(_ take:Take) {
        guard live === take, let file = take.file else { return }
        file.next { [weak self] bytes,progress,problem in
            guard let self, self.live === take else { return }
            if let problem { self.abort(problem); return }
            guard let bytes else { self.stop(); return }
            take.samples += bytes.count/4
            self.timer.stringValue = duration(Double(take.samples)/16000)
            self.inform("Transcribing \(Int(progress*100))%   ·   On this Mac")
            self.engine.send("importChunk",["id":take.id,"pcm":bytes.base64EncodedString()]) { [weak self] _,problem in
                guard let self, self.live === take else { return }
                if let problem { self.abort(problem) } else { self.readNext(take) }
            }
        }
    }
}
