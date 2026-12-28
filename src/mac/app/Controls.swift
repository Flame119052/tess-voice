import AppKit

let accent = Palette.voice
let brandName = "Tess Voice"
let s1ID = "local/superwhisper/s1-mini"
let nanoID = "cohere-transcribe-2.0-nano"

@MainActor func icon(_ name:String,_ size:CGFloat = 13) -> NSImage? {
    NSImage(systemSymbolName:name,accessibilityDescription:nil)?.withSymbolConfiguration(.init(pointSize:size,weight:.medium))
}
@MainActor func label(_ text:String = "",_ size:CGFloat = 13,_ weight:NSFont.Weight = .regular,
                      _ color:NSColor = .labelColor) -> NSTextField {
    let v = NSTextField(labelWithString:text)
    v.font = .systemFont(ofSize:size,weight:weight)
    v.textColor = color
    v.lineBreakMode = .byTruncatingTail
    v.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
    return v
}
@MainActor func paragraph(_ text:String,_ size:CGFloat = 13) -> NSTextField {
    let v = NSTextField(wrappingLabelWithString:text)
    v.font = .systemFont(ofSize:size)
    v.textColor = .secondaryLabelColor
    v.maximumNumberOfLines = 0
    v.isSelectable = false
    v.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
    return v
}
// The borderless search cell's native ring gets clipped by the rounded
// container. Draw focus on the whole pill instead of on the inset cell.
final class SidebarSearch: NSSearchField {
    override func textDidBeginEditing(_ notification:Notification) {
        super.textDidBeginEditing(notification)
        (superview as? Paper)?.outlined = true
    }
    override func textDidEndEditing(_ notification:Notification) {
        super.textDidEndEditing(notification)
        (superview as? Paper)?.outlined = false
    }
}
@MainActor func searchWell(_ field:SidebarSearch) -> NSView {
    let well = Paper(Palette.shade,15)
    well.outlined = false
    field.controlSize = .regular
    field.focusRingType = .none
    field.isBezeled = false
    field.isBordered = false
    field.drawsBackground = false
    field.textColor = .labelColor
    field.font = .systemFont(ofSize:13)
    field.translatesAutoresizingMaskIntoConstraints = false
    well.addSubview(field)
    NSLayoutConstraint.activate([
        well.heightAnchor.constraint(equalToConstant:30),
        field.leftAnchor.constraint(equalTo:well.leftAnchor,constant:6),
        field.rightAnchor.constraint(equalTo:well.rightAnchor,constant:-6),
        field.centerYAnchor.constraint(equalTo:well.centerYAnchor)
    ])
    return well
}
final class InputField: NSTextField {
    var changed:()->Void = {}
    override func textDidChange(_ notification:Notification) {
        super.textDidChange(notification)
        changed()
    }
}
@MainActor func field(_ placeholder:String,_ content:String = "") -> InputField {
    let v = InputField(string:content)
    v.placeholderString = placeholder
    v.setAccessibilityLabel(placeholder)
    v.controlSize = .large
    v.font = .systemFont(ofSize:13)
    v.lineBreakMode = .byTruncatingTail
    v.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
    return v
}

