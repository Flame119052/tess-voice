import AppKit
import AVFoundation
import ServiceManagement

// Flipped document and clip views share the same origin. Short pages stay
// aligned under the heading and long pages scroll without moving navigation.
private final class TopClip: NSClipView { override var isFlipped: Bool { true } }
final class PageScroll: NSScrollView {
    private let page = Flipped()
    init() {
        super.init(frame:.zero)
        contentView = TopClip()
        drawsBackground = false
        hasVerticalScroller = true
        autohidesScrollers = true
        verticalScrollElasticity = .allowed
        page.translatesAutoresizingMaskIntoConstraints = false
        documentView = page
        NSLayoutConstraint.activate([
            page.topAnchor.constraint(equalTo:contentView.topAnchor),
            page.leftAnchor.constraint(equalTo:contentView.leftAnchor),
            page.widthAnchor.constraint(equalTo:contentView.widthAnchor)
        ])
    }
    required init?(coder:NSCoder) { fatalError() }
    func show(_ view:NSView,keepingPlace:Bool = false) {
        let place = contentView.bounds.origin
        page.subviews.forEach { $0.removeFromSuperview() }
        view.fill(page,2,2)
        if keepingPlace { layoutSubtreeIfNeeded() }
        contentView.scroll(to:keepingPlace ? place : .zero)
        reflectScrolledClipView(contentView)
        if !keepingPlace { Motion.soften(self) }
    }
}

@MainActor func section(_ title:String,_ rows:[NSView]) -> NSView {
    var parts = [NSView]()
    for (index,line) in rows.enumerated() {
        if index > 0 { parts.append(divider()) }
        parts.append(line)
    }
    let card = Paper(Palette.paper,16)
    stack(parts,true,0).fill(card,16,3)
    if title.isEmpty { return card }
    return stack([label(title,13,.semibold),card],true,8)
}
@MainActor func setting(_ title:String,_ note:String = "",_ controls:NSView...) -> NSView {
    settingRow(title,note.isEmpty ? nil : paragraph(note,12),controls)
}
@MainActor private func settingRow(_ title:String,_ note:NSTextField?,_ controls:[NSView]) -> NSView {
    let name = label(title,13,.medium)
    let words = stack([name,note].compactMap { $0 },true,3)
    words.setHuggingPriority(.init(1),for:.horizontal)
    let line = stack([words]+controls,false,8)
    line.setCustomSpacing(16,after:words)
    line.edgeInsets = NSEdgeInsets(top:10,left:0,bottom:10,right:0)
    line.heightAnchor.constraint(greaterThanOrEqualToConstant:48).isActive = true
    return line
}
@MainActor func padded(_ view:NSView) -> NSView {
    let wrapper = NSView()
    view.fill(wrapper,0,12)
    return wrapper
}

@MainActor class PanelController: NSObject, NSWindowDelegate {
    unowned let app:VoiceApp
    let panel:NSPanel
    let body = NSView()
    let message = paragraph("",12)
    let close = Push("Done",primary:true)
    let actionBar = NSStackView()
    let heading: NSTextField
    let rail:NSView?
    var afterDismiss:(()->Void)?
    init(_ owner:VoiceApp,_ title:String,_ width:CGFloat = 660,_ height:CGFloat = 536,sidebar:Bool = false) {
        app = owner
        panel = NSPanel(contentRect:.init(x:0,y:0,width:width,height:height),
                        styleMask:[.titled,.closable,.fullSizeContentView],backing:.buffered,defer:false)
        heading = label(title,26,.semibold)
        let inset = sidebar ? Surface(18) : nil
        rail = inset?.content
        super.init()
        panel.title = title
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = false
        panel.delegate = self
        let outer = Backdrop()
        panel.contentView = outer
        heading.font = headline(26)
        heading.setContentCompressionResistancePriority(.required,for:.vertical)
        actionBar.orientation = .horizontal
        actionBar.alignment = .centerY
        actionBar.spacing = 8
        message.maximumNumberOfLines = 2
        message.lineBreakMode = .byTruncatingTail
        message.setContentHuggingPriority(.init(1),for:.horizontal)
        let footer = row(message,actionBar,close)
        if let inset {
            inset.translatesAutoresizingMaskIntoConstraints = false
            outer.addSubview(inset)
            NSLayoutConstraint.activate([
                inset.topAnchor.constraint(equalTo:outer.topAnchor,constant:8),
                inset.leftAnchor.constraint(equalTo:outer.leftAnchor,constant:8),
                inset.widthAnchor.constraint(equalToConstant:196),
                inset.bottomAnchor.constraint(equalTo:outer.bottomAnchor,constant:-8)
            ])
        } else { close.tone = .quiet }
        for item in [heading,body,footer] as [NSView] {
            item.translatesAutoresizingMaskIntoConstraints = false
            outer.addSubview(item)
            item.leftAnchor.constraint(equalTo:outer.leftAnchor,constant:sidebar ? 234 : 32).isActive = true
            item.rightAnchor.constraint(equalTo:outer.rightAnchor,constant:-32).isActive = true
        }
        NSLayoutConstraint.activate([
            outer.widthAnchor.constraint(equalToConstant:width),
            outer.heightAnchor.constraint(equalToConstant:height),
            heading.centerYAnchor.constraint(equalTo:outer.topAnchor,constant:40),
            body.topAnchor.constraint(equalTo:outer.topAnchor,constant:78),
            body.bottomAnchor.constraint(equalTo:outer.bottomAnchor,constant:-78),
            footer.centerYAnchor.constraint(equalTo:outer.bottomAnchor,constant:-38)
        ])
        close.invoke = { [weak self] in self?.dismiss() }
    }
    func present() {
        app.show()
        app.sheet = self
        app.configure()
        app.main.beginSheet(panel) { [weak self] _ in
            guard let self else { return }
            self.app.sheet = nil
            self.app.training = nil
            self.app.tool = nil
            self.app.configure()
            self.app.refresh()
            let action = self.afterDismiss
            self.afterDismiss = nil
            action?()
        }
    }
    func notice(_ text:String,_ error:Bool = false) {
        message.stringValue = text
        message.toolTip = text.isEmpty ? nil : text
        message.textColor = error ? Palette.pen : .secondaryLabelColor
    }
    func dismiss() { app.main.endSheet(panel) }
    func windowShouldClose(_ sender:NSWindow)->Bool { dismiss(); return false }
}
extension VoiceApp {
    @objc func settings() { openShortcuts(record:false) }
    func openShortcuts(record:Bool) {
        guard atRest && sheet == nil else { return }
        let controller = PreferencesPanel(self)
        controller.recordOnOpen = record
        tool = controller
        controller.present()
        controller.updateAccess()
    }
    @objc func teachVoice() {
        guard atRest && sheet == nil else { return }
        let controller = Practice(self)
        training = controller
        controller.present()
    }
}

