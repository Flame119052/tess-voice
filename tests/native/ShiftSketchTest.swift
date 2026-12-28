// Build alongside Engine.swift and Draw.swift on a Mac with a display.
// Never post input or take a screenshot. The synthetic drag starts and
// ends in one turn, before the app can draw the panel onscreen.
import AppKit

@main @MainActor struct ShiftSketchTest {
    static func main() async throws {
        _ = NSApplication.shared.setActivationPolicy(.accessory)
        guard let screen = NSScreen.screens.first else { throw messageError("No display for the pen test.") }
        let base = CGPoint(x:screen.frame.midX-80,y:screen.frame.midY-40)
        let pen = Pen()
        var replies = [Result<Drawing,Error>]()
        pen.clock = { 1234 }
        pen.finish = { replies.append($0) }
        func trace() throws {
            try pen.begin(shift:true,covering:[],pointer:base)
            precondition(pen.drawing && pen.usingShift)
            // Mouse movement before the first down must leave no marks.
            pen.trace(CGPoint(x:base.x-150,y:base.y+100),begin:false)
            for x in [CGFloat(0),CGFloat(100)] {
                pen.trace(CGPoint(x:base.x+x,y:base.y),begin:true)
                pen.trace(CGPoint(x:base.x+x,y:base.y+32),begin:false)
            }
        }
        try trace()
        pen.cancel()
        precondition(!pen.drawing && !pen.saving)
        try trace()
        pen.end()
        precondition(!pen.drawing && pen.saving)
        pen.cancel()
        try trace()
        pen.end()
        pen.end()
        for _ in 0..<100 where replies.isEmpty { try await Task.sleep(nanoseconds:10_000_000) }
        precondition(replies.count == 1 && !pen.saving)
        let result = try replies[0].get()
        guard result.offsetMs == 1234, let image = NSBitmapImageRep(data:result.jpeg) else {
            throw messageError("Missing or mistimed sketch")
        }
        let scale = screen.backingScaleFactor
        let expected = 149*scale
        guard abs(CGFloat(image.pixelsWide)-expected) <= 2 else { throw messageError("Unexpected width") }
        var groups = 0, inside = false
        for x in 0..<image.pixelsWide {
            let color = image.colorAt(x:x,y:image.pixelsHigh/2)?.usingColorSpace(.deviceRGB)
            let ink = (color?.greenComponent ?? 1) < 0.65
            if ink && !inside { groups += 1 }
            inside = ink
        }
        precondition(groups == 2)
        print("Shift sketch round trip passed. Two strokes, one image, no pointer trail or late result.")
    }
}