extension NSView {
    @discardableResult func wide(_ size:CGFloat) -> Self {
        widthAnchor.constraint(equalToConstant:size).isActive = true
        return self
    }
    @discardableResult func tall(_ size:CGFloat) -> Self {
        heightAnchor.constraint(equalToConstant:size).isActive = true
        return self
    }
    func fill(_ parent:NSView,_ inset:CGFloat = 0) { fill(parent,inset,inset) }
    func fill(_ parent:NSView,_ x:CGFloat,_ y:CGFloat) {
        translatesAutoresizingMaskIntoConstraints = false
        parent.addSubview(self)
        NSLayoutConstraint.activate([
            leftAnchor.constraint(equalTo:parent.leftAnchor,constant:x),
            rightAnchor.constraint(equalTo:parent.rightAnchor,constant:-x),
            topAnchor.constraint(equalTo:parent.topAnchor,constant:y),
            bottomAnchor.constraint(equalTo:parent.bottomAnchor,constant:-y)
        ])
    }
}
@MainActor func spacer() -> NSView {
    let v = NSView()
    v.setContentHuggingPriority(.init(1),for:.horizontal)
    v.setContentCompressionResistancePriority(.init(1),for:.horizontal)
    return v
}
@MainActor func stack(_ views:[NSView], _ vertical:Bool = false,_ gap:CGFloat = 10) -> NSStackView {
    let v = NSStackView(views:views)
    v.orientation = vertical ? .vertical : .horizontal
    v.alignment = vertical ? .leading : .centerY
    v.spacing = gap
    v.distribution = .fill
    v.detachesHiddenViews = true
    v.setHuggingPriority(.init(1), for:vertical ? .vertical : .horizontal)
    if vertical {
        for child in views {
            let w = child.widthAnchor.constraint(equalTo:v.widthAnchor)
            w.priority = .init(998)
            w.isActive = true
        }
    }
    return v
}
// Keeps a view at its natural width in the middle of whatever room it gets.
@MainActor func centered(_ view:NSView) -> NSView {
    let room = NSView()
    view.translatesAutoresizingMaskIntoConstraints = false
    room.addSubview(view)
    NSLayoutConstraint.activate([
        view.centerXAnchor.constraint(equalTo:room.centerXAnchor),
        view.leftAnchor.constraint(greaterThanOrEqualTo:room.leftAnchor),
        view.topAnchor.constraint(equalTo:room.topAnchor),
        view.bottomAnchor.constraint(equalTo:room.bottomAnchor)
    ])
    return room
}
@MainActor func row(_ views:NSView...) -> NSStackView { stack(views,false,8) }
@MainActor func column(_ views:NSView...) -> NSStackView { stack(views,true) }
@MainActor func divider() -> NSBox { let line = NSBox(); line.boxType = .separator; return line }
@MainActor func imageView(_ name:String,_ size:CGFloat,_ color:NSColor = accent) -> NSImageView {
    let v = NSImageView()
    v.image = icon(name,size)
    v.contentTintColor = color
    v.imageScaling = .scaleProportionallyDown
    v.setContentHuggingPriority(.required,for:.horizontal)
    v.setAccessibilityElement(false)
    return v
}

// Both button families share hover tracking. It works in the floating recorder
// too, whose window never becomes key.
class HoverButton: NSButton {
    private(set) var hovering = false
    private var area:NSTrackingArea?
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area { removeTrackingArea(area) }
        let next = NSTrackingArea(rect:.zero,options:[.mouseEnteredAndExited,.activeAlways,.inVisibleRect],owner:self)
        addTrackingArea(next)
        area = next
    }
    override func mouseEntered(with event:NSEvent) { hovering = true; needsDisplay = true }
    override func mouseExited(with event:NSEvent) { hovering = false; needsDisplay = true }
    override func viewDidHide() { super.viewDidHide(); hovering = false }
    override func acceptsFirstMouse(for event:NSEvent?) -> Bool {
        window?.styleMask.contains(.nonactivatingPanel) == true
    }
    // These buttons draw themselves, so AppKit must never take a layer shortcut.
    override var wantsUpdateLayer:Bool { false }
    override func highlight(_ flag:Bool) { super.highlight(flag); needsDisplay = true }
    override var alignmentRectInsets:NSEdgeInsets { NSEdgeInsets(top:0,left:0,bottom:0,right:0) }
    var cornerRadius:CGFloat { bounds.height/2 }
    override var focusRingMaskBounds:NSRect { bounds }
    override func drawFocusRingMask() {
        NSBezierPath(roundedRect:bounds,xRadius:cornerRadius,yRadius:cornerRadius).fill()
    }
    func symbol(_ picture:NSImage,_ color:NSColor,centeredAt point:NSPoint) {
        let size = picture.size
        let tinted = NSImage(size:size,flipped:false) { rect in
            picture.draw(in:rect)
            color.set()
            rect.fill(using:.sourceAtop)
            return true
        }
        let frame = NSRect(x:(point.x-size.width/2).rounded(),y:(point.y-size.height/2).rounded(),width:size.width,height:size.height)
        tinted.draw(in:frame,from:.zero,operation:.sourceOver,fraction:1,respectFlipped:true,hints:nil)
    }
}