// Filter by the words a person knows, including options inside a subpage.
private enum Topic:Int,CaseIterable {
    case shortcuts, recording, modes, vocabulary, models, performance, general, privacy
    var item:(String,String,String) {
        switch self {
        case .shortcuts: return ("Shortcuts","keyboard","keys hotkey accessibility hold toggle tap paste insertion draw shift")
        case .recording: return ("Recording","mic","microphone audio device input live preview floating recorder overlay compact mini")
        case .modes: return ("Dictation modes","text.cursor","language punctuation format style app automatic insert translate cleanup prompt")
        case .vocabulary: return ("Vocabulary","character.book.closed","dictionary custom words spelling spellings aliases names replace")
        case .models: return ("Models","waveform","download install remove import speech language cohere nano s1 mini superwhisper")
        case .performance: return ("Performance","gauge.with.dots.needle.67percent","speed memory ram cpu gpu npu neural engine core ml metal battery")
        case .general: return ("General","gearshape","system launch open login start theme dark light appearance dock update release beta stable")
        case .privacy: return ("Privacy","hand.raised","storage directory folder data permissions history retention delete audio playback save drawing")
        }
    }
}

@MainActor final class PreferencesPanel: PanelController, NSSearchFieldDelegate {
    private let filter = SidebarSearch()
    private let links = NSView()
    private var selector = NavList("Settings",[])
    private var visibleTopics = Topic.allCases
    let page = PageScroll()
    private var commit:()->Bool = { true }
    private var saving = false
    private var moving = false
    private var proceed:()->Void = {}, remain:()->Void = {}
    private var current = Topic.shortcuts
    private var downloading = ""
    private let apply = Push("Save",primary:true)
    private let revert = Push("Revert").borderless()
    private let progressBar = NSProgressIndicator()
    private var dirty = false { didSet { showChanges() } }
    private var recorder:ShortcutRecorder?
    var recordOnOpen = false
    private var checking = false
    private var shortcutsStatus:((Bool)->Void)?
    private var onAccess:(()->Void)?
    private var wordEditor:WordEditor?
    private var browse = false
    private var scheduled = [(Fields,()->Void)]()
    var canBind:Bool {
        !checking && recorder?.listening != true && downloading.isEmpty &&
        (current == .shortcuts || (!NSApp.isActive && !dirty && !saving))
    }
    var canLeave:Bool { canBind && !dirty && !saving && !NSApp.isActive }
    init(_ owner:VoiceApp) {
        super.init(owner,"Settings",824,598,sidebar:true)
        progressBar.isIndeterminate = false
        progressBar.maxValue = 1
        progressBar.setAccessibilityLabel("Download progress")
        let title = label("Settings",16,.semibold)
        filter.placeholderString = "Search settings"
        filter.setAccessibilityLabel("Search settings")
        filter.delegate = self
        filter.target = self
        filter.action = #selector(jump)
        filter.sendsWholeSearchString = true
        panel.initialFirstResponder = close
        let top = stack([title,searchWell(filter),links],true,16)
        top.translatesAutoresizingMaskIntoConstraints = false
        if let rail {
            rail.addSubview(top)
            NSLayoutConstraint.activate([
                top.leftAnchor.constraint(equalTo:rail.leftAnchor,constant:12),
                top.rightAnchor.constraint(equalTo:rail.rightAnchor,constant:-12),
                top.topAnchor.constraint(equalTo:rail.topAnchor,constant:22),
                top.bottomAnchor.constraint(lessThanOrEqualTo:rail.bottomAnchor,constant:-12)
            ])
        }
        page.fill(body)
        actionBar.addArrangedSubview(revert)
        actionBar.addArrangedSubview(apply)
        apply.invoke = { [weak self] in
            guard let self, !self.saving else { return }
            _ = self.commit()
        }
        revert.invoke = { [weak self] in self?.open() }
        buildLinks()
        open()
    }
    private func buildLinks() {
        links.subviews.forEach { $0.removeFromSuperview() }
        let query = filter.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        visibleTopics = Topic.allCases.filter { topic in
            let (title,_,keywords) = topic.item
            return query.isEmpty || (title+" "+keywords).localizedCaseInsensitiveContains(query)
        }
        if visibleTopics.isEmpty {
            paragraph("No matches",13).fill(links,8,4)
            return
        }
        selector = NavList("Settings",visibleTopics.map { ($0.item.0,$0.item.1) })
        selector.selectedSegment = visibleTopics.firstIndex(of:current) ?? -1
        selector.choose = { [weak self] in
            guard let self, self.visibleTopics.indices.contains(self.selector.selectedSegment) else { return }
            self.change(self.visibleTopics[self.selector.selectedSegment])
        }
        selector.fill(links)
    }
    func controlTextDidChange(_ notification:Notification) { buildLinks() }
    var capturingShortcut:Bool { recorder?.listening == true }
    func findSetting() { panel.makeFirstResponder(filter); filter.selectText(nil) }
    func escapeSettings() {
        if capturingShortcut { recorder?.cancel(); return }
        if !filter.stringValue.isEmpty {
            filter.stringValue = ""
            buildLinks()
            return
        }
        dismiss()
    }
    func saveSettings() { if dirty && !saving { _ = commit() } }
    @objc private func jump() {
        guard !filter.stringValue.isEmpty, let first = visibleTopics.first else { return }
        change(first)
        panel.makeFirstResponder(nil)
    }
    private func showChanges() {
        apply.isHidden = !dirty
        revert.isHidden = !dirty
        close.tone = dirty ? .quiet : .primary
    }
    private func touch() {
        if !dirty { dirty = true; notice("") }
    }
    private func settle(_ next:@escaping ()->Void,otherwise stay:@escaping ()->Void = {}) {
        recorder?.cancel()
        guard dirty || saving || checking else { next(); return }
        moving = true
        proceed = next
        remain = stay
        if dirty && !saving && !checking && !commit() { finish(false) }
    }
    private func finish(_ saved:Bool) {
        moving = false
        let next = saved ? proceed : remain
        proceed = {}
        remain = {}
        next()
    }
    private func change(_ topic:Topic) {
        guard downloading.isEmpty else { return }
        settle({ [weak self] in
            guard let self else { return }
            self.current = topic
            self.selector.selectedSegment = self.visibleTopics.firstIndex(of:topic) ?? -1
            self.open()
            self.app.configure()
            self.updateAccess()
        },otherwise:{ [weak self] in
            guard let self else { return }
            self.selector.selectedSegment = self.visibleTopics.firstIndex(of:self.current) ?? -1
        })
    }
    private func open() {
        recorder?.cancel()
        recorder = nil
        shortcutsStatus = nil
        onAccess = nil
        wordEditor = nil
        commit = { true }
        dirty = false
        notice("")
        heading.stringValue = current.item.0
        switch current {
        case .shortcuts: shortcuts()
        case .recording: recording()
        case .modes: dictation(app.prefs.str("modeId"))
        case .vocabulary: vocabulary()
        case .models: models()
        case .performance: performance()
        case .general: general()
        case .privacy: privacy()
        }
    }
    private func install(_ sections:[NSView],keepingPlace:Bool = false) {
        page.show(stack(sections,true,24),keepingPlace:keepingPlace)
    }
    // Serialize writes so that switching pages, pressing Done, and clicking
    // switches in quick succession always see the latest acknowledged values.
    func save(_ values:Fields,_ done:@escaping ()->Void = {}) {
        scheduled.append((values,done))
        if !saving { saveNext() }
    }
    private func saveNext() {
        guard !scheduled.isEmpty else {
            saving = false
            // Text may have changed again while an earlier save was in flight.
            if moving && dirty {
                if !commit() { finish(false) }
                return
            }
            finish(true)
            return
        }
        saving = true
        let (values,done) = scheduled.removeFirst()
        let form = dirty
        if form { dirty = false }
        app.engine.send("save",["patch":values]) { [weak self] result,problem in
            guard let self else { return }
            if let problem {
                self.scheduled.removeAll()
                self.saving = false
                if form { self.dirty = true } else { self.open(); self.app.configure() }
                self.notice(problem,true)
                self.finish(false)
                return
            }
            self.app.apply(object(result))
            if values["retention"] != nil { self.app.libraryPage() }
            self.notice("")
            done()
            self.saveNext()
        }
    }
    private func pick(_ choices:[(String,String)],_ value:String,_ width:CGFloat = 216) -> Choice {
        let control = Choice(choices,value)
        control.choose = { [weak self] _ in self?.touch() }
        return control.wide(width)
    }
    private func flip(_ title:String,_ on:Bool) -> ToggleSwitch {
        let control = ToggleSwitch(title,on)
        control.changed = { [weak self] in self?.touch() }
        return control
    }
    private func type(_ name:String,_ hint:String,_ value:String,_ width:CGFloat = 216) -> InputField {
        let control = field(hint,value)
        control.setAccessibilityLabel(name)
        control.changed = { [weak self] in self?.touch() }
        return control.wide(width)
    }
    private func toggle(_ key:String,_ name:String,_ done:@escaping ()->Void = {}) -> ToggleSwitch {
        let control = ToggleSwitch(name,app.prefs.flag(key))
        control.changed = { [weak self,weak control] in
            guard let self, let control else { return }
            self.save([key:control.on],done)
        }
        return control
    }
    private func choice(_ key:String,_ name:String,_ options:[(String,String)],width:CGFloat = 204) -> Choice {
        let control = Choice(options,app.prefs.str(key)).wide(width)
        control.setAccessibilityLabel(name)
        control.choose = { [weak self] value in self?.save([key:value]) }
        return control
    }
    func updateAccess() { onAccess?() }
    func windowDidBecomeKey(_ notification:Notification) {
        guard recordOnOpen, current == .shortcuts, !app.test else { return }
        recordOnOpen = false
        // Wait until AppKit has finished routing the click that opened the sheet.
        DispatchQueue.main.async { [weak self] in self?.recorder?.begin() }
    }
    func windowDidResignKey(_ notification:Notification) { recorder?.cancel() }
    func testPress() {
        guard current == .shortcuts, recorder?.listening != true else { return }
        shortcutsStatus?(true)
    }
    private func shortcuts() {
        let p = app.prefs
        let box = ShortcutRecorder(value:p.str("shortcut"),names:app.system["shortcutKeyNames"] as? [String:String] ?? [:])
        recorder = box
        let result = paragraph("",12)
        let badge = imageView("checkmark.circle.fill",13,Palette.voice)
        let clear = Push("","xmark.circle",hint:"Disable shortcut").borderless()
        let restore = Push("Use ⌥ Space",hint:"Restore Option + Space").borderless()
        let edit = row(label("Dictate from any app",14,.semibold),spacer(),box.button,clear)
        let monitor = Push("Input Monitoring…",hint:"Open keyboard permissions").borderless()
        monitor.invoke = { [weak self] in self?.app.openInputSettings() }
        let caption = row(badge,result,monitor,restore)
        let feedback:(String,Bool)->Void = { text,error in
            result.stringValue = text
            result.textColor = error ? Palette.pen : .secondaryLabelColor
            badge.image = icon(error ? "exclamationmark.circle" : "keyboard",13)
            badge.contentTintColor = error ? Palette.pen : Palette.voice
        }
        let arm = padded(stack([edit,caption],true,4))
        let trigger = Choice([("hold","Hold to talk"),("toggle","Tap to start and stop"),("auto","Tap or hold")],p.str("trigger")).wide(202)
        trigger.setAccessibilityLabel("How to record")
        let instruction = paragraph("",12)
        let behavior = row(stack([label("How to record",13,.medium),instruction],true,3),trigger)
        let explain:(String)->Void = { style in
            switch style {
            case "auto": instruction.stringValue = "Tap to toggle recording, or hold while speaking."
            case "toggle": instruction.stringValue = "Press once to start and again to finish."
            default: instruction.stringValue = "Keep the keys down while speaking. Release to finish."
            }
        }
        explain(trigger.value)
        trigger.choose = { [weak self] value in
            explain(value)
            self?.save(["trigger":value])
        }
        let access = Push("Enable…","accessibility")
        let permission = paragraph("",12)
        let insert = toggle("autoPaste","Insert at the cursor") { [weak self] in self?.updateAccess() }
        let draw = ToggleSwitch("Draw with Shift",p.flag("draw"))
        draw.changed = { [weak self,weak draw] in
            guard let self, let draw else { return }
            self.save(["draw":draw.on]) { [weak self] in self?.updateAccess() }
        }
        let enabled = label("Allowed",13,.medium,Palette.voice)
        let accessRow = row(stack([label(app.perAppSettings ? "Editor access" : "Accessibility",13,.medium),permission],true,3),enabled,access)
        access.invoke = { [weak self] in
            guard let self, !self.app.test else { return }
            self.app.enableAccess()
            self.updateAccess()
        }
        shortcutsStatus = { [weak self,weak box] detected in
            guard let self, let box, !box.listening, !self.checking else { return }
            let value = self.app.prefs.str("shortcut")
            let key = self.app.system.fields("shortcut")
            let needsTap = key.flag("modifierOnly") || (key.number("modifiers") & 0x800000) != 0
            let ready = self.app.bound || self.app.test
            clear.isEnabled = !value.isEmpty
            restore.isHidden = value == "Alt+Space"
            monitor.isHidden = ready || !self.app.offerModifierAccess
            box.update(value)
            if value.isEmpty { feedback("Click Set shortcut and press the keys you want.",false) }
            else if detected {
                feedback("Shortcut detected. The microphone stayed off.",false)
                badge.image = icon("checkmark.circle.fill",13)
            } else if ready {
                feedback("Press to test here, or click the keys to change them.",false)
            } else if needsTap {
                feedback("Unavailable in other apps.",true)
            } else {
                feedback("Unavailable. Click the keys to choose another shortcut.",true)
            }
        }
        onAccess = { [weak self] in
            guard let self else { return }
            let allowed = !self.app.test && TVAccess(false)
            access.isHidden = allowed && !self.app.perAppSettings
            enabled.isHidden = !allowed || self.app.perAppSettings
            access.title = self.app.perAppSettings ? "Choose apps…" : "Enable…"
            permission.stringValue = allowed && !self.app.perAppSettings ?
                "Tess Voice can verify the original selection." : self.app.accessInstructions
            self.shortcutsStatus?(false)
        }
        box.suspend = { [weak self] in
            self?.app.keys.detach()
            self?.app.bound = false
        }
        box.result = { [weak self] value in self?.acceptShortcut(value,feedback:feedback) }
        box.status = feedback
        clear.invoke = { [weak self] in self?.acceptShortcut("",feedback:feedback) }
        restore.invoke = { [weak self] in self?.acceptShortcut("Alt+Space",feedback:feedback) }
        install([
            section("",[arm,padded(behavior)]),
            section("In other apps",[
                setting("Insert at the cursor","Review here if the selection changes or a mode has insertion off.",insert),
                setting("Draw with Shift","While recording, hold Shift and drag. Release to attach the sketch.",draw),
                padded(accessRow)
            ])
        ])
        updateAccess()
    }
    private func acceptShortcut(_ value:String?,feedback:@escaping (String,Bool)->Void) {
        guard !checking else { return }
        guard let value else { app.configure(); updateAccess(); return }
        guard !value.isEmpty else {
            save(["shortcut":""]) { [weak self] in self?.updateAccess() }
            return
        }
        checking = true
        recorder?.button.isEnabled = false
        app.engine.send("shortcut",["value":value]) { [weak self] parsed,error in
            guard let self else { return }
            let key = object(parsed)
            self.checking = false
            self.recorder?.button.isEnabled = true
            @MainActor func reject(_ reason:String) {
                self.app.configure()
                self.updateAccess()
                feedback(reason,true)
                self.finish(false)
            }
            if let error { reject(error); return }
            let physical = key.flag("modifierOnly") || (key.number("modifiers") & 0x800000) != 0
            if !self.app.test {
                self.app.keys.drawingEnabled = false
                let registered = self.app.keys.configure(Int32(key.number("key")),flags:UInt32(key.number("modifiers")),
                                                         modifierOnly:key.flag("modifierOnly"))
                if !registered && !(physical && !TVAllEditorsAccess()) {
                    reject("That shortcut is unavailable. Try a different combination.")
                    return
                }
            }
            self.save(["shortcut":value]) { [weak self] in self?.updateAccess() }
        }
    }

