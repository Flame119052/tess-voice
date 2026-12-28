import AppKit

// Checks use a short-lived copy of the bundled Node runtime with no profile,
// microphone or editor access. The old host stays available through preparation.
@MainActor final class VoiceUpdates {
    unowned let app:VoiceApp
    let button = Push("Update","arrow.down.circle")
    private let defaults = UserDefaults.standard
    private var release:Fields = [:]
    private var staged:URL?
    private var timer:Timer?
    private var lastNotice = ""
    private var startup = true
    private var interaction = 0
    private var task:Process?
    private(set) var busy = false
    private(set) var status = ""
    var changed:(()->Void)?
    var current:String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""
        return initialChannel == "beta" ? version+" beta "+build : version
    }
    private lazy var initialChannel:String = {
        guard let url = Bundle.main.url(forResource:"update",withExtension:"json"),
              let data = try? Data(contentsOf:url), let meta = try? JSONSerialization.jsonObject(with:data)
        else { return "stable" }
        return object(meta).str("channel","stable")
    }()
    var channel:String {
        get {
            if let saved = defaults.string(forKey:"releaseChannel") { return saved }
            return initialChannel
        }
        set {
            guard !busy, channel != newValue else { return }
            discard()
            release = [:]
            defaults.set(newValue,forKey:"releaseChannel")
            check(manual:true)
        }
    }
    var quick:Bool {
        get { !defaults.bool(forKey:"manualUpdatesOnly") }
        set { defaults.set(!newValue,forKey:"manualUpdatesOnly") }
    }
    init(_ owner:VoiceApp) {
        app = owner
        button.isHidden = true
        button.invoke = { [weak self] in self?.install() }
    }
    func start() {
        guard !app.test else { return }
        DispatchQueue.main.asyncAfter(deadline:.now()+4) { [weak self] in self?.check(atLaunch:true) }
        let loop = Timer(timeInterval:6*60*60,repeats:true) { [weak self] _ in
            MainActor.assumeIsolated { self?.check() }
        }
        loop.tolerance = 600
        RunLoop.main.add(loop,forMode:.common)
        timer = loop
    }
    func interacted() { startup = false; interaction += 1 }
    private func discard() {
        if let staged { try? FileManager.default.removeItem(at:staged) }
        staged = nil
    }
    func stop() {
        timer?.invalidate()
        if let task, task.isRunning { task.terminate() }
        discard()
    }
    private var safe:Bool {
        app.atRest && app.sheet == nil && NSApp.modalWindow == nil &&
        app.draftNotes.isEmpty && app.draftTitle.isEmpty &&
        (!app.meeting || app.hasEntry || (app.notes.string.isEmpty && app.titleField.stringValue.isEmpty))
    }
    private var launchIdle:Bool { startup && safe && !app.main.isVisible && quick }
    private func display(_ message:String) {
        status = message
        button.isHidden = release.isEmpty
        button.isEnabled = !busy
        button.title = busy ? "Preparing…" : staged == nil ? "Update to "+release.str("version") : "Restart to update"
        button.describe(message)
        changed?()
    }
    func check(atLaunch:Bool = false,manual:Bool = false) {
        guard !app.test, !busy, staged == nil, app.live == nil else { return }
        let wanted = channel
        busy = true
        display("Checking for updates…")
        run(["check",wanted],directory:nil) { [weak self] result in
            guard let self else { return }
            self.busy = false
            guard let result else {
                self.display("Couldn’t check for updates. Try again later.")
                return
            }
            self.release = result
            guard !result.isEmpty else { self.display(self.current+" · Up to date"); return }
            let name = result.str("version")
            self.display("Version "+name+" is available.")
            if atLaunch && self.launchIdle && result.flag("quick") &&
                self.defaults.string(forKey:"lastStartupAttempt") != result.str("sha256") {
                self.defaults.set(result.str("sha256"),forKey:"lastStartupAttempt")
                self.prepare(automatic:true)
            } else if (manual || self.lastNotice != name) && self.app.live == nil && !self.app.hud.showingNotice {
                self.lastNotice = name
                self.app.hud.notice("Tess Voice "+name+" is available.",update:{ [weak self] in
                    guard let self, self.release.str("version") == name else { return }
                    self.install()
                })
            }
        }
    }
    func install() {
        guard !busy, !release.isEmpty else { return }
        guard app.live == nil else { return }
        guard safe else {
            app.hud.notice("Finish your recording or edits and close Settings before updating.")
            return
        }
        if staged != nil { restart(); return }
        if !release.flag("quick") && !app.confirm("Update Tess Voice to "+release.str("version")+"?",
            "This version needs a full local build. It may download dependencies and take several minutes. You can keep using Tess Voice while it prepares.","Update") { return }
        prepare(automatic:false)
    }
    private func prepare(automatic:Bool) {
        let request = interaction
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("tess-voice-update-"+UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        } catch { display("Couldn’t create update folder."); return }
        busy = true
        display("Preparing update…")
        run(["prepare",channel,release.str("sha256"),Bundle.main.bundlePath],directory:dir) { [weak self] result in
            guard let self else { return }
            self.busy = false
            guard let result, result.str("sha256") == self.release.str("sha256") else {
                try? FileManager.default.removeItem(at:dir)
                self.release = [:]
                self.display("Update failed. Check again in Settings → General.")
                if self.app.live == nil { self.app.hud.notice(self.status) }
                return
            }
            self.staged = dir
            self.display("Ready to restart.")
            if automatic ? self.launchIdle : self.safe && request == self.interaction { self.restart() }
            else if self.app.live == nil { self.app.hud.notice("Update ready · Restart from the Tess Voice menu.") }
        }
    }
    private func run(_ arguments:[String],directory:URL?,done:@escaping (Fields?)->Void) {
        let root = Bundle.main.resourceURL!
        let child = Process(), pipe = Pipe()
        child.executableURL = root.deletingLastPathComponent().appendingPathComponent("Helpers/tess-engine")
        child.arguments = [root.appendingPathComponent("scripts/mac-update.mjs").path]+arguments
        child.currentDirectoryURL = directory ?? root
        child.qualityOfService = .utility
        child.standardInput = FileHandle.nullDevice
        child.standardOutput = pipe
        child.standardError = FileHandle.nullDevice
        child.environment = ProcessInfo.processInfo.environment.filter { ["HOME","USER","LOGNAME","TMPDIR","LANG","PATH"].contains($0.key) }
        task = child
        DispatchQueue.global(qos:.utility).async {
            let value:Fields?
            do {
                try child.run()
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                child.waitUntilExit()
                value = child.terminationStatus == 0 ? try JSONSerialization.jsonObject(with:data) as? Fields : nil
            } catch { value = nil }
            DispatchQueue.main.async { [weak self] in
                self?.task = nil
                done(value)
            }
        }
    }
    private func restart() {
        guard safe, let staged else { return }
        let helper = Process()
        helper.executableURL = URL(fileURLWithPath:"/bin/bash")
        helper.arguments = [staged.appendingPathComponent("Tess Voice/Resources/finish-update.sh").path,
                            Bundle.main.bundlePath,staged.path,String(getpid())]
        helper.currentDirectoryURL = staged
        helper.standardInput = FileHandle.nullDevice
        helper.standardOutput = FileHandle.nullDevice
        helper.standardError = FileHandle.nullDevice
        do {
            try helper.run()
            self.staged = nil
            app.ready = false
            app.keys.detach()
            NSApp.terminate(nil)
        } catch { display("Couldn’t restart. Try again.") }
    }
}
