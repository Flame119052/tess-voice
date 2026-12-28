import AppKit

// The app's one motif is a string you can hear. A dictation is its fundamental,
// a meeting its second harmonic. The string holds its shape at rest and moves
// only when a reading arrives. Core Animation carries each step to the next
// one, so there is no timer.
final class VoiceMeter: NSView {
    private static let start:CGFloat = 0.35
    private let halo = CAGradientLayer(), light = CAGradientLayer(), bundle = CALayer()
    private var threads = [CAShapeLayer]()
    private var built = NSSize.zero, heardAt = 0.0
    private var loud:CGFloat = 0, phase = VoiceMeter.start
    private(set) var silent = true
    var woke:()->Void = {}
    var meeting = false { didSet { if meeting != oldValue { place(0.45,.easeInEaseOut) } } }
    // How far the string bows while nobody speaks. Zero is a taut line.
    var resting:CGFloat = 0.16 { didSet { if resting != oldValue && silent { place(0.4,.easeOut) } } }
    // How far a full voice may bow it, as a share of the height.
    var strength:CGFloat = 1
    var glow = false { didSet { halo.isHidden = !glow } }
    override init(frame:NSRect) {
        super.init(frame:frame)
        wantsLayer = true
        layerContentsRedrawPolicy = .never
        halo.type = .radial
        halo.startPoint = CGPoint(x:0.5,y:0.5)
        halo.endPoint = CGPoint(x:1,y:1)
        halo.isHidden = true
        light.startPoint = CGPoint(x:0,y:0.5)
        light.endPoint = CGPoint(x:1,y:0.5)
        light.locations = [0.04,0.30,0.47,0.60,0.74,0.96]
        light.mask = bundle
        layer?.addSublayer(halo)
        layer?.addSublayer(light)
        setAccessibilityElement(false)
        setContentHuggingPriority(.init(1),for:.horizontal)
        setContentCompressionResistancePriority(.init(1),for:.horizontal)
    }
    required init?(coder:NSCoder) { fatalError() }
    override func hitTest(_ point:NSPoint) -> NSView? { nil }
    override func layout() {
        super.layout()
        guard bounds.size != built else { return }
        built = bounds.size
        let count = bounds.height < 90 ? 5 : 9, fine:CGFloat = bounds.height < 90 ? 0.9 : 1
        let strong = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        halo.frame = bounds.insetBy(dx:bounds.width*0.13,dy:-bounds.height*0.4)
        light.frame = bounds
        bundle.frame = bounds
        if threads.count != count {
            threads.forEach { $0.removeFromSuperlayer() }
            threads = (0..<count).map { index -> CAShapeLayer in
                let thread = CAShapeLayer()
                let middle = 1-abs(self.place(of:index,among:count))
                thread.fillColor = nil
                thread.strokeColor = NSColor.black.cgColor
                thread.lineCap = .round
                thread.lineJoin = .round
                thread.lineWidth = fine+1.1*middle
                thread.opacity = Float((strong ? 0.6 : 0.28)+(strong ? 0.4 : 0.6)*middle)
                bundle.addSublayer(thread)
                return thread
            }
        }
        threads.forEach { $0.frame = bounds }
        CATransaction.commit()
        sharpen()
        tint()
        place(0)
    }
    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        sharpen()
    }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        tint()
    }
    private func sharpen() {
        let scale = window?.backingScaleFactor ?? 2
        let parts:[CALayer] = [halo,light,bundle]+(threads as [CALayer])
        for part in parts { part.contentsScale = scale }
    }
    private func tint() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            let ink = Palette.filaments.map { $0.cgColor }
            let voice = Palette.voice.cgColor
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            light.colors = [ink[0].copy(alpha:0) ?? ink[0],ink[0],ink[1],ink[2],ink[3],ink[3].copy(alpha:0) ?? ink[3]]
            halo.colors = [voice.copy(alpha:0.11) ?? voice,voice.copy(alpha:0) ?? voice]
            CATransaction.commit()
        }
    }
    func update(_ level:Float) {
        let starting = silent
        if starting { silent = false; woke() }
        let heard = CGFloat(min(1,max(0,level)))
        if !starting && heard < 0.008 && loud < 0.008 { return }
        // Rise at once and settle softly, so quiet consonants still register.
        loud = heard >= loud ? loud*0.25+heard*0.75 : loud*0.6+heard*0.4
        // A silent room leaves the string still. Speech carries it along.
        if !Motion.reduced { phase += 0.05+0.75*loud }
        // Glide for as long as the previous reading took to arrive.
        let now = CACurrentMediaTime()
        place(starting ? 0.12 : min(0.12,max(0.04,(now-heardAt)*1.1)))
        heardAt = now
    }
    func clear() {
        guard !silent else { return }
        silent = true
        loud = 0
        phase = Self.start
        place(0.3,.easeOut)
    }
    private func place(_ seconds:Double,_ pace:CAMediaTimingFunctionName = .linear) {
        guard !threads.isEmpty else { return }
        let reach = bounds.height/2*(silent ? resting : strength*min(1,0.10+0.95*loud))
        let moving = seconds > 0 && !Motion.reduced && window?.isVisible == true
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (index,thread) in threads.enumerated() {
            let next = Filament.path(bounds,reach:reach,place(of:index,among:threads.count),phase,meeting)
            if moving, let from = thread.presentation()?.path ?? thread.path {
                let glide = CABasicAnimation(keyPath:"path")
                glide.fromValue = from
                glide.toValue = next
                glide.duration = seconds
                glide.timingFunction = CAMediaTimingFunction(name:pace)
                glide.preferredFrameRateRange = CAFrameRateRange(minimum:30,maximum:60,preferred:60)
                thread.add(glide,forKey:"path")
            } else { thread.removeAnimation(forKey:"path") }
            thread.path = next
        }
        CATransaction.commit()
    }
    // Where one filament lies in the bundle, from -1 to 1.
    private func place(of index:Int,among count:Int) -> CGFloat {
        CGFloat(index)/CGFloat(max(1,count-1))*2-1
    }
}