final class Push: HoverButton {
    enum Tone { case quiet, primary, live, ghost }
    var invoke: () -> Void = {}
    var tone:Tone { didSet { if tone != oldValue { needsDisplay = true } } }
    var side:CGFloat = 30 { didSet { invalidateIntrinsicContentSize() } }
    private var toggles = false, rounded = false
    private var restore:DispatchWorkItem?
    private var usual:NSImage?
    init(_ title:String, _ symbol:String = "", primary:Bool = false, hint:String = "", _ run:@escaping ()->Void = {}) {
        tone = primary ? .primary : .quiet
        super.init(frame:.zero)
        self.title = title
        isBordered = false
        font = .systemFont(ofSize:13,weight:primary ? .semibold : .medium)
        if !symbol.isEmpty {
            image = icon(symbol)
            imagePosition = title.isEmpty ? .imageOnly : .imageLeading
        }
        if !hint.isEmpty { describe(hint) }
        invoke = run
        target = self
        action = #selector(tapped)
        setContentCompressionResistancePriority(.required,for:.horizontal)
        setContentHuggingPriority(.defaultHigh,for:.horizontal)
        setContentHuggingPriority(.defaultHigh,for:.vertical)
    }
    required init?(coder:NSCoder) { fatalError() }
    @objc private func tapped() { invoke() }
    override var title:String { didSet {
        if title != oldValue { invalidateIntrinsicContentSize(); needsDisplay = true }
    } }
    override var image:NSImage? { didSet {
        if image !== oldValue {
            if image?.size != oldValue?.size { invalidateIntrinsicContentSize() }
            needsDisplay = true
        }
    } }
    func borderless() -> Self { tone = .ghost; return self }
    func sized(_ value:CGFloat) -> Self { side = value; return self }
    // The one round control that starts and stops the microphone.
    func disc(_ value:CGFloat) -> Self {
        side = value
        rounded = true
        let cast = NSShadow()
        cast.shadowColor = NSColor.black.withAlphaComponent(0.22)
        cast.shadowBlurRadius = 10
        cast.shadowOffset = NSSize(width:0,height:-4)
        shadow = cast
        return self
    }
    override func layout() {
        super.layout()
        if rounded { layer?.shadowPath = CGPath(ellipseIn:bounds,transform:nil) }
    }
    // A pill that stays lit. AppKit still reports it as a check box.
    func toggle() -> Self {
        setButtonType(.pushOnPushOff)
        toggles = true
        return self
    }
    func describe(_ text:String) {
        toolTip = text
        setAccessibilityLabel(text)
    }
    // Acknowledge a finished action in place, then put the usual symbol back.
    func acknowledge() {
        restore?.cancel()
        if restore == nil { usual = image }
        image = icon("checkmark")
        let work = DispatchWorkItem { [weak self] in self?.image = self?.usual; self?.restore = nil }
        restore = work
        DispatchQueue.main.asyncAfter(deadline:.now()+1.3,execute:work)
    }
    private var words:NSAttributedString {
        NSAttributedString(string:title,attributes:[.font:font ?? .systemFont(ofSize:13),.foregroundColor:foreground])
    }
    private var lit:Bool { toggles && state == .on }
    private var foreground:NSColor {
        guard isEnabled else { return .tertiaryLabelColor }
        if lit { return Palette.voice }
        switch tone {
        case .primary: return Palette.onVoice
        case .live: return .white
        case .quiet: return contentTintColor ?? .labelColor
        case .ghost: return contentTintColor ?? (hovering ? .labelColor : .secondaryLabelColor)
        }
    }
    override var intrinsicContentSize:NSSize {
        guard !title.isEmpty else { return NSSize(width:side,height:side) }
        let art = image.map { $0.size.width+6 } ?? 0
        return NSSize(width:ceil(words.size().width+art)+side*0.86,height:side)
    }
    override func draw(_ dirtyRect:NSRect) {
        let down = isHighlighted && isEnabled
        let shape = NSBezierPath(roundedRect:bounds,xRadius:cornerRadius,yRadius:cornerRadius)
        if isEnabled && !lit && (tone == .primary || tone == .live) {
            let base = tone == .primary ? Palette.voiceFill : Palette.liveFill
            let amount:CGFloat = down ? 0.22 : hovering ? 0.12 : 0
            (base.blended(withFraction:amount,of:.gray) ?? base).setFill()
            shape.fill()
        } else if lit {
            Palette.chosen.setFill()
            shape.fill()
        } else if tone != .ghost || down || (hovering && isEnabled) {
            let shade = down ? Palette.shadeDown : hovering && isEnabled ? Palette.shadeOver : Palette.shade
            shade.setFill()
            shape.fill()
        }
        if NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast {
            Palette.line.setStroke()
            NSBezierPath(roundedRect:bounds.insetBy(dx:0.5,dy:0.5),xRadius:cornerRadius,yRadius:cornerRadius).stroke()
        }
        let text = title.isEmpty ? nil : words
        let textSize = text?.size() ?? .zero
        let artWidth = image?.size.width ?? 0
        let gap:CGFloat = text != nil && image != nil ? 6 : 0
        var x = max(4,(bounds.width-textSize.width-artWidth-gap)/2)
        if let picture = lit ? icon("checkmark") : image {
            symbol(picture,foreground,centeredAt:NSPoint(x:x+artWidth/2,y:bounds.midY))
            x += artWidth+gap
        }
        text?.draw(at:NSPoint(x:x,y:bounds.midY-textSize.height/2))
    }
}

