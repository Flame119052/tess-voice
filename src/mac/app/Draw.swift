import AppKit
import ScreenCaptureKit
import UniformTypeIdentifiers

struct Drawing {
    let jpeg: Data
    let offsetMs: Int
    var json: Fields { ["jpeg": jpeg.base64EncodedString(), "offsetMs":offsetMs] }
    init(jpeg:Data, offsetMs:Int) { self.jpeg = jpeg; self.offsetMs = offsetMs }
    init?(_ data:Fields) {
        guard let bytes = Data(base64Encoded:data.str("jpeg")), bytes.count <= 1_500_000,
              NSImage(data:bytes) != nil else { return nil }
        self.init(jpeg:bytes,offsetMs:data.number("offsetMs"))
    }
    var image: NSImage? { NSImage(data:jpeg) }
    func copy() {
        guard let image else { return }
        let board = NSPasteboard.general
        board.clearContents()
        board.writeObjects([image])
        board.setData(jpeg,forType:NSPasteboard.PasteboardType(UTType.jpeg.identifier))
    }
}

enum Ink {
    static let coral = NSColor(srgbRed:1,green:0.23,blue:0.18,alpha:1)
    static func region(_ points:[CGPoint], in screen:CGRect) -> CGRect? {
        guard points.count >= 2, let first = points.first else { return nil }
        var bounds = CGRect(origin:first,size:CGSize(width:1,height:1))
        for point in points { bounds = bounds.union(CGRect(origin:point,size:CGSize(width:1,height:1))) }
        guard max(bounds.width,bounds.height) >= 3 else { return nil }
        return bounds.insetBy(dx:-24,dy:-24).integral.intersection(screen)
    }
    static func line(_ points:[CGPoint], offset:CGPoint = .zero, scale:CGFloat = 1) {
        func convert(_ point: CGPoint) -> CGPoint {
            CGPoint(x:(point.x-offset.x)*scale,y:(point.y-offset.y)*scale)
        }
        guard let first = points.first else { return }
        let path = NSBezierPath()
        path.move(to: convert(first))
        path.lineJoinStyle = .round
        path.lineCapStyle = .round
        for point in points.dropFirst() { path.line(to:convert(point)) }
        NSColor.white.withAlphaComponent(0.86).setStroke()
        path.lineWidth = max(4,5.5*scale)
        path.stroke()
        coral.setStroke()
        path.lineWidth = max(2,3*scale)
        path.stroke()
    }
    // Shift drawing only paints ink. The separate screen annotation control
    // supplies a cropped background after explicit Screen Recording consent.
    static func composite(crop:CGImage?, region:CGRect, strokes:[[CGPoint]], offset:Int, scale:CGFloat = 2) throws -> Drawing {
        guard !region.isEmpty else { throw messageError("Draw a line first.") }
        let factor = min(scale,1440/max(region.width,region.height))
        let w = crop?.width ?? Int(region.width*factor), h = crop?.height ?? Int(region.height*factor)
        guard w > 0, h > 0, max(w,h) <= 1440, !region.isEmpty,
              let bitmap = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:w,pixelsHigh:h,
                bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,
                colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0),
              let context = NSGraphicsContext(bitmapImageRep:bitmap) else { throw messageError("Couldn’t render the drawing.") }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        let rect = CGRect(x:0,y:0,width:w,height:h)
        if let crop { context.cgContext.draw(crop,in:rect) }
        else { context.cgContext.setFillColor(NSColor.white.cgColor); context.cgContext.fill(rect) }
        for stroke in strokes { line(stroke,offset:region.origin,scale:CGFloat(w)/region.width) }
        context.flushGraphics()
        NSGraphicsContext.restoreGraphicsState()
        for quality in [0.87,0.74,0.59] {
            if let data = bitmap.representation(using:.jpeg,properties:[.compressionFactor:quality]), data.count <= 1_500_000 {
                return Drawing(jpeg:data,offsetMs:offset)
            }
        }
        throw messageError("The drawing is too large. Try a smaller area.")
    }
    static func capture(displayID:CGDirectDisplayID, bounds:CGRect, scale:CGFloat,
                        region:CGRect, strokes:[[CGPoint]], offset:Int, includeScreen:Bool) async throws -> Drawing {
        try Task.checkCancellation()
        if !includeScreen {
            return try composite(crop:nil,region:region,strokes:strokes,offset:offset,scale:scale)
        }
        let share = try await SCShareableContent.excludingDesktopWindows(false,onScreenWindowsOnly:true)
        guard let display = share.displays.first(where: { $0.displayID == displayID }) else {
            throw messageError("The original screen was disconnected.")
        }
        let ownWindows = share.windows.filter { $0.owningApplication?.processID == getpid() }
        let filter = SCContentFilter(display:display,excludingWindows:ownWindows)
        let config = SCStreamConfiguration()
        let factor = min(scale,1440/max(region.width,region.height))
        config.width = max(1,Int(region.width*factor))
        config.height = max(1,Int(region.height*factor))
        config.showsCursor = false
        config.capturesAudio = false
        // ScreenCaptureKit takes display-local points from the upper left.
        config.sourceRect = CGRect(x:region.minX,y:bounds.height-region.maxY,width:region.width,height:region.height)
        try Task.checkCancellation()
        let crop = try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:config)
        try Task.checkCancellation()
        return try composite(crop:crop,region:region,strokes:strokes,offset:offset)
    }
}