    private func openPrivacy(_ pane:String) {
        guard !app.test, let url = URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_"+pane) else { return }
        NSWorkspace.shared.open(url)
    }
    private func recording() {
        let selected = app.prefs.str("microphone")
        var devices = [("","System microphone")]
        if !selected.isEmpty { devices.append((selected,"Selected microphone")) }
        let input = choice("microphone","Microphone",devices,width:232)
        let mic = Push("Allow…")
        let micInfo = paragraph("",12)
        mic.invoke = { [weak self] in
            guard let self, !self.app.test else { return }
            if AVCaptureDevice.authorizationStatus(for:.audio) == .notDetermined {
                AVCaptureDevice.requestAccess(for:.audio) { [weak self] _ in
                    DispatchQueue.main.async { self?.updateAccess() }
                }
            } else { self.openPrivacy("Microphone") }
        }
        onAccess = { [weak self] in
            guard let self else { return }
            let granted = !self.app.test && AVCaptureDevice.authorizationStatus(for:.audio) == .authorized
            mic.isHidden = granted
            micInfo.stringValue = granted ? "Microphone access is on." : "Allow the microphone to record your voice."
        }
        updateAccess()
        let overlay = choice("overlay","Floating recorder",[("classic","Full recorder"),("mini","Compact"),("none","Menu bar only")])
        install([
            section("Audio input",[setting("Microphone","",input),padded(row(micInfo,mic))]),
            section("While speaking",[
                setting("Floating recorder","Compact keeps just the timer, meter and recording controls.",overlay),
                setting("Live text","Preview words as you speak in the full recorder.",toggle("realtime","Live text"))
            ])
        ])
        guard !app.test else { return }
        // Hardware discovery can wake an external audio driver. Never wait for
        // it in a click handler or enumerate devices on an unrelated page.
        DispatchQueue.global(qos:.userInitiated).async {
            let found = Microphone.devices().map { ($0.uniqueID,$0.localizedName) }
            DispatchQueue.main.async { [weak input] in
                guard let input, input.superview != nil else { return }
                let current = input.value
                var choices = [("","System microphone")] + found
                if current != "" && current != "default" && !found.contains(where:{ $0.0 == current }) {
                    choices.append((current,"Disconnected microphone"))
                }
                input.replace(choices,current)
            }
        }
    }
    func general() {
        let updates = app.updates
        let track = Choice([("stable","Stable"),("beta","Beta")],updates.channel).wide(110)
        let check = Push("Check now")
        let quick = ToggleSwitch("Quick updates at startup",updates.quick)
        let updateNote = paragraph("",12)
        track.choose = { [weak updates] in updates?.channel = $0 }
        check.invoke = { [weak updates] in updates?.check(manual:true) }
        quick.changed = { [weak quick,weak updates] in updates?.quick = quick?.on == true }
        updates.changed = { [weak updates,weak check,weak updateNote,weak track] in
            guard let updates else { return }
            track?.isEnabled = !updates.busy
            check?.isEnabled = !updates.busy
            updateNote?.stringValue = updates.status.isEmpty ? "Tess Voice "+updates.current : updates.status
        }
        updates.changed?()
        let launch = ToggleSwitch("Open at login",app.prefs.flag("launchAtLogin"))
        launch.changed = { [weak self,weak launch] in
            guard let self, let launch, !self.app.test else { return }
            do {
                if launch.on { try SMAppService.mainApp.register() }
                else { try SMAppService.mainApp.unregister() }
                self.save(["launchAtLogin":launch.on])
            } catch {
                launch.state = self.app.prefs.flag("launchAtLogin") ? .on : .off
                self.notice(error.localizedDescription,true)
            }
        }
        install([
            section("Appearance",[
                setting("Theme","",choice("theme","Theme",[("auto","Match system"),("light","Light"),("dark","Dark")])),
                setting("Show in Dock","Only while the main window is open.",toggle("dock","Show in Dock"))
            ]),
            section("Startup",[setting("Open at login","",launch)]),
            section("Updates",[
                settingRow("Channel",updateNote,[track,check]),
                setting("Quick updates at startup","Larger updates always ask first.",quick)
            ])
        ])
    }
    func dictation(_ selected:String, new:Bool = false) {
        let p = app.prefs
        var entries = p.rows("modes")
        if new {
            entries.append(["id":selected,"name":"Custom","style":"dictation","language":"en","apps":[String](),
                            "modelId":"","languageModel":"","cleanup":true,"translate":false,"autoPaste":true,"prompt":""])
        }
        guard let index = entries.firstIndex(where:{ $0.str("id") == selected }) else { return }
        let m = entries[index]
        let options = entries.map { ($0.str("id"),$0.str("name")) }
        let mode = Choice(options,selected).wide(202)
        mode.setAccessibilityLabel("Mode to edit")
        mode.choose = { [weak self,weak mode] id in
            self?.settle({ [weak self] in self?.dictation(id) },
                         otherwise:{ mode?.replace(options,selected) })
        }
        let add = Push("New","plus",hint:"New mode") { [weak self] in
            self?.settle({ [weak self] in self?.dictation(UUID().uuidString.lowercased(),new:true) })
        }
        let name = type("Mode name","Mode name",m.str("name"))
        let apps = type("Apps","Mail, Slack, Notes",(m["apps"] as? [String] ?? []).joined(separator:", "))
        let style = pick(["dictation","message","email","note","list","verbatim"].map { ($0,$0.capitalized) },m.str("style"))
        style.setAccessibilityLabel("Writing style")
        let translate = flip("Translate to English",m.flag("translate"))
        let inventory = app.system.rows("models")
        let choices = [("","Default speech model")]+inventory.filter { $0.flag("installed") || $0.str("id") == m.str("modelId") }.map { ($0.str("id"),$0.str("name")) }
        let model = pick(choices,m.str("modelId"))
        model.setAccessibilityLabel("Speech model")
        var formatters = [("off","Off"),("","Built-in"),(s1ID,"S1-mini · English")]
        if !["",s1ID].contains(m.str("languageModel")) { formatters.append((m.str("languageModel"),"Local · "+m.str("languageModel"))) }
        let formatter = pick(formatters,m.flag("cleanup") ? m.str("languageModel") : "off")
        formatter.setAccessibilityLabel("Formatting")
        let insert = flip("Insert in other apps",m.flag("autoPaste"))
        let active = flip("Use by default",selected == p.str("modeId"))
        active.isEnabled = !active.on
        let lang = pick([],"")
        lang.setAccessibilityLabel("Spoken language")
        let translateRow = setting("Translate to English","",translate)
        let languages:(String,String)->Void = { id,preferred in
            let chosen = inventory.first { $0.str("id") == (id.isEmpty ? p.str("modelId") : id) } ?? [:]
            let codes = (chosen["languages"] as? [String] ?? [])
            var choices = codes.map { ($0,Locale.current.localizedString(forLanguageCode:$0)?.capitalized ?? $0.uppercased()) }
            choices.sort { $0.1.localizedCaseInsensitiveCompare($1.1) == .orderedAscending }
            lang.replace([("auto","Detect automatically")]+choices,preferred)
            translateRow.isHidden = !chosen.flag("translate")
        }
        languages(model.value,m.str("language"))
        model.choose = { [weak self] id in languages(id,lang.value); self?.touch() }
        let advanced = section("Mode details",[
            setting("Name","",name),
            setting("Default mode","Used when no app matches.",active),
            setting("Use for these apps","Separate app names with commas.",apps),
            setting("Insert at cursor",p.flag("autoPaste") ? "For this mode only." : "Also turn on insertion in Shortcuts.",insert)
        ])
        advanced.isHidden = !new
        let details = Push(new ? "Hide mode details" : "Name, apps and insertion",new ? "chevron.up" : "chevron.down").borderless()
        details.invoke = { [weak details,weak self] in
            advanced.isHidden.toggle()
            details?.title = advanced.isHidden ? "Name, apps and insertion" : "Hide mode details"
            details?.image = icon(advanced.isHidden ? "chevron.down" : "chevron.up")
            if !advanced.isHidden { self?.page.layoutSubtreeIfNeeded(); advanced.scrollToVisible(advanced.bounds) }
        }
        let modeLine = row(label("Edit mode",13,.medium),spacer(),mode,add)
        let speech = section("Speech and text",[
            setting("Speech model","",model),
            setting("Spoken language","",lang),
            translateRow,
            setting("Formatting","",formatter),
            setting("Writing style","",style)
        ])
        let more = row(details,spacer())
        install(new ? [modeLine,advanced,speech] : [modeLine,speech,more,advanced])
        if new { touch(); name.selectText(nil) }
        commit = { [weak self,weak mode] in
            guard let self else { return false }
            let title = name.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
            guard (1...120).contains(title.utf16.count) else { self.notice("Give the mode a name of up to 120 characters.",true); return false }
            if formatter.value == s1ID && !self.app.system.flag("s1Installed") { self.notice("Download S1-mini in Models first.",true); return false }
            var updated = m
            updated["name"] = title
            updated["language"] = lang.value
            updated["apps"] = apps.stringValue.components(separatedBy:",").map { $0.trimmingCharacters(in:.whitespaces) }.filter { !$0.isEmpty }
            updated["style"] = style.value
            updated["modelId"] = model.value
            updated["translate"] = !translateRow.isHidden && translate.on
            updated["cleanup"] = formatter.value != "off"
            updated["languageModel"] = formatter.value == "off" ? "" : formatter.value
            updated["autoPaste"] = insert.on
            entries[index] = updated
            self.save(["modes":entries,"modeId":active.on ? selected : self.app.prefs.str("modeId")]) {
                active.isEnabled = !active.on
                mode?.replace(entries.map { ($0.str("id"),$0.str("name")) },selected)
            }
            return true
        }
    }