// One row of navigation. A group of these behaves as a radio group.
final class NavButton: HoverButton {
    var chosen = false { didSet { if chosen != oldValue { needsDisplay = true } } }
    private let press:()->Void
    init(_ title:String,_ symbol:String,_ run:@escaping ()->Void) {
        press = run
        super.init(frame:.zero)
        self.title = title
        image = icon(symbol,14)
        isBordered = false
        target = self
        action = #selector(tapped)
        setAccessibilityRole(.radioButton)
        tall(34)
        setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
    }
    required init?(coder:NSCoder) { fatalError() }
    @objc private func tapped() { press() }
    override func accessibilityValue() -> Any? { NSNumber(value:chosen) }
    override var cornerRadius:CGFloat { 9 }
    override func draw(_ dirtyRect:NSRect) {
        let shape = NSBezierPath(roundedRect:bounds,xRadius:cornerRadius,yRadius:cornerRadius)
        if chosen || (isEnabled && (hovering || isHighlighted)) {
            (chosen ? Palette.chosen : isHighlighted ? Palette.shadeOver : Palette.shade).setFill()
            shape.fill()
        }
        let ink:NSColor = chosen ? (isEnabled ? Palette.voice : .secondaryLabelColor) : isEnabled ? .labelColor : .tertiaryLabelColor
        if let image { symbol(image,ink,centeredAt:NSPoint(x:21,y:bounds.midY)) }
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingTail
        let words = NSAttributedString(string:title,attributes:[.font:NSFont.systemFont(ofSize:13,weight:chosen ? .semibold : .medium),
                                                              .foregroundColor:ink,.paragraphStyle:style])
        let height = ceil(words.size().height)
        words.draw(in:NSRect(x:40,y:bounds.midY-height/2,width:max(0,bounds.width-48),height:height))
    }
}
final class NavList: NSView {
    var choose:()->Void = {}
    var selectedSegment = 0 { didSet { sync() } }
    var isEnabled = true { didSet { buttons.forEach { $0.isEnabled = isEnabled } } }
    private var buttons = [NavButton]()
    init(_ name:String,_ items:[(String,String)]) {
        super.init(frame:.zero)
        for (index,item) in items.enumerated() {
            buttons.append(NavButton(item.0,item.1) { [weak self] in
                guard let self, self.selectedSegment != index else { return }
                self.selectedSegment = index
                self.choose()
            })
        }
        stack(buttons,true,2).fill(self)
        setAccessibilityElement(true)
        setAccessibilityRole(.radioGroup)
        setAccessibilityLabel(name)
        sync()
    }
    required init?(coder:NSCoder) { fatalError() }
    private func sync() { for (index,button) in buttons.enumerated() { button.chosen = index == selectedSegment } }
}