final class InkView: NSView {
    private(set) var strokes = [[CGPoint]]()
    private var pointCount = 0
    var shift = false
    var done: ()->Void = {}
    override func resetCursorRects() { addCursorRect(bounds,cursor:.crosshair) }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    func trace(_ point:CGPoint,begin:Bool) {
        guard pointCount < 8192, bounds.contains(point) else { return }
        if begin { strokes.append([]) }
        guard !strokes.isEmpty else { return }
        let index = strokes.count-1
        let last = strokes[index].last ?? point
        if !begin && hypot(last.x-point.x,last.y-point.y) < 1 { return }
        strokes[index].append(point)
        pointCount += 1
        let dirty = NSRect(x:min(last.x,point.x), y:min(last.y,point.y),
                           width:abs(point.x-last.x), height:abs(point.y-last.y))
        setNeedsDisplay(dirty.insetBy(dx:-6,dy:-6).integral)
    }
    private func add(_ event:NSEvent,begin:Bool = false) {
        trace(convert(event.locationInWindow,from:nil),begin:begin)
    }
    override func mouseDown(with event:NSEvent) { add(event,begin:true) }
    override func mouseDragged(with event:NSEvent) { add(event) }
    override func mouseUp(with event:NSEvent) { add(event); if !shift { done() } }
    override func draw(_ dirtyRect:NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill(using:.copy)
        if !shift || window?.ignoresMouseEvents == false {
            NSColor.black.withAlphaComponent(0.025).setFill()
            dirtyRect.fill()
        }
        for stroke in strokes { Ink.line(stroke) }
        let tip = shift ? "Release ⇧ to attach" : "Drag to annotate the screen"
        let attrs:[NSAttributedString.Key:Any] = [.font:NSFont.systemFont(ofSize:13,weight:.medium),.foregroundColor:NSColor.white]
        let size = tip.size(withAttributes:attrs)
        let frame = CGRect(x:bounds.midX-size.width/2-16,y:bounds.maxY-85,width:size.width+32,height:36)
        NSColor.black.withAlphaComponent(0.83).setFill()
        NSBezierPath(roundedRect:frame,xRadius:18,yRadius:18).fill()
        tip.draw(at:CGPoint(x:frame.minX+16,y:frame.midY-size.height/2),withAttributes:attrs)
    }
}

