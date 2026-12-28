import AppKit

// The recorder that floats over other apps. It never takes focus, so the
// editor underneath keeps its caret while you speak.
@MainActor final class RecorderHUD: NSObject, NSMenuDelegate {
    enum Mood { case live, paused, working }
    let window: NSPanel
    let name = label("Listening",11,.semibold)
    let clock = label("0:00",13,.medium)
    let progress = VoiceMeter()
    let stop = Push("","stop.fill",hint:"Stop recording").disc(30)
    let close = Push("","chevron.down",hint:"Hide recorder and keep recording").borderless().sized(28)
    let abort = Push("","xmark",hint:"Cancel recording (Esc)").borderless().sized(24)
    let draw = Push("","camera.viewfinder",hint:"Annotate a screen crop. Hold Shift and drag for a sketch.").borderless().sized(28)
    let pause = Push("","pause.fill",hint:"Pause recording").borderless().sized(28)
    let detail = label("",11,.regular,.secondaryLabelColor)
    // With live preview off there are no words to show, so the line goes away.
    var previews = true { didSet { preview.isHidden = !previews } }
    private let light = imageView("circle.fill",8,Palette.live)
    private let preview = label("",15,.medium)
    private let caption: NSStackView
    private let extra: NSStackView
    private let recorder = Surface(20,behindWindow:true)
    private var noticeID:UUID?
    var showingNotice:Bool { noticeID != nil }
    private var attached = 0
    private var mood = Mood.live