// The system's own segmented control, so it takes the current material, focus
// ring and accessibility from the running macOS.
final class Segments: NSSegmentedControl {
    var choose:()->Void = {}
    init(_ name:String,_ items:[String]) {
        super.init(frame:.zero)
        segmentCount = items.count
        for (index,item) in items.enumerated() { setLabel(item,forSegment:index) }
        trackingMode = .selectOne
        segmentStyle = .automatic
        segmentDistribution = .fillEqually
        controlSize = .large
        font = .systemFont(ofSize:13,weight:.medium)
        selectedSegment = 0
        target = self
        action = #selector(changed)
        setAccessibilityLabel(name)
        setContentHuggingPriority(.init(1),for:.horizontal)
        setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
    }
    required init?(coder:NSCoder) { fatalError() }
    @objc private func changed() { choose() }
}

final class Choice: NSPopUpButton {
    var choose: (String)->Void = { _ in }
    private var values = [String]()
    init(_ choices:[(String,String)] = [], _ current:String = "") {
        super.init(frame:.zero,pullsDown:false)
        controlSize = .large
        font = .systemFont(ofSize:13)
        target = self
        action = #selector(changed)
        replace(choices,current)
        setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
    }
    func replace(_ choices:[(String,String)], _ current:String) {
        removeAllItems()
        values = choices.map { $0.0 }
        for item in choices { menu?.addItem(withTitle:item.1,action:nil,keyEquivalent:"") }
        if let n = values.firstIndex(of:current) { selectItem(at:n) }
        else if !values.isEmpty { selectItem(at:0) }
    }
    var value: String { values.indices.contains(indexOfSelectedItem) ? values[indexOfSelectedItem] : "" }
    @objc private func changed() { choose(value) }
    required init?(coder:NSCoder) { fatalError() }
}
final class ToggleSwitch: NSSwitch {
    var changed:()->Void = {}
    init(_ title:String,_ on:Bool) {
        super.init(frame:.zero)
        state = on ? .on : .off
        controlSize = .small
        target = self
        action = #selector(flipped)
        setAccessibilityLabel(title)
        setContentHuggingPriority(.required,for:.horizontal)
        setContentCompressionResistancePriority(.required,for:.horizontal)
    }
    required init?(coder:NSCoder) { fatalError() }
    @objc private func flipped() { changed() }
    var on:Bool { state == .on }
}

