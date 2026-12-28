import AppKit
import AVFoundation
import UniformTypeIdentifiers

extension VoiceApp {
    @objc func audioChoiceChanged() { updateHint() }
    func updateHint() {
        if live != nil { return }
        let names = system["shortcutKeyNames"] as? [String:String] ?? [:]
        let shortcut = ShortcutCapture.display(prefs.str("shortcut"),names:names)
        let mixed = includeMac.state == .on
        let canHold = bound && !shortcut.isEmpty && !meeting
        emptyHeading.stringValue = meeting ? "New meeting" : ready ? "Ready to dictate" : brandName
        emptyKeys.shortcut = shortcut
        shortcutLine.isHidden = !canHold
        switch prefs.str("trigger") {
        case "toggle":
            holdLabel.stringValue = "Tap"
            tailLabel.stringValue = "to start and stop"
        case "auto":
            holdLabel.stringValue = "Hold or tap"
            tailLabel.stringValue = "to dictate"
        default:
            holdLabel.stringValue = "Hold"
            tailLabel.stringValue = "to dictate"
        }
        let keyUnavailable = !bound && needsKeyAccess && !shortcut.isEmpty
        emptyText.stringValue = meeting ? "Click the microphone to record." :
            keyUnavailable ? "\(shortcut) is unavailable in other apps." :
            (needsAccess ? "Set up auto-paste" : "Click the microphone to begin.")
        emptyText.isHidden = canHold
        if meeting {
            emptyLine.stringValue = (mixed ? "Microphone and sound from all apps." : "Microphone only.")+" Get everyone’s permission first."
        } else if keyUnavailable {
            emptyLine.stringValue = offerModifierAccess ?
                "Use ⌥ Space or allow Input Monitoring for \(shortcut)." :
                "Use ⌥ Space or choose a different shortcut."
        } else if needsAccess {
            emptyLine.stringValue = accessInstructions
        } else {
            emptyLine.stringValue = ""
        }
        emptyLine.isHidden = !meeting && (!ready || (!keyUnavailable && !needsAccess))
        setupLine.isHidden = !ready || meeting || (canHold && !needsAccess)
        standardShortcut.isHidden = bound || !needsKeyAccess
        quickSetup.title = offerModifierAccess ? "Input Monitoring…" : needsAccess ? "Enable Accessibility…" :
            shortcut.isEmpty ? "Set a shortcut" : "Change shortcut"
        quickSetup.image = icon(offerModifierAccess ? "hand.raised" : needsAccess ? "accessibility" : "keyboard",14)
        var note = ""
        if hasEntry && !illustrated.isEmpty && !savedIDs.contains(currentID) {
            note = "Pictures are temporary. Copy or drag them before leaving this transcript."
        } else if !hasEntry && meeting && mixed {
            note = "Use headphones to avoid echo."
        }
        hint.stringValue = note
        hint.isHidden = note.isEmpty
        let modelID = mode.str("modelId").isEmpty ? prefs.str("modelId") : mode.str("modelId")
        let model = system.rows("models").first { $0.str("id") == modelID }
        let engineName = system.flag("accelerated") && modelID == nanoID ? "Neural Engine" : "On this Mac"
        let cleanup = mode.flag("cleanup") && mode.str("languageModel") == s1ID ? "  ·  S1-mini" : ""
        modes.toolTip = "Formatting mode  ·  "+engineName+"  ·  "+(model?.str("name") ?? "No speech model")+cleanup
        if ready && !hasEntry {
            inform(model?.flag("installed") == true ?
                   (prefs.flag("keepAudio") ? "Audio retention is on." : "On device · Audio discarded after transcription") :
                   "Install a speech model in Settings → Models.")
        }
    }