@MainActor final class Pen {
    private var panel: NSPanel?
    private var view: InkView?
    private var device: CGDirectDisplayID = 0
    private var scale:CGFloat = 1
    private var job: Task<Void,Never>?
    private var serial = 0
    private var obscuring = [(NSWindow,CGFloat)]()
    var drawing: Bool { panel != nil }
    var saving: Bool { job != nil }
    var finish: (Result<Drawing,Error>)->Void = { _ in }
    var clock: ()->Int = { 0 }
    var usingShift: Bool { view?.shift == true }
    func trace(_ point:CGPoint, begin:Bool) {
        guard let panel, let view, view.shift else { return }
        view.trace(panel.convertPoint(fromScreen:point),begin:begin)
    }
    func begin(shift:Bool, covering windows:[NSWindow], pointer:CGPoint? = nil) throws {
        guard !drawing && !saving else { return }
        if !shift && !CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess() {
            throw messageError("Screen annotation needs Screen Recording access. For a sketch, hold Shift and drag.")
        }
        let mouse = pointer ?? NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }),
              let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else {
            throw messageError("Move the pointer to a connected display.")
        }
        device = number.uint32Value
        scale = screen.backingScaleFactor
        let box = NSPanel(contentRect:screen.frame,styleMask:[.borderless,.nonactivatingPanel],
                          backing:.buffered,defer:false)
        box.isReleasedWhenClosed = false
        box.level = .screenSaver
        box.isOpaque = false
        box.backgroundColor = .clear
        box.hasShadow = false
        box.hidesOnDeactivate = false
        box.ignoresMouseEvents = pointer != nil
        box.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary,.stationary]
        let view = InkView(frame:CGRect(origin:.zero,size:screen.frame.size))
        view.shift = shift
        view.done = { [weak self] in self?.end() }
        box.contentView = view
        self.view = view
        panel = box
        // Own windows are excluded from the crop. Reveal the same underlying
        // content while the user draws, without reordering or activating apps.
        for window in windows where !shift && window.isVisible && window.frame.intersects(screen.frame) {
            obscuring.append((window,window.alphaValue))
            window.alphaValue = 0
        }
        box.orderFrontRegardless()
    }
    private func reveal() {
        obscuring.forEach { window,alpha in window.alphaValue = alpha }
        obscuring.removeAll()
    }
    func cancel() {
        serial += 1
        panel?.orderOut(nil)
        panel = nil
        view = nil
        job?.cancel()
        job = nil
        reveal()
    }
    func end() {
        guard let view else { return }
        let strokes = view.strokes.filter { $0.count > 1 }, bounds = view.bounds
        let stamp = clock(), screen = device, factor = scale, includeScreen = !view.shift
        guard let region = Ink.region(strokes.flatMap({ $0 }),in:bounds), !region.isEmpty else { cancel(); return }
        panel?.orderOut(nil)
        panel = nil
        self.view = nil
        reveal()
        serial += 1
        let ticket = serial
        job = Task { [weak self] in
            do {
                let image = try await Ink.capture(displayID:screen,bounds:bounds,scale:factor,region:region,
                                                  strokes:strokes,offset:stamp,includeScreen:includeScreen)
                guard let self, self.serial == ticket else { return }
                self.job = nil
                self.finish(.success(image))
            } catch {
                guard let self, self.serial == ticket else { return }
                self.job = nil
                self.finish(.failure(error))
            }
        }
        // A disconnected display must not hold up an already stopped take.
        DispatchQueue.main.asyncAfter(deadline:.now()+6) { [weak self] in
            guard let self, self.serial == ticket, self.saving else { return }
            self.cancel()
            self.finish(.failure(messageError("The drawing timed out. Your dictation is still available.")))
        }
    }
}