    private func performance(keepingPlace:Bool = false) {
        let info = app.system
        let release = Push("Release now") { [weak self] in
            self?.app.releaseIdleModels()
            self?.notice("Released idle models.")
        }
        let rapid = toggle("keepReady","Faster repeat dictation")
        let limit = toggle("lowCPU","Limit CPU threads")
        let memory = section("Speed and memory",[
            setting("Faster repeat dictation","Keep models ready for six seconds after use.",rapid),
            setting("Limit CPU threads","Use one CPU thread for speech recognition.",limit),
            setting("Idle models","Free memory between recordings.",release)
        ])
        let accelerator = Choice([("auto","Automatic"),("metal","Metal"),("neural","Neural Engine + CPU")],app.prefs.str("accelerator","auto")).wide(216)
        accelerator.isEnabled = downloading.isEmpty
        accelerator.choose = { [weak self] choice in
            guard let self else { return }
            if choice == "neural" && !self.app.system.flag("neuralInstalled") {
                self.performance(keepingPlace:true)
                self.notice("Install the Core ML version first.",true)
                return
            }
            self.save(["accelerator":choice]) { [weak self] in self?.performance(keepingPlace:true) }
        }
        let fetching = downloading == "cohere-ane-q8", present = info.flag("neuralInstalled")
        let ane = Push(fetching ? "Cancel download" : present ? "Remove…" : "Download…") { [weak self] in
            guard let self else { return }
            if fetching { self.stopTransfer() }
            else if present {
                guard self.app.confirm("Remove Core ML?", "Cohere will use its standard Metal version. The model can be downloaded again.", "Remove") else { return }
                self.changeModel("removeNeural",[:])
            } else if self.app.confirm("Download Cohere for the Neural Engine?", "This downloads 585 MB of verified model files from Hugging Face. Audio stays on this Mac.", "Download") {
                self.transfer("cohere-ane-q8")
            }
        }
        ane.isEnabled = info.flag("neuralSupported") && (fetching || downloading.isEmpty)
        let status = info.flag("accelerated") ? "Core ML is selected. macOS schedules Neural Engine and CPU work." :
            "Cohere uses Metal. Core ML uses the Neural Engine when available."
        var core:[NSView] = [setting("Run Cohere on",status,accelerator),
                             setting("Core ML version",present ? "Installed" : "Optional  ·  585 MB",ane)]
        if fetching { core.append(padded(progressBar)) }
        install([memory,section("Cohere acceleration",core)],keepingPlace:keepingPlace)
    }
    private func modelRow(_ m:Fields) -> NSView {
        let id = m.str("id"), name = m.str("name")
        let installed = m.flag("installed"), chosen = id == app.prefs.str("modelId")
        let title = label(name,13,.semibold)
        let size = label((installed ? "Installed  ·  " : "")+String(format:"%.1f MB",m.decimal("size")/1e6),11,.medium,.secondaryLabelColor)
        let about = paragraph(m.str("description"),12)
        var buttons = [NSView]()
        let idle = downloading.isEmpty && !checking
        if downloading == id {
            buttons.append(Push("Cancel download") { [weak self] in self?.stopTransfer() })
        } else if installed {
            if chosen {
                let mark = imageView("checkmark.circle.fill",13,Palette.voice)
                let tag = label("Default",12,.semibold,Palette.voice)
                tag.setContentCompressionResistancePriority(.required,for:.horizontal)
                let badge = stack([mark,tag],false,5)
                badge.setHuggingPriority(.required,for:.horizontal)
                buttons.append(badge)
            } else {
                if id != s1ID {
                    let use = Push("Make default") { [weak self] in
                        guard let self else { return }
                        self.save(["modelId":id]) { [weak self] in self?.models(keepingPlace:true) }
                    }
                    use.isEnabled = idle
                    buttons.append(use)
                }
                let remove = Push("","trash",hint:"Remove \(name)") { [weak self] in
                    guard let self, self.app.confirm("Remove \(name)?", "You can download the model again. Recordings and preferences are unaffected.","Remove") else { return }
                    self.changeModel("removeModel",["id":id])
                }.borderless()
                remove.isEnabled = idle
                buttons.append(remove)
            }
        } else {
            let download = Push("Download","arrow.down.circle") { [weak self] in self?.transfer(id) }
            let file = Push("","folder",hint:"Import a GGUF file for \(name)") { [weak self] in
                let dialog = NSOpenPanel()
                dialog.message = "Choose the GGUF file for \(name)."
                if dialog.runModal() == .OK, let url = dialog.url { self?.transfer(id,path:url.path) }
            }.borderless()
            download.isEnabled = idle
            file.isEnabled = idle
            buttons += [file,download]
        }
        let words = stack([title,about,size],true,3)
        words.setHuggingPriority(.init(1),for:.horizontal)
        let line = stack([words]+buttons,false,6)
        line.setCustomSpacing(16,after:words)
        return padded(downloading == id ? stack([line,progressBar],true,8) : line)
    }
    func models(keepingPlace:Bool = false) {
        let info = app.system
        // One clear order. What you have comes first, then what you can get.
        let speech = info.rows("models")
        let ready = speech.filter { $0.flag("installed") }, others = speech.filter { !$0.flag("installed") }
        let cleanup:Fields = ["id":s1ID,"name":"S1-mini by Superwhisper","size":484219808,"installed":info.flag("s1Installed"),
                              "description":"Cleans up English transcripts. Choose it in Dictation modes."]
        var sections = [NSView]()
        if !ready.isEmpty { sections.append(section("Speech recognition",ready.map(modelRow))) }
        sections.append(section("Text formatting",[modelRow(cleanup)]))
        if !others.isEmpty {
            let opened = browse || ready.isEmpty
            if !ready.isEmpty {
                let more = Push(opened ? "Hide other models" : "Browse speech models",opened ? "chevron.up" : "arrow.down.circle") { [weak self] in
                    self?.browse.toggle()
                    self?.models(keepingPlace:true)
                }
                more.isEnabled = downloading.isEmpty
                sections.append(row(more,spacer()))
            }
            if opened {
                sections.append(paragraph("Downloads come from Hugging Face. Speech stays on your Mac.",12))
                sections.append(section("",others.map(modelRow)))
            }
        }
        install(sections,keepingPlace:keepingPlace)
    }
    private func reloadModels() {
        if current == .performance { performance(keepingPlace:true) }
        else { models(keepingPlace:true) }
    }
    private func stopTransfer() {
        guard !downloading.isEmpty else { return }
        notice("Cancelling…")
        app.engine.send("stopDownload",["id":downloading])
    }
    private func changeModel(_ op:String,_ body:Fields) {
        app.engine.send(op,body) { [weak self] result,problem in
            guard let self else { return }
            self.downloading = ""
            self.selector.isEnabled = true
            self.filter.isEnabled = true
            self.close.isEnabled = true
            if let problem { self.reloadModels(); self.notice(problem,true); return }
            self.app.apply(object(result))
            self.reloadModels()
            self.notice("Model settings updated.")
        }
    }
    func transfer(_ id:String,path:String? = nil) {
        guard downloading.isEmpty else { return }
        downloading = id
        progressBar.doubleValue = 0
        reloadModels()
        selector.isEnabled = false
        filter.isEnabled = false
        close.isEnabled = false
        notice("Verifying model files…")
        var body:Fields = ["id":id]
        if let path { body["file"] = path }
        changeModel("download",body)
    }
    func progress(_ event:Fields) {
        guard event.str("id") == downloading else { return }
        let ratio = event.decimal("received")/max(1,event.decimal("total"))
        progressBar.doubleValue = ratio
        let text = "Installing model… \(Int(ratio*100))%"
        if message.stringValue != text { notice(text) }
    }
    override func dismiss() { finishSettings {} }
    func finishSettings(quitting:Bool = false,_ action:@escaping ()->Void) {
        guard !moving, afterDismiss == nil else { return }
        if !downloading.isEmpty {
            guard quitting else { notice("Finish the model download first."); return }
            guard app.confirm("Quit during download?","The model download will stop.","Quit") else { return }
        }
        settle({ [weak self] in
            self?.afterDismiss = action
            self?.leave()
        })
    }
    private func leave() { super.dismiss() }
    func vocabulary() {
        let editor = WordEditor(words:app.prefs.rows("vocabulary"))
        wordEditor = editor
        editor.changed = { [weak self] dirty in self?.dirty = dirty }
        editor.problem = { [weak self] message in self?.notice(message,!message.isEmpty) }
        editor.write = { [weak self,weak editor] in
            guard let self, let editor, !self.saving, let words = editor.validated() else { return false }
            let revision = editor.revision
            self.save(["vocabulary":words]) { [weak editor] in editor?.stored(words,revision:revision) }
            return true
        }
        commit = { [weak editor] in editor?.write() == true }
        install([editor.view])
    }
    func privacy() {
        let p = app.prefs
        let choices = [("session","Until quit"),("1","One day"),("7","Seven days"),("30","30 days"),("forever","Forever")]
        let keep = Choice(choices,p.str("retention")).wide(184)
        keep.setAccessibilityLabel("Keep history")
        let recordings = toggle("keepAudio","Save audio for playback")
        recordings.isEnabled = p.str("retention") != "session"
        let drawings = toggle("keepDrawings","Save drawings")
        drawings.isEnabled = recordings.isEnabled
        keep.choose = { [weak self,weak keep] value in
            guard let self, value != p.str("retention") else { return }
            if value != "forever" && !self.app.confirm("Change how long to keep history?",
                    value == "session" ? "All saved history will be deleted now. New transcripts will disappear when you quit." :
                    "Saved entries older than the new limit will be permanently deleted.", "Change") {
                keep?.replace(choices,p.str("retention"))
                return
            }
            self.save(["retention":value]) { [weak self] in
                self?.app.fresh()
                self?.app.transient.removeAll()
                self?.privacy()
            }
        }
        let clear = Push("Delete…","trash") { [weak self] in
            guard let self, self.app.confirm("Delete all saved audio?", "Transcripts and private notes will remain.", "Delete audio") else { return }
            self.app.engine.send("deleteAudio") { _,problem in
                self.notice(problem ?? "Deleted saved audio.",problem != nil)
                guard problem == nil else { return }
                self.app.entry["audio"] = false
                self.app.audioPlayer?.stop()
                self.app.audioPlayer = nil
            }
        }
        let folder = Push("Show in Finder","folder") { NSWorkspace.shared.open(Engine.profile) }
        install([
            section("On this Mac",[
                setting("Keep history","Choose how long to keep text and notes.",keep),
                setting("Save audio for playback","Applies to new recordings.",recordings),
                setting("Save drawings","Keep cropped images with transcripts.",drawings)
            ]),
            section("Manage storage",[
                setting("Saved audio","Keep transcripts and delete audio.",clear),
                setting("Library and models","",folder)
            ]),
            paragraph("Manage saved voice data in Speech → Voice practice.",12)
        ])
    }
}