    override init() {
        caption = stack([stack([name,detail],false,8),preview.tall(20)],true,3)
        extra = stack([draw,pause,close],false,0)
        window = NSPanel(contentRect:.init(x:0,y:0,width:324,height:92),styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        super.init()
        window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary]
        window.isOpaque = false
        window.isReleasedWhenClosed = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.hidesOnDeactivate = false
        window.isMovableByWindowBackground = true
        window.title = "Tess Voice recorder"
        window.contentView = recorder
        stop.tone = .live
        clock.font = .monospacedDigitSystemFont(ofSize:12,weight:.medium)
        clock.setContentCompressionResistancePriority(.required,for:.horizontal)
        clock.setContentHuggingPriority(.required,for:.horizontal)
        name.setContentHuggingPriority(.required,for:.horizontal)
        name.setContentCompressionResistancePriority(.init(700),for:.horizontal)
        name.widthAnchor.constraint(lessThanOrEqualToConstant:140).isActive = true
        preview.lineBreakMode = .byTruncatingHead
        preview.setAccessibilityLabel("Live preview")
        let row = stack([abort,light,clock,progress,extra,stop],false,5)
        let glass = recorder.content
        for view in [caption,row] {
            view.translatesAutoresizingMaskIntoConstraints = false
            glass.addSubview(view)
        }
        NSLayoutConstraint.activate([
            caption.leftAnchor.constraint(equalTo:glass.leftAnchor,constant:16),
            caption.rightAnchor.constraint(equalTo:glass.rightAnchor,constant:-16),
            caption.topAnchor.constraint(equalTo:glass.topAnchor,constant:10),
            row.leftAnchor.constraint(equalTo:glass.leftAnchor,constant:6),
            row.rightAnchor.constraint(equalTo:glass.rightAnchor,constant:-5),
            row.bottomAnchor.constraint(equalTo:glass.bottomAnchor,constant:-5),
            row.heightAnchor.constraint(equalToConstant:30),
            progress.heightAnchor.constraint(equalToConstant:28)
        ])
        let menu = NSMenu()
        menu.delegate = self
        glass.menu = menu
        glass.toolTip = "Hold Shift and drag to sketch. Right-click for recording controls."
        progress.woke = { [weak self] in self?.signal() }
        updatePreview("")
        signal()
    }
    func menuNeedsUpdate(_ menu:NSMenu) {
        menu.removeAllItems()
        if !pause.isHidden { menu.addItem(withTitle:mood == .paused ? "Resume" : "Pause",action:#selector(togglePause),keyEquivalent:"").target = self }
        if !draw.isHidden && draw.isEnabled {
            menu.addItem(withTitle:"Annotate screen…",action:#selector(annotate),keyEquivalent:"").target = self
        }
        menu.addItem(withTitle:"Hide recorder",action:#selector(collapse),keyEquivalent:"").target = self
    }
    @objc private func togglePause() { pause.invoke() }
    @objc private func annotate() { draw.invoke() }
    @objc private func collapse() { close.invoke() }
    // The compact pill has no hidden full-size layout underneath. Changing
    // stages, longer transcripts and a long clock never widen the window.
    func size(for style:String) -> NSSize {
        let compact = style == "mini"
        caption.isHidden = compact
        extra.isHidden = compact
        return compact ? NSSize(width:164,height:40) : NSSize(width:324,height:previews ? 92 : 69)
    }
    func show(_ style:String) {
        guard style != "none" else { hide(); return }
        if showingNotice { hide() }
        present(size(for:style))
    }
    func notice(_ message:String, transcript:String = "", onscreen:Bool = true, copied:Bool = false,
                update:(()->Void)? = nil) {
        let id = UUID()
        noticeID = id
        let card = Surface(18,behindWindow:true)
        let text = paragraph(message,12)
        text.textColor = .labelColor
        text.maximumNumberOfLines = 3
        text.lineBreakMode = .byTruncatingTail
        text.toolTip = message
        let dismiss = Push("","xmark",hint:"Dismiss message").borderless().sized(24)
        dismiss.invoke = { [weak self] in
            if self?.noticeID == id { self?.hide() }
        }
        let copy = Push("Copy",hint:"Copy transcript") { [weak self] in
            guard let self, self.noticeID == id else { return }
            NSPasteboard.general.clearContents()
            if NSPasteboard.general.setString(transcript,forType:.string) {
                self.notice("Copied",copied:true)
            } else {
                self.notice("Couldn’t copy. Review in Tess Voice.")
            }
        }
        copy.isHidden = transcript.isEmpty
        let action = Push("Update") { [weak self] in
            guard let self, self.noticeID == id else { return }
            self.hide()
            update?()
        }
        action.isHidden = update == nil
        let row = stack([text,copy,action,dismiss],false,8)
        row.translatesAutoresizingMaskIntoConstraints = false
        card.content.addSubview(row)
        text.preferredMaxLayoutWidth = transcript.isEmpty && update == nil ? 280 : 210
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo:card.content.leadingAnchor,constant:16),
            row.trailingAnchor.constraint(equalTo:card.content.trailingAnchor,constant:-8),
            row.centerYAnchor.constraint(equalTo:card.content.centerYAnchor)
        ])
        window.contentView = card
        let size = copied ? NSSize(width:min(348,max(128,text.intrinsicContentSize.width+60)),height:38) : NSSize(width:348,height:62)
        if onscreen { present(size) } else { window.setContentSize(size) }
        DispatchQueue.main.asyncAfter(deadline:.now() + (copied ? 1.25 : 6.0)) { [weak self] in
            if self?.noticeID == id { self?.hide() }
        }
    }
    private func present(_ size:NSSize) {
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main
        guard let frame = screen?.visibleFrame else { return }
        // A held shortcut must show the live state on the first frame.
        window.animationBehavior = .none
        window.setFrame(NSRect(x:frame.midX-size.width/2,y:frame.minY+14,width:size.width,height:size.height),display:true)
        window.orderFrontRegardless()
        window.invalidateShadow()
    }
    func confirmDrawing() {
        guard window.isVisible && mood == .live else { return }
        attached += 1
        let tick = attached
        light.image = icon("checkmark",10)
        light.contentTintColor = Palette.voice
        DispatchQueue.main.asyncAfter(deadline:.now()+0.85) { [weak self] in
            if self?.attached == tick { self?.signal() }
        }
    }
    func hide() {
        attached += 1
        window.orderOut(nil)
        if showingNotice {
            noticeID = nil
            window.contentView = recorder
        }
        progress.clear()
        signal()
        updatePreview("")
    }
    // Only the newest words fit on this line. Hand AppKit a short tail rather
    // than an hour of meeting to measure on every update.
    func updatePreview(_ text:String) {
        guard text.isEmpty || (previews && !caption.isHidden) else { return }
        let tail = String(text.suffix(200)).replacingOccurrences(of:"\n",with:" ")
        let line = tail.isEmpty ? "Your words appear here as you speak" : tail
        guard line != preview.stringValue else { return }
        preview.stringValue = line
        preview.textColor = tail.isEmpty ? .tertiaryLabelColor : .labelColor
    }
    func show(_ next:Mood) {
        guard next != mood else { return }
        mood = next
        if mood != .live { progress.clear() }
        signal()
    }
    // Red means sound is arriving. The light stays grey until the microphone
    // delivers its first packet, both at the start and after a pause.
    private func signal() {
        switch mood {
        case .live:
            light.image = icon("circle.fill",8)
            light.contentTintColor = progress.silent ? .tertiaryLabelColor : Palette.live
        case .paused:
            light.image = icon("pause.fill",10)
            light.contentTintColor = Palette.pen
        case .working:
            light.image = icon("ellipsis",10)
            light.contentTintColor = Palette.voice
        }
    }
}