final class PictureButton: NSImageView, NSDraggingSource {
    var photo: Drawing?
    var copied: ()->Void = {}
    private var dragged = false
    override func mouseDown(with event:NSEvent) { dragged = false }
    override func mouseUp(with event:NSEvent) {
        guard !dragged else { return }
        photo?.copy()
        copied()
    }
    override func mouseDragged(with event:NSEvent) {
        guard !dragged, let image else { return }
        dragged = true
        let item = NSDraggingItem(pasteboardWriter:image)
        item.setDraggingFrame(bounds,contents:image)
        beginDraggingSession(with:[item],event:event,source:self)
    }
    func draggingSession(_ session:NSDraggingSession,sourceOperationMaskFor context:NSDraggingContext)->NSDragOperation { .copy }
}

// Anchor to a real word boundary only when the spoken word can be matched in
// order. If a rewrite removed that anchor, put the picture after the text.
enum RichTranscript {
    static func render(_ text:String, drawings:[Drawing], words:[Fields], width:CGFloat) -> NSAttributedString {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 5
        let result = NSMutableAttributedString(string:text,attributes:[
            .font:NSFont.systemFont(ofSize:17),.foregroundColor:NSColor.labelColor,.paragraphStyle:style])
        let source = text as NSString
        var position = 0
        var anchors = [(Int,Int)]()
        for word in words {
            let token = word.str("text").trimmingCharacters(in:.whitespacesAndNewlines.union(.punctuationCharacters))
            guard !token.isEmpty, word["endMs"] is NSNumber else { continue }
            let found = source.range(of:token,options:[.caseInsensitive,.diacriticInsensitive],
                                     range:NSRange(location:position,length:min(256,source.length-position)))
            if found.location == NSNotFound { continue }
            position = NSMaxRange(found)
            anchors.append((word.number("endMs"),position))
        }
        for item in drawings.reversed() {
            guard let image = item.image else { continue }
            let anchor = anchors.last(where:{ $0.0 <= item.offsetMs })
            var index = anchor?.1 ?? source.length
            while index < source.length && ".,!?;:".contains(source.substring(with:NSRange(location:index,length:1))) { index += 1 }
            let file = FileWrapper(regularFileWithContents:item.jpeg)
            file.preferredFilename = "drawing-\(item.offsetMs).jpg"
            let attachment = NSTextAttachment(fileWrapper:file)
            let size = image.size
            let factor = min(1,min(min(540,max(180,width-34))/max(1,size.width),300/max(1,size.height)))
            attachment.image = image
            attachment.bounds = CGRect(x:0,y:0,width:size.width*factor,height:size.height*factor)
            let block = NSMutableAttributedString(string:"\n")
            block.append(NSAttributedString(attachment:attachment))
            block.append(NSAttributedString(string:"\n"))
            result.insert(block,at:index)
        }
        return result
    }
    static func copy(_ rich:NSAttributedString, plain:String) {
        let board = NSPasteboard.general
        board.clearContents()
        board.declareTypes([.string,.rtfd,.html],owner:nil)
        board.setString(plain,forType:.string)
        let range = NSRange(location:0,length:rich.length)
        if let rtfd = try? rich.data(from:range,documentAttributes:[.documentType:NSAttributedString.DocumentType.rtfd]) {
            board.setData(rtfd,forType:.rtfd)
        }
        var html = "<html><body style=\"white-space:pre-wrap\">"
        rich.enumerateAttributes(in:range) { attributes,part,_ in
            if let photo = attributes[.attachment] as? NSTextAttachment,
               let data = photo.fileWrapper?.regularFileContents {
                html += "<img alt=\"Drawing\" src=\"data:image/jpeg;base64," + data.base64EncodedString() + "\">"
            } else {
                html += (rich.string as NSString).substring(with:part).replacingOccurrences(of:"&",with:"&amp;")
                    .replacingOccurrences(of:"<",with:"&lt;").replacingOccurrences(of:">",with:"&gt;")
            }
        }
        board.setString(html+"</body></html>",forType:.html)
    }
}