extension PreferencesPanel {
    func testPages(_ views:TestViews) throws {
        guard app.test else { return }
        filter.stringValue = "vocabulary"
        buildLinks()
        guard visibleTopics == [.vocabulary], filter.focusRingType == .none,
              panel.initialFirstResponder !== filter else { throw messageError("Settings search or initial focus failed.") }
        escapeSettings()
        guard filter.stringValue.isEmpty, visibleTopics == Topic.allCases else {
            throw messageError("Escape did not clear the settings search.")
        }
        for topic in Topic.allCases {
            change(topic)
            panel.contentView?.layoutSubtreeIfNeeded()
            page.layoutSubtreeIfNeeded()
            guard page.bounds.width > 480, page.bounds.height > 360, selector.bounds.width >= 150,
                  let document = page.documentView, document.bounds.height > 90,
                  abs(document.bounds.width - page.contentView.bounds.width) < 2 else {
                throw messageError("Settings layout failed in \(topic.item.0). Page \(page.bounds), navigation \(selector.bounds), content \(page.documentView?.bounds ?? .zero).")
            }
            if topic == .shortcuts {
                guard let box = recorder, box.button.bounds.width > 50,
                      box.button.bounds.height > 24 else { throw messageError("Shortcut recorder is clipped.") }
            }
            try views.save("settings-\(topic)",panel)
            if topic == .shortcuts && views.directory != nil {
                let appearance = panel.appearance
                panel.appearance = NSAppearance(named:.darkAqua)
                testPress()
                try views.save("shortcut-detected",panel)
                panel.appearance = appearance
            }
        }
    }
}
