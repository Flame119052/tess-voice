import AppKit

// Settings is the only place where we learn a shortcut. Never read or save
// typed text. The service supplies the virtual-key names its parser accepts.
struct ShortcutCapture {
    enum Result:Equatable {
        case pending(String), picked(String), invalid(String), cancelled, ignored
    }
    private static let order:[(UInt,String)] = [(1<<18,"Control"),(1<<19,"Alt"),(1<<17,"Shift"),(1<<20,"Command"),(1<<23,"Fn")]
    private static let sides:[Int:(UInt,String)] = [
        54:(1<<20,"RightCommand"), 55:(1<<20,"LeftCommand"),
        56:(1<<17,"LeftShift"), 60:(1<<17,"RightShift"),
        58:(1<<19,"LeftAlt"), 61:(1<<19,"RightAlt"),
        59:(1<<18,"LeftControl"), 62:(1<<18,"RightControl"), 63:(1<<23,"Fn")
    ]
    private let names:[String:String]
    private var candidate:String?
    private var waitingForRelease = false
    init(_ names:[String:String]) { self.names = names }

    private static func joined(_ flags:UInt, _ key:String) -> String {
        let prefix = order.compactMap { flags & $0.0 != 0 ? $0.1 : nil }
        return (prefix + [key]).joined(separator:"+")
    }
    static func display(_ value:String,names:[String:String] = [:]) -> String {
        let symbols = ["ctrl":"⌃","control":"⌃","shift":"⇧","alt":"⌥","opt":"⌥","option":"⌥",
                       "command":"⌘","cmd":"⌘","commandorcontrol":"⌘","cmdorctrl":"⌘","super":"⌘","meta":"⌘",
                       "fn":"fn","globe":"fn","tab":"⇥","return":"↩","enter":"↩","backspace":"⌫","delete":"⌦",
                       "left":"←","right":"→","up":"↑","down":"↓","home":"↖","end":"↘","pageup":"⇞","pagedown":"⇟"]
        return value.split(separator:"+").map { part in
            let key = part.lowercased().replacingOccurrences(of:" ",with:"")
            if let symbol = symbols[key] { return symbol }
            if key.count == 1, let code = names.first(where:{ $0.value.lowercased() == key })?.key,
               let number = UInt32(code), let name = TVKeyLegend(number), name.count == 1,
               !name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
                return name.uppercased()
            }
            for side in ["right","left"] where key.hasPrefix(side) {
                if let symbol = symbols[String(key.dropFirst(side.count))] { return side.capitalized+" "+symbol }
            }
            return key.capitalized
        }.joined(separator:" ")
    }
    mutating func key(_ code:Int, flags:UInt, modifier:Bool, repeating:Bool = false) -> Result {
        if repeating { return .ignored }
        if code == 53 { return .cancelled }
        let held = flags & 0x9e0000
        if modifier {
            guard let (bit, side) = Self.sides[code] else { return .ignored }
            if waitingForRelease {
                if held == 0 { waitingForRelease = false }
                return .ignored
            }
            if held & bit != 0 {
                let name = Self.joined(held & ~bit, side)
                candidate = name
                return .pending(name)
            }
            guard let name = candidate else { return .ignored }
            candidate = nil
            return .picked(name)
        }
        candidate = nil
        waitingForRelease = held != 0
        if held == 0 && (code == 51 || code == 117) { return .picked("") }
        guard let key = names[String(code)] else { return .invalid("Try another key or a modifier such as Right Option.") }
        let isFunction = key.first == "F" && Int(key.dropFirst()) != nil
        // macOS adds SecondaryFn for arrows, navigation and standard F keys.
        let mask = isFunction || (115...126).contains(code) ? held & ~(1<<23) : held
        guard isFunction || (mask & ~(1<<17)) != 0 else {
            return .invalid("Add ⌘, ⌥ or ⌃ so ordinary typing stays available.")
        }
        return .picked(Self.joined(mask,key))
    }
}

// A panel-local event monitor runs ahead of menu key equivalents. Dismissal,
// changing pages, clicking away and switching apps all restore the old binding.
@MainActor final class ShortcutRecorder {
    let button = Push("","keyboard",hint:"Click, then press a shortcut").sized(38)
    private var monitor:Any?
    private var capture:ShortcutCapture
    private var original:String
    private let names:[String:String]
    var listening:Bool { monitor != nil }
    var suspend:()->Void = {}
    var result:(String?)->Void = { _ in }
    var status:(String,Bool)->Void = { _,_ in }
    init(value:String,names:[String:String]) {
        self.names = names
        original = value
        capture = ShortcutCapture(names)
        show(value)
        button.invoke = { [weak self] in
            guard let self else { return }
            if self.listening { self.finish(nil) } else { self.begin() }
        }
    }
    private func show(_ value:String) {
        let text = ShortcutCapture.display(value,names:names)
        button.title = text.isEmpty ? "Set shortcut" : text
        button.describe(value.isEmpty ? "Press to set a shortcut" : "Change dictation shortcut, currently "+text)
        button.tone = .quiet
    }
    func update(_ value:String) {
        original = value
        if !listening { show(value) }
    }
    func begin() {
        guard !listening, button.window?.isKeyWindow == true else { return }
        suspend()
        capture = ShortcutCapture(names)
        button.title = "Press keys…"
        button.tone = .primary
        button.describe("Listening for keys. Escape cancels.")
        status("Press your shortcut now. Escape cancels.",false)
        monitor = NSEvent.addLocalMonitorForEvents(matching:[.keyDown,.flagsChanged,.leftMouseDown,.rightMouseDown,.otherMouseDown]) { [weak self] event in
            guard let self else { return event }
            guard let window = self.button.window, window.isKeyWindow, NSApp.isActive,
                  event.window == nil || event.window === window else {
                self.finish(nil)
                return event
            }
            guard event.type == .keyDown || event.type == .flagsChanged else {
                let onButton = self.button.bounds.contains(self.button.convert(event.locationInWindow,from:nil))
                if !onButton { self.finish(nil) }
                return event
            }
            if let command = WindowCommand(event), command == .quit || command == .close {
                self.finish(nil)
                return event
            }
            switch self.capture.key(Int(event.keyCode),flags:event.modifierFlags.rawValue,
                                    modifier:event.type == .flagsChanged,repeating:event.type == .keyDown && event.isARepeat) {
            case .pending(let key):
                self.button.title = ShortcutCapture.display(key,names:self.names)
                self.status("Add a key, or release to use the modifier alone.",false)
            case .picked(let key): self.finish(key)
            case .invalid(let problem):
                self.button.title = "Try again"
                self.status(problem,true)
            case .cancelled: self.finish(nil)
            case .ignored: break
            }
            return nil
        }
        if monitor == nil { show(original); result(nil) }
    }
    func cancel() { if listening { finish(nil) } }
    private func finish(_ key:String?) {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        show(key ?? original)
        result(key)
    }
    deinit { if let monitor { NSEvent.removeMonitor(monitor) } }
}