private final class GhostLabel: NSTextField {
    override func hitTest(_ point:NSPoint) -> NSView? { nil }
}
private final class FocusText: NSTextView {
    var focused:(Bool)->Void = { _ in }
    override func becomeFirstResponder() -> Bool {
        let accepted = super.becomeFirstResponder()
        if accepted { focused(true) }
        return accepted
    }
    override func resignFirstResponder() -> Bool {
        let accepted = super.resignFirstResponder()
        if accepted { focused(false) }
        return accepted
    }
}
final class TextArea: NSScrollView {
    let text:NSTextView
    var changed:()->Void = {}
    private let bordered:Bool
    private let base:[NSAttributedString.Key:Any]
    private let ghost = GhostLabel(labelWithString:"")
    private var uniform = false, focused = false
    private var watcher:NSObjectProtocol?
    init(size:CGFloat = 15, editable:Bool = true, bordered:Bool = false, placeholder:String = "") {
        let view = FocusText()
        text = view
        self.bordered = bordered
        let style = NSMutableParagraphStyle()
        style.lineSpacing = size > 15 ? 7 : 4
        base = [.font:NSFont.systemFont(ofSize:size),.foregroundColor:NSColor.labelColor,.paragraphStyle:style]
        super.init(frame:.zero)
        hasVerticalScroller = true
        autohidesScrollers = true
        automaticallyAdjustsContentInsets = false
        drawsBackground = bordered
        backgroundColor = Palette.well
        borderType = .noBorder
        text.isEditable = editable
        text.isSelectable = true
        text.isRichText = false
        text.allowsUndo = editable
        text.isAutomaticTextReplacementEnabled = false
        text.isAutomaticQuoteSubstitutionEnabled = false
        text.isAutomaticSpellingCorrectionEnabled = false
        text.drawsBackground = false
        text.textColor = .labelColor
        text.font = .systemFont(ofSize:size)
        text.defaultParagraphStyle = style
        text.typingAttributes = base
        text.insertionPointColor = Palette.voice
        text.isVerticallyResizable = true
        text.isHorizontallyResizable = false
        text.autoresizingMask = [.width]
        text.textContainerInset = NSSize(width:bordered ? 7 : 0,height:8)
        text.maxSize = NSSize(width:CGFloat.greatestFiniteMagnitude,height:CGFloat.greatestFiniteMagnitude)
        text.textContainer?.containerSize = NSSize(width:0,height:CGFloat.greatestFiniteMagnitude)
        text.textContainer?.widthTracksTextView = true
        documentView = text
        setContentCompressionResistancePriority(.init(1),for:.vertical)
        ghost.stringValue = placeholder
        ghost.font = .systemFont(ofSize:size)
        ghost.textColor = .placeholderTextColor
        ghost.lineBreakMode = .byWordWrapping
        ghost.maximumNumberOfLines = 3
        ghost.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
        ghost.setAccessibilityElement(false)
        ghost.translatesAutoresizingMaskIntoConstraints = false
        addSubview(ghost)
        let x:CGFloat = bordered ? 10 : 3
        NSLayoutConstraint.activate([
            ghost.leftAnchor.constraint(equalTo:leftAnchor,constant:x),
            ghost.rightAnchor.constraint(lessThanOrEqualTo:rightAnchor,constant:-x),
            ghost.topAnchor.constraint(equalTo:topAnchor,constant:8)
        ])
        if bordered {
            wantsLayer = true
            layer?.cornerRadius = 10
            layer?.cornerCurve = .continuous
            layer?.masksToBounds = true
            outline()
            view.focused = { [weak self] on in self?.focused = on; self?.outline() }
        }
        watcher = NotificationCenter.default.addObserver(forName:NSText.didChangeNotification,object:text,queue:nil) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.ghost.isHidden = !self.text.string.isEmpty
                self.changed()
            }
        }
    }
    required init?(coder:NSCoder) { fatalError() }
    deinit { if let watcher { NotificationCenter.default.removeObserver(watcher) } }
    private func outline() {
        guard bordered else { return }
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.borderWidth = focused ? 2 : 1
            layer?.borderColor = (focused ? Palette.voice : Palette.line).cgColor
        }
    }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        outline()
    }
    // Live text mostly grows at its end. Keep the settled words, their layout
    // and any selection, and replace only the part that changed.
    var string:String {
        get { text.string }
        set {
            defer {
                ghost.isHidden = !newValue.isEmpty
                text.undoManager?.removeAllActions(withTarget:text)
            }
            guard let storage = text.textStorage else { text.string = newValue; return }
            let old = text.string as NSString
            let kept = uniform ? (old.commonPrefix(with:newValue,options:.literal) as NSString).length : 0
            if uniform && kept == old.length && kept == (newValue as NSString).length { return }
            let tail = NSAttributedString(string:(newValue as NSString).substring(from:kept),attributes:base)
            storage.replaceCharacters(in:NSRange(location:kept,length:old.length-kept),with:tail)
            text.typingAttributes = base
            uniform = true
        }
    }
    func show(_ rich:NSAttributedString) {
        uniform = false
        text.textStorage?.setAttributedString(rich)
        ghost.isHidden = rich.length > 0
        text.undoManager?.removeAllActions(withTarget:text)
    }
}

