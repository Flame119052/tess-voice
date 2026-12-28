import AppKit

enum Palette {
    static let canvas = pair(0xF8F8F6,0x191A1B)
    static let canvasTop = canvas
    static let paper = pair(0xFFFFFF,0x222325)
    static let well = pair(0xF2F2EF,0x292A2B)
    static let voice = pair(0x191A1B,0xFAF9F5)
    static let voiceFill = voice
    static let onVoice = pair(0xFAF9F5,0x191A1B)
    static let live = pair(0xBA3035,0xFF7979)
    static let liveFill = pair(0xBF3036,0xC73338)
    static let pen = pair(0x585956,0xD4D4CF)
    static let caution = pair(0xEFEBE2,0x383531)
    static let shade = pair(0x191A1B,0xFAF9F5,0.05,0.07)
    static let shadeOver = pair(0x191A1B,0xFAF9F5,0.09,0.12)
    static let shadeDown = pair(0x191A1B,0xFAF9F5,0.14,0.18)
    static let chosen = pair(0x191A1B,0xFAF9F5,0.09,0.14)
    static let filaments = [pen,voice,voice,pen]
    static let line = NSColor(name:nil) { look in
        let strong = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        return look.isDark ? NSColor.white.withAlphaComponent(strong ? 0.5 : 0.11) :
            NSColor.black.withAlphaComponent(strong ? 0.5 : 0.10)
    }
    private static func pair(_ light:Int,_ dark:Int,_ lightAlpha:CGFloat = 1,_ darkAlpha:CGFloat = 1) -> NSColor {
        let day = rgb(light,lightAlpha), night = rgb(dark,darkAlpha)
        return NSColor(name:nil) { $0.isDark ? night : day }
    }
    private static func rgb(_ value:Int,_ alpha:CGFloat) -> NSColor {
        NSColor(srgbRed:CGFloat((value >> 16) & 255)/255,green:CGFloat((value >> 8) & 255)/255,
                blue:CGFloat(value & 255)/255,alpha:alpha)
    }
}
extension NSAppearance {
    var isDark:Bool { bestMatch(from:[.aqua,.darkAqua]) == .darkAqua }
}
// Titles use San Francisco at its natural width. Size and space do the work.
func headline(_ size:CGFloat,_ weight:NSFont.Weight = .semibold) -> NSFont {
    .systemFont(ofSize:size,weight:weight)
}

enum Motion {
    static var reduced:Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    // One short crossfade per change of state. Nothing repeats.
    @MainActor static func soften(_ view:NSView) {
        guard !reduced, view.window?.isVisible == true else { return }
        view.wantsLayer = true
        let fade = CATransition()
        fade.type = .fade
        fade.duration = 0.16
        fade.timingFunction = CAMediaTimingFunction(name:.easeOut)
        view.layer?.add(fade,forKey:"soften")
    }
    @MainActor static func appear(_ view:NSView) {
        guard !reduced, view.window?.isVisible == true else { return }
        view.wantsLayer = true
        let rise = CABasicAnimation(keyPath:"opacity")
        rise.fromValue = 0
        rise.toValue = 1
        rise.duration = 0.16
        rise.timingFunction = CAMediaTimingFunction(name:.easeOut)
        view.layer?.add(rise,forKey:"appear")
    }
    // Moves everything a constraint change touches in one short glide. A window
    // in the background changes at once, so a shortcut never waits for it.
    @MainActor static func settle(_ root:NSView,_ change:()->Void,done:@escaping ()->Void = {}) {
        guard !reduced, let window = root.window, window.isVisible, window.isKeyWindow else {
            change()
            done()
            return
        }
        NSAnimationContext.beginGrouping()
        let context = NSAnimationContext.current
        context.duration = 0.20
        context.timingFunction = CAMediaTimingFunction(controlPoints:0.22,1,0.36,1)
        context.allowsImplicitAnimation = true
        context.completionHandler = { MainActor.assumeIsolated { done() } }
        change()
        root.layoutSubtreeIfNeeded()
        NSAnimationContext.endGrouping()
    }
}