    // History replies can arrive while a recording is starting. Updating a
    // search result should never lay out the document or reset the recorder.
    func refreshSidebar() {
        tab.isEnabled = atRest
        openFile.isEnabled = atRest
        gear.isEnabled = atRest
        newEntry.isEnabled = atRest
        search.isEnabled = atRest
        library.isEnabled = atRest
        libraryScroll.alphaValue = atRest || !ready ? 1 : 0.45
        search.placeholderString = meeting ? "Search meetings" : "Search dictations"
        noHistory.isHidden = !rows.isEmpty
        noHistory.stringValue = !search.stringValue.isEmpty ? "No matches. Try a different word." :
            meeting ? "No meetings yet" : "No dictations yet"
        let paged = offset > 0 || rows.count == 80
        pager.isHidden = !paged
        previousPage.isEnabled = atRest && offset > 0
        nextPage.isEnabled = atRest && rows.count == 80
    }

    func refresh() {
        let busy = live != nil
        let dictation = !meeting
        let history = hasEntry && !busy
        let showing = history && !editing
        let take = live
        let importing = take?.file != nil
        let canStop = busy && take?.stopping != true && !importing
        let canDraw = prefs.flag("draw") && take?.training != true
        keys.active = busy
        keys.canDraw = canStop && canDraw && take?.paused != true
        refreshSidebar()

        record.isEnabled = (atRest || canStop) && sheet == nil
        let symbol = !busy ? "mic.fill" : canStop ? "stop.fill" : "ellipsis"
        record.image = icon(symbol,busy || hasEntry ? 20 : 27)
        record.tone = busy ? .live : .primary
        record.describe(!busy ? (meeting ? "Record meeting" : "Record") : take?.stopping == true ? "Finishing…" :
                        importing ? "Importing…" : "Stop recording")
        cancel.isHidden = !busy
        timer.isHidden = !busy
        pause.isHidden = !canStop || take?.training == true
        pause.image = icon(take?.paused == true ? "play.fill" : "pause.fill",15)
        pause.describe(take?.paused == true ? "Resume recording" : "Pause recording")
        pencil.isHidden = !canStop || !canDraw
        pencil.isEnabled = keys.canDraw
        skip.isHidden = take?.cleaning != true
        options.isHidden = busy || history || editing
        modes.isEnabled = atRest
        console.isHidden = editing
        wave.meeting = meeting
        if take?.paused == true || take?.stopping == true { wave.clear() }

        hud.show(take?.stopping == true ? .working : take?.paused == true ? .paused : .live)
        hud.pause.isHidden = pause.isHidden
        hud.pause.image = icon(take?.paused == true ? "play.fill" : "pause.fill",14)
        hud.pause.describe(take?.paused == true ? "Resume recording" : "Pause recording")
        let canSkip = take?.cleaning == true
        hud.stop.isEnabled = canStop || canSkip
        hud.stop.image = icon(canSkip ? "forward.end.fill" : "stop.fill",12)
        hud.stop.tone = canSkip ? .primary : .live
        hud.stop.describe(canSkip ? "Use the original words now" : "Stop recording")
        hud.draw.isHidden = !canStop || !canDraw
        hud.draw.isEnabled = keys.canDraw

        titles.isHidden = !busy && !history
        actions.isHidden = !showing && !editing
        if actions.isHidden {
            titleBesideActions.isActive = false
            titleAcrossPage.isActive = true
        } else {
            titleAcrossPage.isActive = false
            titleBesideActions.isActive = true
        }
        copyButton.isHidden = !showing
        editButton.isHidden = !showing
        raw.isHidden = !showing || entry.str("text") == entry.str("raw")
        raw.title = original ? "Formatted" : "Original"
        more.isHidden = !showing
        dropEdit.isHidden = !editing
        saveEdit.isHidden = !editing

        includeMac.isHidden = !MeetingAudio.supported || !meeting || busy || history || editing
        if includeMac.isHidden { includeMac.state = .off }
        notes.text.isEditable = (!history || editing) && take?.stopping != true
        titleField.isEditable = (!history || editing) && take?.stopping != true
        titleField.isHidden = showing
        titleRule.isHidden = showing
        let hadNotes = !notesCard.isHidden, wasEmpty = !empty.isHidden
        // An imported or untouched meeting has no notes to show, so the
        // transcript takes the whole page until you choose Edit.
        notesCard.isHidden = dictation || (showing && notes.string.isEmpty)
        empty.isHidden = busy || history
        if !wasEmpty && !empty.isHidden { Motion.appear(empty); Motion.appear(options) }
        if !hadNotes && !notesCard.isHidden { Motion.appear(notesCard) }
        liveText.isHidden = !empty.isHidden
        liveText.text.isEditable = editing
        liveText.text.allowsUndo = editing
        pictureBar.isHidden = illustrated.isEmpty || editing
        undoInk.isHidden = illustrated.isEmpty || editing || (busy && !canStop)
        if busy { hint.isHidden = false } else { updateHint() }
        arrange()

        tray?.button?.image = busy ? icon("record.circle.fill",17) : trayMark
        tray?.button?.contentTintColor = busy ? .systemRed : nil
        tray?.button?.toolTip = busy ? "Tess Voice · \(take!.phase)" : brandName
    }

