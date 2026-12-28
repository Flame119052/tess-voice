import AppKit

// Accessory apps do not always own the menu bar. Resolve key equivalents
// locally, and only while a Tess window or its own sheet is receiving input.
enum WindowCommand:String {
    case quit = "q", close = "w", hide = "h", minimize = "m", settings = ","
    case find = "f", save = "s", dictation = "1", meetings = "2"
    case record = "r", fresh = "n", importFile = "o"
    case copy = "c", cut = "x", paste = "v", selectAll = "a", undo = "z"
    case redo, sidebar, escape

    init?(_ event:NSEvent) {
        guard event.type == .keyDown else { return nil }
        let flags = event.modifierFlags.intersection([.command,.shift,.control,.option])
        if event.keyCode == 53 && flags.isEmpty { self = .escape; return }
        guard flags.contains(.command), let key = event.charactersIgnoringModifiers?.lowercased(),
              key.count == 1 else { return nil }
        if flags == [.command,.shift] && key == "z" { self = .redo; return }
        if flags == [.command,.control] && key == "s" { self = .sidebar; return }
        guard flags == .command, let command = Self(rawValue:key) else { return nil }
        self = command
    }
    var editorAction:Selector? {
        switch self {
        case .cut: return NSSelectorFromString("cut:")
        case .copy: return NSSelectorFromString("copy:")
        case .paste: return NSSelectorFromString("paste:")
        case .undo: return NSSelectorFromString("undo:")
        case .redo: return NSSelectorFromString("redo:")
        case .selectAll: return NSSelectorFromString("selectAll:")
        default: return nil
        }
    }
}

extension VoiceApp {
    @objc func quitVoice() {
        if let tool { tool.finishSettings(quitting:true) { NSApp.terminate(nil) } }
        else { NSApp.terminate(nil) }
    }

    func handleWindowKey(_ event:NSEvent) -> Bool {
        guard let command = WindowCommand(event), NSApp.isActive,
              let window = NSApp.keyWindow,
              event.window == nil || event.window === window || event.window === window.sheetParent,
              NSApp.modalWindow == nil || NSApp.modalWindow === window,
              window === (sheet?.panel ?? main), window.attachedSheet == nil else { return false }
        if tool?.capturingShortcut == true && command != .quit && command != .close {
            return false // The recorder owns the next key, including Escape.
        }
        if command == .escape, let editor = window.firstResponder as? NSTextView,
           editor.hasMarkedText() { return false }
        if let selector = command.editorAction {
            return NSApp.sendAction(selector,to:nil,from:window)
        }
        if event.isARepeat { return true }
        switch command {
        case .quit: quitVoice()
        case .hide: NSApp.hide(nil)
        case .close:
            if let sheet { sheet.dismiss() } else { main.performClose(nil) }
        case .escape:
            if live != nil { shortcut("escape") }
            else if let tool { tool.escapeSettings() }
            else if let sheet { sheet.dismiss() }
            else if editing { edit(false) }
            else if !search.stringValue.isEmpty {
                search.stringValue = ""
                controlTextDidChange(Notification(name:NSControl.textDidChangeNotification,object:search))
            } else { main.performClose(nil) }
        case .find:
            if let tool { tool.findSetting() }
            else if sheet == nil { findFromMenu() }
            else { return false }
        case .save:
            if let tool { tool.saveSettings() }
            else if editing { persistEdit() }
            else { return false }
        case .settings:
            if let tool { tool.findSetting() } else { settings() }
        default:
            guard sheet == nil || tool != nil else { return false }
            let run = { [weak self] in
                guard let self else { return }
                switch command {
                case .dictation: self.openDictation()
                case .meetings: self.openMeetings()
                case .record: self.recordFromMenu()
                case .fresh: self.newFromMenu()
                case .importFile: self.importFromMenu()
                case .sidebar: self.toggleSidebar()
                case .minimize: self.main.performMiniaturize(nil)
                default: break
                }
            }
            if let tool { tool.finishSettings(run) } else { run() }
        }
        return true
    }
}