// The string at rest, drawn once. It stands for the app wherever nothing is live.
final class VoiceMark: NSView {
    var meeting = false { didSet { if meeting != oldValue { needsDisplay = true } } }
    override init(frame:NSRect) {
        super.init(frame:frame)
        setAccessibilityElement(false)
    }
    required init?(coder:NSCoder) { fatalError() }
    override var intrinsicContentSize:NSSize { NSSize(width:260,height:92) }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        needsDisplay = true
    }
    override func draw(_ dirtyRect:NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        for index in 0..<7 {
            let t = CGFloat(index)/6*2-1, middle = 1-abs(t)
            let inks = Palette.filaments.map { $0.withAlphaComponent(0.3+0.6*middle).cgColor }
            let ends = [inks[0].copy(alpha:0) ?? inks[0]]+inks+[inks[3].copy(alpha:0) ?? inks[3]]
            guard let blend = CGGradient(colorsSpace:CGColorSpace(name:CGColorSpace.sRGB),colors:ends as CFArray,
                                         locations:[0.02,0.28,0.45,0.60,0.76,0.98]) else { return }
            context.saveGState()
            context.addPath(Filament.path(bounds,reach:bounds.height*0.5,t,0.35,meeting))
            context.setLineWidth(0.9+middle)
            context.replacePathWithStrokedPath()
            context.clip()
            context.drawLinearGradient(blend,start:CGPoint(x:bounds.minX,y:0),end:CGPoint(x:bounds.maxX,y:0),options:[])
            context.restoreGState()
        }
    }
}
final class KeyCaps: NSView {
    var edit:()->Void = {}
    override func resetCursorRects() { addCursorRect(bounds,cursor:.pointingHand) }
    override func mouseUp(with event:NSEvent) {
        if bounds.contains(convert(event.locationInWindow,from:nil)) { edit() }
    }
    override func mouseDown(with event:NSEvent) {}
    override func accessibilityPerformPress() -> Bool { edit(); return true }
    private var keys = [String]()
    private let font = NSFont.systemFont(ofSize:14,weight:.medium)
    var shortcut = "" {
        didSet {
            guard shortcut != oldValue else { return }
            keys = shortcut.split(separator:" ").map(String.init)
            setAccessibilityLabel("Change shortcut, currently "+shortcut)
            invalidateIntrinsicContentSize()
            needsDisplay = true
        }
    }
    override init(frame:NSRect) {
        super.init(frame:frame)
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        toolTip = "Click and press your new shortcut"
    }
    required init?(coder:NSCoder) { fatalError() }
    private func width(_ key:String) -> CGFloat {
        max(28,ceil((key as NSString).size(withAttributes:[.font:font]).width)+18)
    }
    private var total:CGFloat { keys.map(width).reduce(0,+)+CGFloat(max(0,keys.count-1))*4 }
    override var intrinsicContentSize:NSSize { NSSize(width:total,height:28) }
    override func draw(_ dirtyRect:NSRect) {
        var x = (bounds.width-total)/2
        for key in keys {
            let wide = width(key)
            let base = NSRect(x:x+0.5,y:0.5,width:wide-1,height:26)
            Palette.line.setFill()
            NSBezierPath(roundedRect:base,xRadius:7,yRadius:7).fill()
            let face = NSRect(x:x+0.5,y:2,width:wide-1,height:25.5)
            let shape = NSBezierPath(roundedRect:face,xRadius:7,yRadius:7)
            Palette.paper.setFill()
            shape.fill()
            Palette.line.setStroke()
            shape.stroke()
            let text = NSAttributedString(string:key,attributes:[.font:font,.foregroundColor:NSColor.labelColor])
            let size = text.size()
            text.draw(at:NSPoint(x:face.midX-size.width/2,y:face.midY-size.height/2))
            x += wide+4
        }
    }
}

func duration(_ seconds: Double) -> String {
    let n = max(0,Int(seconds))
    return n >= 3600 ? String(format:"%d:%02d:%02d",n/3600,(n/60)%60,n%60) : String(format:"%d:%02d",n/60,n%60)
}