    func arrange() {
        guard arranged else { return }
        let next:Stage = live != nil ? .live : editing ? .editing : hasEntry ? .review : .ready
        let beside = !notesCard.isHidden
        guard next != stage || beside != split else { clearConsole(); return }
        if next != stage && next != .ready && next != .live && stage != .live { Motion.soften(editorContainer) }
        stage = next
        split = beside
        Motion.settle(root,{ compose() })
    }
    func compose() {
        let ready = stage == .ready, live = stage == .live
        // A finished transcript scrolls beneath the glass. While words arrive
        // or you type, the page ends above it so the last line stays in view.
        let above = live || stage == .editing
        NSLayoutConstraint.deactivate([split ? deskWide : deskSplit,ready ? dockLow : dockHigh,above ? textBeneath : textAbove])
        NSLayoutConstraint.activate([split ? deskSplit : deskWide,ready ? dockHigh : dockLow,above ? textAbove : textBeneath])
        dockWidth.constant = ready ? 92 : live ? 372 : 76
        dockHeight.constant = ready ? 92 : live ? 72 : 76
        record.side = ready ? 78 : 56
        // A page you are reading has no string behind it.
        wave.isHidden = !live
        wave.resting = ready ? 0.84 : 0.14
        wave.strength = ready ? 1 : 0.55
        clearConsole()
    }
    // Leave room for the dock, and for drawings while there are any.
    func clearConsole() {
        let shelf:CGFloat = pictureBar.isHidden ? 0 : 70
        textAbove.constant = -30-shelf
        editorContainer.foot = stage == .review ? 46 : 18
        let bottom = stage == .review ? 104+shelf : 0
        guard liveText.contentInsets.bottom != bottom else { return }
        liveText.contentInsets = NSEdgeInsets(top:0,left:0,bottom:bottom,right:0)
    }