// An opaque sheet for things you read or write. A lifted sheet casts a soft
// shadow on the canvas.
final class Paper: NSView {
    var fill:NSColor { didSet { needsDisplay = true } }
    var outlined = true { didSet { needsDisplay = true } }
    var toggled:()->Void = {}
    private let radius:CGFloat, lifted:Bool
    init(_ fill:NSColor,_ radius:CGFloat,lifted:Bool = false) {
        self.fill = fill
        self.radius = radius
        self.lifted = lifted
        super.init(frame:.zero)
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
    }
    required init?(coder:NSCoder) { fatalError() }
    override var wantsUpdateLayer:Bool { true }
    override func updateLayer() {
        guard let layer else { return }
        layer.backgroundColor = fill.cgColor
        layer.cornerRadius = radius
        layer.cornerCurve = .continuous
        layer.borderWidth = outlined ? 1 : 0
        layer.borderColor = Palette.line.cgColor
        layer.masksToBounds = !lifted
        guard lifted else { return }
        layer.shadowColor = NSColor.black.cgColor
        layer.shadowOpacity = effectiveAppearance.isDark ? 0.4 : 0.09
        layer.shadowRadius = 18
        layer.shadowOffset = CGSize(width:0,height:-6)
    }
    override func layout() {
        super.layout()
        guard lifted else { return }
        let r = min(radius,bounds.width/2,bounds.height/2)
        layer?.shadowPath = CGPath(roundedRect:bounds,cornerWidth:r,cornerHeight:r,transform:nil)
    }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        needsDisplay = true
    }
    override func viewDidHide() { super.viewDidHide(); toggled() }
    override func viewDidUnhide() { super.viewDidUnhide(); toggled() }
}

// The floating layer. Liquid Glass where the system has it, a system material
// everywhere else. Both follow Reduce Transparency without help. Glass never
// sits on glass. Add subviews to content only. An infinite radius is a capsule.
final class Surface: NSView {
    let content = NSView()
    private let radius:CGFloat, behind:Bool
    private var glass = false, corner:CGFloat = -1
    private var lens:NSView?
    init(_ radius:CGFloat,behindWindow:Bool = false) {
        self.radius = radius
        behind = behindWindow
        super.init(frame:.zero)
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
        content.translatesAutoresizingMaskIntoConstraints = false
        glass = installGlass()
        if !glass { installMaterial() }
    }
    required init?(coder:NSCoder) { fatalError() }
    override var mouseDownCanMoveWindow:Bool { true }
    override var wantsUpdateLayer:Bool { true }
    override func updateLayer() {
        guard let layer, !glass else { return }
        layer.borderWidth = 1
        layer.borderColor = Palette.line.cgColor
        guard !behind else { return }
        layer.masksToBounds = false
        layer.shadowColor = NSColor.black.cgColor
        layer.shadowOpacity = effectiveAppearance.isDark ? 0.4 : 0.13
        layer.shadowRadius = 16
        layer.shadowOffset = CGSize(width:0,height:-6)
    }
    override func layout() {
        super.layout()
        let next = max(0,min(radius,bounds.width/2,bounds.height/2))
        if next != corner { corner = next; bend(next) }
        guard !glass && !behind else { return }
        layer?.shadowPath = CGPath(roundedRect:bounds,cornerWidth:next,cornerHeight:next,transform:nil)
    }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        needsDisplay = true
    }
    private func bend(_ r:CGFloat) {
        #if compiler(>=6.2) && TESS_GLASS_SDK
        if #available(macOS 26.0,*), let effect = lens as? NSGlassEffectView {
            effect.cornerRadius = r
            return
        }
        #endif
        layer?.cornerRadius = r
        guard let effect = lens as? NSVisualEffectView else { return }
        let edge = max(0,floor(r-0.5))
        let mask = NSImage(size:NSSize(width:edge*2+1,height:edge*2+1),flipped:false) { rect in
            NSColor.black.setFill()
            NSBezierPath(roundedRect:rect,xRadius:edge,yRadius:edge).fill()
            return true
        }
        mask.capInsets = NSEdgeInsets(top:edge,left:edge,bottom:edge,right:edge)
        mask.resizingMode = .stretch
        effect.maskImage = mask
    }
    private func installGlass() -> Bool {
        // Check the actual SDK at build time as well as the running OS.
        #if compiler(>=6.2) && TESS_GLASS_SDK
        guard #available(macOS 26.0,*) else { return false }
        let effect = NSGlassEffectView()
        effect.style = .regular
        effect.contentView = content
        effect.fill(self)
        lens = effect
        NSLayoutConstraint.activate([
            content.leftAnchor.constraint(equalTo:effect.leftAnchor),
            content.rightAnchor.constraint(equalTo:effect.rightAnchor),
            content.topAnchor.constraint(equalTo:effect.topAnchor),
            content.bottomAnchor.constraint(equalTo:effect.bottomAnchor)
        ])
        return true
        #else
        return false
        #endif
    }
    private func installMaterial() {
        let effect = NSVisualEffectView()
        effect.material = behind ? .hudWindow : .popover
        effect.blendingMode = behind ? .behindWindow : .withinWindow
        effect.state = .active
        effect.fill(self)
        lens = effect
        content.fill(effect)
    }
}

// The top of the canvas moves the window like a title bar. Buttons and fields
// inside it keep their own clicks.
final class DragStrip: NSView {
    override func mouseDown(with event:NSEvent) {
        if event.clickCount == 2 { window?.performZoom(nil) }
        else { window?.performDrag(with:event) }
    }
}
final class Flipped: NSView { override var isFlipped:Bool { true } }
