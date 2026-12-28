import AppKit

extension VoiceApp {
    var perAppSettings:Bool { TVPerEditorAccessAvailable() }
    var offerModifierAccess:Bool {
        !bound && system.fields("shortcut").flag("modifierOnly") && !canMonitorModifiers && !canInsert
    }
    var needsKeyAccess:Bool {
        let key = system.fields("shortcut")
        return key.flag("modifierOnly") || key.number("modifiers") & 0x800000 != 0
    }
    var needsAccess:Bool {
        !perAppSettings && !canInsert && prefs.flag("autoPaste") && mode.flag("autoPaste")
    }
    var accessInstructions:String {
        perAppSettings ? "Choose which apps can receive text from Tess Voice." :
                         "Allow Tess Voice in Privacy & Security → Accessibility."
    }

    func enableAccess() {
        guard !test else { return }
        if !perAppSettings && !TVAccess(false) { _ = TVAccess(true) }
        let pane = perAppSettings ? "com.apple.settings.PrivacySecurity.extension" : "com.apple.preference.security"
        if let url = URL(string:"x-apple.systempreferences:\(pane)?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
        configure()
        updateHint()
    }

    func openInputSettings() {
        guard !test, let url = URL(string:"x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ListenEvent") else { return }
        NSWorkspace.shared.open(url)
    }

    // Keep a saved single-key shortcut until the user actually chooses a
    // standard chord. The window server registers this without an event tap.
    func useStandardShortcut() {
        guard !test, atRest, sheet == nil else { return }
        guard keys.configure(49,flags:1<<19,modifierOnly:false) else {
            configure()
            openShortcuts(record:true)
            return
        }
        engine.send("save",["patch":["shortcut":"Alt+Space"]]) { [weak self] value,problem in
            guard let self else { return }
            if let problem { self.configure(); self.report(problem) }
            else { self.apply(object(value)) }
        }
    }

    // A standard chord and an editable destination are independent. Changing
    // permission in System Settings or waking the laptop refreshes both.
    func bindGlobalShortcut() {
        guard ready, live == nil, !test else { return }
        let wasAllowed = canInsert
        canInsert = TVAllEditorsAccess()
        canMonitorModifiers = system.fields("shortcut").flag("modifierOnly") && CGPreflightListenEventAccess()
        if !wasAllowed && canInsert && !accessAction.isHidden {
            inform("Try dictating again in the editor you allowed.")
        }
        if editing || (sheet != nil && tool?.canBind != true) {
            keys.detach()
            bound = false
            return
        }
        let key = system.fields("shortcut")
        keys.drawingEnabled = prefs.flag("draw") && sheet == nil
        let code = key.isEmpty ? -1 : key.number("key")
        bound = keys.configure(Int32(code), flags:UInt32(key.number("modifiers")), modifierOnly:key.flag("modifierOnly"))
    }
    func listenForReturn() {
        let center = NSWorkspace.shared.notificationCenter
        // The user can go straight from System Settings back to an editor.
        // Rebind a modifier there without making them relaunch Tess Voice.
        observers.append(center.addObserver(forName:NSWorkspace.didActivateApplicationNotification,
            object:nil,queue:.main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.ready, !self.test else { return }
                if let take = self.live {
                    take.target?.checkActiveApplication()
                    return
                }
                guard self.canInsert != TVAllEditorsAccess() ||
                    (self.system.fields("shortcut").flag("modifierOnly") && self.canMonitorModifiers != CGPreflightListenEventAccess()) ||
                    (!self.bound && self.needsKeyAccess && (self.canInsert || self.canMonitorModifiers))
                else { return }
                self.configure()
                self.tool?.updateAccess()
                self.updateHint()
            }
        })
        for note in [NSWorkspace.didWakeNotification,NSWorkspace.sessionDidBecomeActiveNotification] {
            observers.append(center.addObserver(forName:note,object:nil,queue:.main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.configure()
                    self?.tool?.updateAccess()
                    self?.updateHint()
                }
            })
        }
    }
    func applicationDidResignActive(_ notification:Notification) {
        if tool != nil && !test { configure() }
    }
}