    func clearDocument() {
        entryVersion += 1
        audioPlayer?.stop()
        audioPlayer = nil
        entry = [:]
        words.removeAll()
        illustrated.removeAll()
        pictures.arrangedSubviews.forEach { pictures.removeArrangedSubview($0); $0.removeFromSuperview() }
        original = false
        liveText.string = ""
        titleField.stringValue = ""
        notes.string = ""
        selecting = true
        library.deselectAll(nil)
        selecting = false
    }
    func fresh() {
        guard live == nil && !editing else { return }
        clearDocument()
        if meeting { notes.string = draftNotes; titleField.stringValue = draftTitle }
        refresh()
    }
    // An unsent meeting page is already fresh. Never throw away its notes.
    func startFresh() {
        if hasEntry || !meeting { fresh() }
        if meeting { main.makeFirstResponder(titleField) }
    }
    func switchTab() {
        guard atRest else { return }
        if lastTabMeeting && !hasEntry { draftNotes = notes.string; draftTitle = titleField.stringValue }
        lastTabMeeting = meeting
        offset = 0
        search.stringValue = ""
        showRows([])
        fresh()
        libraryPage()
    }
    func loadEntry(_ id:String) {
        if meeting && !hasEntry { draftNotes = notes.string; draftTitle = titleField.stringValue }
        entryVersion += 1
        let version = entryVersion
        engine.send("entry",["id":id]) { [weak self] result,problem in
            guard let self, self.atRest, self.entryVersion == version else { return }
            if let problem { self.report(problem); return }
            let value = object(result)
            self.audioPlayer?.stop()
            self.audioPlayer = nil
            self.entry = value.fields("entry")
            self.original = false
            self.words = []
            let stored = value.rows("drawings").compactMap(Drawing.init)
            if !stored.isEmpty { self.savedIDs.insert(id) }
            self.illustrated = self.transient[id] ?? stored
            self.display()
            self.getAnchors()
        }
    }
    func getAnchors() {
        guard hasEntry, !illustrated.isEmpty else { return }
        let id = currentID
        engine.send("words",["id":id]) { [weak self] result,_ in
            guard let self, self.currentID == id, self.atRest else { return }
            self.words = result as? [Fields] ?? []
            self.renderText()
        }
    }
    func renderText() {
        if illustrated.isEmpty { liveText.string = chosenText }
        else { liveText.show(RichTranscript.render(chosenText,drawings:illustrated,words:words,width:liveText.bounds.width)) }
        liveText.text.scrollToBeginningOfDocument(nil)
    }
    func display() {
        guard hasEntry else { refresh(); return }
        let name = entry.str("title"), created = entry.decimal("created") > 0
        heading.stringValue = !name.isEmpty ? name : created ? HistoryDates.moment.string(from:HistoryDates.stamp(entry)) :
            meeting ? "Meeting" : "Dictation"
        heading.toolTip = heading.stringValue
        subtitle.stringValue = [original ? "Original speech" : "",entry.str("mode"),duration(entry.decimal("duration"))]
            .filter { !$0.isEmpty }.joined(separator:"  ·  ")
        subtitle.toolTip = entry.str("model")
        notes.string = entry.str("notes")
        titleField.stringValue = name
        renderText()
        updatePictures()
        refresh()
        let voice = entry.number("voiceMs"), cleaned = entry.number("cleanupMs")
        inform("Transcribed on this Mac.")
        status.toolTip = "\(entry.str("formatter","On device"))  ·  \(voice) ms to transcribe  ·  \(cleaned) ms to format after Stop"
    }
    func copyTranscript() {
        guard hasEntry else { return }
        if illustrated.isEmpty {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(chosenText,forType:.string)
        } else {
            RichTranscript.copy(liveText.text.attributedString(),plain:chosenText)
        }
        copyButton.acknowledge()
        inform(illustrated.isEmpty ? "Copied transcript." : "Copied text and pictures. Plain text apps receive the transcript.")
    }
    func edit(_ active:Bool) {
        guard live == nil && hasEntry else { return }
        editing = active
        configure()
        if active {
            liveText.string = chosenText
            refresh()
            main.makeFirstResponder(liveText.text)
            inform("The original speech stays available after edits.")
        } else { display() }
    }
    func persistEdit() {
        guard editing else { return }
        let id = currentID
        let change:Fields = ["text":liveText.string,"title":titleField.stringValue,"notes":notes.string]
        engine.send("edit",["id":id,"change":change]) { [weak self] result,problem in
            guard let self, self.currentID == id, self.editing else { return }
            if let problem { self.report(problem); return }
            self.entry = object(result)
            self.original = false
            self.edit(false)
            self.libraryPage()
        }
    }
    func confirm(_ question:String,_ detail:String, _ accept:String)->Bool {
        let box = NSAlert()
        box.messageText = question
        box.informativeText = detail
        box.addButton(withTitle:"Cancel")
        box.addButton(withTitle:accept)
        return box.runModal() == .alertSecondButtonReturn
    }
    func entryMenu() {
        let menu = NSMenu()
        func add(_ name:String,_ symbol:String,_ selector:Selector) {
            let item = menu.addItem(withTitle:name,action:selector,keyEquivalent:"")
            item.target = self
            item.image = icon(symbol)
        }
        let again = menu.addItem(withTitle:"Reformat as",action:nil,keyEquivalent:"")
        again.image = icon("wand.and.stars")
        let styles = NSMenu()
        for row in prefs.rows("modes") {
            let style = styles.addItem(withTitle:row.str("name"),action:#selector(reformat(_:)),keyEquivalent:"")
            style.target = self
            style.representedObject = row.str("id")
        }
        again.submenu = styles
        add("Export text…","doc.plaintext",#selector(exportText))
        if !illustrated.isEmpty { add("Export with drawings…","doc.richtext",#selector(exportRich)) }
        if entry.flag("audio") {
            let playing = audioPlayer?.isPlaying == true
            add(playing ? "Stop playback" : "Play recording",playing ? "stop" : "play",#selector(playAudio))
        }
        menu.addItem(.separator())
        add("Delete recording…","trash",#selector(deleteEntry))
        menu.popUp(positioning:nil,at:.init(x:0,y:more.bounds.height+4),in:more)
    }
    @objc func reformat(_ sender:NSMenuItem) {
        guard atRest && hasEntry, let style = sender.representedObject as? String else { return }
        if entry.str("text") != entry.str("raw") && !confirm("Replace the formatted text?", "Your original speech is retained. Manual edits to the formatted text will be replaced.", "Reformat") { return }
        let id = currentID
        inform("Formatting on this Mac…")
        engine.send("reprocess",["id":id,"mode":style]) { [weak self] result,problem in
            guard let self, self.currentID == id && self.atRest else { return }
            if let problem { self.report(problem); return }
            self.entry = object(result)
            self.original = false
            self.display()
            self.libraryPage()
        }
    }
    @objc func deleteEntry() {
        guard atRest && hasEntry, confirm("Delete this recording?", "This permanently removes the transcript, its notes, saved audio and drawings.", "Delete") else { return }
        let id = currentID
        engine.send("delete",["ids":[id]]) { [weak self] _,problem in
            guard let self else { return }
            if let problem { self.report(problem); return }
            self.transient.removeValue(forKey:id)
            self.savedIDs.remove(id)
            if self.currentID == id { self.fresh() }
            self.libraryPage()
        }
    }
    @objc func exportText() {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.plainText]
        panel.nameFieldStringValue = "Tess Voice.txt"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        let data = [entry.str("title"),chosenText,entry.str("notes")].filter { !$0.isEmpty }.joined(separator:"\n\n")
        do { try data.write(to:url,atomically:true,encoding:.utf8); inform("Saved text.") }
        catch { report(error.localizedDescription) }
    }
    @objc func exportRich() {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.rtfd]
        panel.nameFieldStringValue = "Tess Voice.rtfd"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let rich = liveText.text.attributedString()
            let file = try rich.fileWrapper(from:NSRange(location:0,length:rich.length),documentAttributes:[.documentType:NSAttributedString.DocumentType.rtfd])
            try file.write(to:url,options:.atomic,originalContentsURL:nil)
            inform("Saved text and drawings.")
        } catch { report(error.localizedDescription) }
    }
    @objc func playAudio() {
        if let player = audioPlayer, player.isPlaying { player.stop(); audioPlayer = nil; return }
        let id = currentID
        let player = Playback(engine,id:id) { [weak self] error in self?.report(error) }
        audioPlayer = player
        player.play()
    }
}