// The shape shared by the live string and the still mark. Every curve has the
// same number of points, so any two can be blended.
enum Filament {
    private static let steps = 28
    static func path(_ area:CGRect,reach:CGFloat,_ t:CGFloat,_ phase:CGFloat,_ meeting:Bool) -> CGPath {
        var points = [CGPoint]()
        points.reserveCapacity(steps+1)
        for step in 0...steps {
            let along = CGFloat(step)/CGFloat(steps)
            let u = along*2-1
            let lift = meeting ? pair(u,t,phase) : single(u,t,phase)
            points.append(CGPoint(x:area.minX+along*area.width,y:area.midY+reach*lift))
        }
        let path = CGMutablePath()
        path.move(to:points[0])
        for step in 0..<steps {
            let before = points[max(0,step-1)], a = points[step]
            let b = points[step+1], after = points[min(steps,step+2)]
            let first = CGPoint(x:a.x+(b.x-before.x)/6,y:a.y+(b.y-before.y)/6)
            let second = CGPoint(x:b.x-(after.x-a.x)/6,y:b.y-(after.y-a.y)/6)
            path.addCurve(to:b,control1:first,control2:second)
        }
        return path
    }
    private static func single(_ u:CGFloat,_ t:CGFloat,_ phase:CGFloat) -> CGFloat {
        let turn = CGFloat.pi
        let hold = cos(turn*u/2)
        let ground = sin(turn*1.35*u+phase+t*0.62)*(0.72+0.28*t)
        let over = sin(turn*2.6*u-phase*1.4+t*1.25)
        return hold*hold*(0.62*ground+0.30*over)
    }
    private static func pair(_ u:CGFloat,_ t:CGFloat,_ phase:CGFloat) -> CGFloat {
        let turn = CGFloat.pi*3
        let a = u+0.34, b = u-0.34
        let near = exp(-25*a*a), far = exp(-25*b*b)
        let first = sin(turn*a+phase+t*0.75)*(0.75+0.25*t)
        let second = sin(turn*b-phase+2.2-t*0.75)*(0.75-0.25*t)
        return 0.85*(near*first+far*second)
    }
}

// The opaque canvas behind everything, lit softly from above.
final class Backdrop: NSView {
    override init(frame:NSRect) {
        super.init(frame:frame)
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
    }
    required init?(coder:NSCoder) { fatalError() }
    override func makeBackingLayer() -> CALayer { CAGradientLayer() }
    override var isOpaque:Bool { true }
    override var mouseDownCanMoveWindow:Bool { true }
    override var wantsUpdateLayer:Bool { true }
    override func updateLayer() {
        guard let light = layer as? CAGradientLayer else { return }
        light.startPoint = CGPoint(x:0.5,y:1)
        light.endPoint = CGPoint(x:0.5,y:0)
        light.locations = [0,0.6]
        light.colors = [Palette.canvasTop.cgColor,Palette.canvas.cgColor]
    }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        needsDisplay = true
    }
}

// Text dissolves at the edges of its column instead of being cut, so it can
// scroll beneath the glass.
final class FadingView: NSView {
    private let veil = CAGradientLayer()
    var foot:CGFloat = 18 { didSet { if foot != oldValue { needsLayout = true } } }
    override init(frame:NSRect) {
        super.init(frame:frame)
        wantsLayer = true
        veil.startPoint = CGPoint(x:0.5,y:1)
        veil.endPoint = CGPoint(x:0.5,y:0)
        veil.colors = [NSColor.clear.cgColor,NSColor.black.cgColor,NSColor.black.cgColor,NSColor.clear.cgColor]
        layer?.mask = veil
    }
    required init?(coder:NSCoder) { fatalError() }
    override func layout() {
        super.layout()
        let height = max(1,bounds.height)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        veil.frame = bounds
        veil.locations = [0,NSNumber(value:Double(min(0.4,8/height))),NSNumber(value:Double(max(0.5,1-foot/height))),1]
        CATransaction.commit()
    }
}
