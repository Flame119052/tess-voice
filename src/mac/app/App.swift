import AppKit
import AVFoundation
import ServiceManagement

@main @MainActor final class VoiceApp: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
    static func main() {
        if CommandLine.arguments.contains("--check-insertion") {
            let result = TVCheckInsertion()
            if result != 0 { print("Insertion check exited with status \(result).") }
            exit(result)
        }
        if CommandLine.arguments.contains("--check-access") {
            // Run from the signed bundle, without opening a microphone, a
            // profile or an editor. The permission check never prompts.
            print("accessibility=\(TVAccess(false))")
            print("perEditorChecks=\(TVPerEditorAccessAvailable())")
            print("allEditors=\(TVAllEditorsAccess())")
            print("inputMonitoring=\(CGPreflightListenEventAccess())")
            if let i = CommandLine.arguments.firstIndex(of:"--editor-id"),
               i+1 < CommandLine.arguments.count {
                print("editor=\(TVEditorAccess(CommandLine.arguments[i+1],false))")
            }
            return
        }
        let app = NSApplication.shared
        let controller = VoiceApp()
        app.delegate = controller
        _ = app.setActivationPolicy(.accessory)
        withExtendedLifetime(controller) { app.run() }
    }

    let launchTime = ProcessInfo.processInfo.systemUptime
    let test = CommandLine.arguments.contains("--self-test")
    let engine = Engine(), mic = Microphone(), keys = TVKeys(), pen = Pen()
    let hud = RecorderHUD()
    lazy var updates = VoiceUpdates(self)
    var system:Fields = [:]
    var prefs:Fields { system.fields("preferences") }
    var mode:Fields { prefs.rows("modes").first { $0.str("id") == prefs.str("modeId") } ?? [:] }
    var ready = false, bound = false
    var shortcutGeneration = 0
    var canInsert = false, canMonitorModifiers = false
    var draftNotes = "", draftTitle = ""
    var lastTabMeeting = false
    var live: Take?
    var tray:NSStatusItem?
    let trayMark:NSImage? = {
        guard let url = Bundle.main.url(forResource:"trayTemplate",withExtension:"png"),
              let image = NSImage(contentsOf:url) else { return icon("waveform",17) }
        image.size = NSSize(width:18,height:18)
        image.isTemplate = true
        return image
    }()
    var menuBar = NSMenu()
    var observers = [NSObjectProtocol]()
    var escMonitor: Any?
    var sheet:PanelController?
    var training: Practice?
    var tool: PreferencesPanel?
    var audioPlayer: Playback?
    var activity: NSObjectProtocol?
    var finishedTest: (() -> Void)?
    let main = NSWindow(contentRect:.init(x:0,y:0,width:1140,height:760),
        styleMask:[.titled,.closable,.miniaturizable,.resizable,.fullSizeContentView],backing:.buffered,defer:false)

    let root = Backdrop()

    // Sidebar
    let sidebar = Surface(18), sidebarWidth:CGFloat = 252
    let sidebarButton = Push("","sidebar.leading",hint:"Show or hide the sidebar (⌃⌘S)").borderless().sized(28)
    let newEntry = Push("","square.and.pencil",hint:"Start fresh (⌘N)").borderless().sized(28)
    let tab = Segments("Workspace",["Dictation","Meetings"])
    var meeting:Bool { tab.selectedSegment == 1 }
    let search = SidebarSearch()
    let library = NSTableView()
    let libraryScroll = NSScrollView()
    let noHistory = paragraph("",12)
    let previousPage = Push("Newer","chevron.left").borderless().sized(28)
    let nextPage = Push("Older","chevron.right").borderless().sized(28)
    lazy var pager = stack([previousPage,spacer(),nextPage],false,0)
    let gear = Push("Settings","gearshape").borderless()
    let openFile = Push("Import","square.and.arrow.down",hint:"Transcribe an audio or video file (⌘O)").borderless()

    // Ready: one headline, one control on the string, one line of help
    let emptyHeading = label("Just speak.",42,.medium)
    let slot = NSView()
    let holdLabel = label("Hold",15,.regular,.secondaryLabelColor)
    let emptyKeys = KeyCaps()
    let tailLabel = label("",15,.regular,.secondaryLabelColor)
    lazy var shortcutLine = centered(stack([holdLabel,emptyKeys,tailLabel],false,8))
    let emptyText = paragraph("",15)
    let emptyLine = paragraph("",12)
    let quickSetup = Push("Set shortcut","keyboard").borderless()
    let standardShortcut = Push("Use ⌥ Space","keyboard",hint:"Use Option–Space as your shortcut").borderless()
    lazy var setupLine = centered(stack([quickSetup,standardShortcut],false,6))
    lazy var empty = stack([emptyHeading,slot,shortcutLine,emptyText,emptyLine,setupLine],true,6)
    let modes = Choice()
    let accessAction = Push("Allow…","accessibility",hint:"Open Accessibility settings").borderless()
    let includeMac = Push("Include Mac audio","speaker.wave.2").toggle()
    let options = Surface(.infinity)

    // Page
    let heading = label("",26,.semibold)
    let subtitle = label("",12,.regular,.secondaryLabelColor)
    lazy var titles = stack([heading,subtitle],true,3)
    let strip = DragStrip()
    let actions = Surface(.infinity)
    lazy var titleBesideActions = titles.rightAnchor.constraint(equalTo:actions.leftAnchor,constant:-16)
    lazy var titleAcrossPage = titles.rightAnchor.constraint(equalTo:strip.rightAnchor)
    let copyButton = Push("Copy","doc.on.doc").borderless()
    let editButton = Push("Edit").borderless()
    let raw = Push("Original").borderless()
    let more = Push("","ellipsis",hint:"Export, reformat or delete").borderless()
    let saveEdit = Push("Save changes","checkmark",primary:true)
    let dropEdit = Push("Discard").borderless()
    let editorContainer = FadingView()
    let liveText = TextArea(size:17,editable:false)
    let pictures = NSStackView()
    let undoInk = Push("Remove last","arrow.uturn.backward").borderless()
    let pictureInfo = label("Click to copy, or drag into another app.",11,.regular,.secondaryLabelColor)
    let pictureBar = Paper(Palette.paper,16,lifted:true)

    // Everything you type about a meeting lives on this one sheet.
    let notesCard = Paper(Palette.paper,18,lifted:true)
    let notesHeading = paragraph("Private notes. Kept out of both models.",11)
    let notes = TextArea(size:14,placeholder:"Decisions, names, follow-ups…")
    let titleField = field("Meeting title")
    let titleRule = divider()

    // The string, and the glass that holds the microphone. At rest it is a lens
    // in the middle of the window. With words on the page it becomes the transport.
    let wave = VoiceMeter()
    let console = Surface(.infinity)
    let record = Push("","mic.fill",primary:true,hint:"Record").disc(92)
    let cancel = Push("","xmark",hint:"Cancel this recording (Esc)").borderless().sized(34)
    let timer = label("0:00",15,.medium)
    let pause = Push("","pause.fill",hint:"Pause recording").borderless().sized(34)
    let pencil = Push("","camera.viewfinder",hint:"Annotate a screen crop. For a plain sketch, hold Shift and drag.").borderless().sized(34)
    let skip = Push("Use original",hint:"Skip formatting and use the original words").borderless().sized(34)
    lazy var leading = stack([cancel,timer],false,8)
    lazy var trailing = stack([pause,pencil,skip],false,4)
    let banner = Paper(.clear,14)
    let alarm = imageView("exclamationmark.triangle.fill",12,Palette.pen)
    let status = paragraph("Starting the local speech service…",12)
    let hint = paragraph("",12)

    // The desk is the free area between the sidebar and the notes sheet.
    let desk = NSLayoutGuide(), pageArea = NSLayoutGuide()
    lazy var sidebarEdge = sidebar.leftAnchor.constraint(equalTo:root.leftAnchor,constant:8)
    lazy var deskWide = desk.rightAnchor.constraint(equalTo:root.rightAnchor)
    lazy var deskSplit = desk.rightAnchor.constraint(equalTo:notesCard.leftAnchor)
    lazy var dockHigh = console.centerYAnchor.constraint(equalTo:slot.centerYAnchor)
    lazy var dockLow = console.centerYAnchor.constraint(equalTo:root.bottomAnchor,constant:-94)
    lazy var dockWidth = console.widthAnchor.constraint(equalToConstant:116)
    lazy var dockHeight = console.heightAnchor.constraint(equalToConstant:116)
    lazy var textAbove = editorContainer.bottomAnchor.constraint(equalTo:console.topAnchor,constant:-30)
    lazy var textBeneath = editorContainer.bottomAnchor.constraint(equalTo:root.bottomAnchor,constant:-50)
    var arranged = false, split = false
    enum Stage { case ready, live, review, editing }
    var stage = Stage.ready
    var rows = [Fields](), items = [HistoryItem](), entry = Fields(), words = [Fields]()
    var offset = 0, pageVersion = 0, entryVersion = 0
    var illustrated = [Drawing]()
    var transient = [String:[Drawing]](), savedIDs = Set<String>()
    var original = false, editing = false, selecting = false
    var queryWork: DispatchWorkItem?
    var currentID:String { entry.str("id") }
    var chosenText:String { entry.str(original ? "raw" : "text") }
    var hasEntry:Bool { !currentID.isEmpty }
    var atRest:Bool { live == nil && !editing && ready }

    func applicationDidFinishLaunching(_ notification:Notification) {
        if !test, let id = Bundle.main.bundleIdentifier,
           NSRunningApplication.runningApplications(withBundleIdentifier:id).contains(where:{ $0.processIdentifier != getpid() }) {
            NSApp.terminate(nil)
            return
        }
        let root = Bundle.main.resourceURL!
        let profile:URL
        if test {
            guard let index = CommandLine.arguments.firstIndex(of:"--self-test"),
                  CommandLine.arguments.indices.contains(index+1) else { exit(64) }
            profile = URL(fileURLWithPath:CommandLine.arguments[index+1],isDirectory:true)
            guard profile.lastPathComponent.hasPrefix("tess-test-"),
                  !FileManager.default.fileExists(atPath:profile.appendingPathComponent("library.sqlite").path)
            else { exit(65) }
        } else {
            profile = Engine.profile
        }
        // Spawn the engine on its serial writer. Loading the service overlaps
        // native layout, and building a window never waits for a disk scan.
        engine.onEvent = { [weak self] in self?.event($0) }
        engine.onError = { [weak self] message in
            self?.ready = false
            self?.keys.detach()
            self?.abort()
            self?.report(message)
        }
        engine.start(root:root,profile:profile,testing:test)
        engine.send("init") { [weak self] result,problem in
            guard let self else { return }
            if let problem { self.report(problem); return }
            self.ready = true
            self.apply(object(result))
            if self.test {
                print("AppKit and local service ready after \(Int((ProcessInfo.processInfo.systemUptime-self.launchTime)*1000)) ms")
                self.selfTest(profile:profile)
                return
            }
            self.libraryPage()
        }
        build()
        if !test {
            menus()
            listen()
            updates.start()
        }
    }

    func build() {
        main.isRestorable = false
        main.delegate = self
        main.minSize = NSSize(width:980,height:640)
        main.title = brandName
        main.isReleasedWhenClosed = false
        main.titlebarAppearsTransparent = true
        main.titleVisibility = .hidden
        main.backgroundColor = Palette.canvas
        main.isMovableByWindowBackground = true
        // An empty unified toolbar gives the window the system's current corner
        // and places its buttons inside the floating sidebar.
        let bar = NSToolbar(identifier:"tess-voice")
        bar.allowsUserCustomization = false
        bar.displayMode = .iconOnly
        main.toolbar = bar
        main.toolbarStyle = .unified
        main.titlebarSeparatorStyle = .none
        main.center()
        main.setFrameAutosaveName(test ? "" : "tess-voice.window.2")
        main.contentView = root
        let tools = stack([sidebarButton,newEntry],false,2)
        let shelf = NSView(frame:NSRect(x:0,y:0,width:72,height:52))
        tools.translatesAutoresizingMaskIntoConstraints = false
        shelf.addSubview(tools)
        NSLayoutConstraint.activate([
            tools.leftAnchor.constraint(equalTo:shelf.leftAnchor,constant:8),
            tools.centerYAnchor.constraint(equalTo:shelf.centerYAnchor)
        ])
        let accessory = NSTitlebarAccessoryViewController()
        accessory.view = shelf
        accessory.layoutAttribute = .leading
        main.addTitlebarAccessoryViewController(accessory)
        buildSidebar()
        buildPage()
        buildConsole()
        buildStage()
        connect()
        refresh()
    }
    // The toolbar only shapes the window, so it leaves with the title bar.
    func windowWillEnterFullScreen(_ notification:Notification) { main.toolbar?.isVisible = false }
    func windowDidExitFullScreen(_ notification:Notification) { main.toolbar?.isVisible = true }

    private func buildSidebar() {
        let item = NSTableColumn(identifier:.init("speech"))
        item.minWidth = 100
        item.resizingMask = .autoresizingMask
        library.addTableColumn(item)
        library.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        library.backgroundColor = .clear
        library.intercellSpacing = NSSize(width:0,height:2)
        library.style = .plain
        library.headerView = nil
        library.delegate = self
        library.dataSource = self
        library.allowsEmptySelection = true
        library.setAccessibilityLabel("Recording history")
        libraryScroll.documentView = library
        libraryScroll.drawsBackground = false
        libraryScroll.hasVerticalScroller = true
        libraryScroll.autohidesScrollers = true
        libraryScroll.setContentHuggingPriority(.init(1),for:.vertical)
        search.delegate = self
        noHistory.alignment = .center
        noHistory.translatesAutoresizingMaskIntoConstraints = false
        let list = NSView()
        libraryScroll.fill(list)
        list.addSubview(noHistory)
        let foot = stack([gear,spacer(),openFile],false,0)
        let nav = column(tab,searchWell(search),list,pager,updates.button,foot)
        nav.setCustomSpacing(6,after:list)
        nav.setCustomSpacing(2,after:pager)
        nav.translatesAutoresizingMaskIntoConstraints = false
        let side = sidebar.content
        side.addSubview(nav)
        NSLayoutConstraint.activate([
            nav.leftAnchor.constraint(equalTo:side.leftAnchor,constant:10),
            nav.rightAnchor.constraint(equalTo:side.rightAnchor,constant:-10),
            nav.topAnchor.constraint(equalTo:side.topAnchor,constant:50),
            nav.bottomAnchor.constraint(equalTo:side.bottomAnchor,constant:-8),
            noHistory.leftAnchor.constraint(equalTo:list.leftAnchor,constant:14),
            noHistory.rightAnchor.constraint(equalTo:list.rightAnchor,constant:-14),
            noHistory.topAnchor.constraint(equalTo:list.topAnchor,constant:40)
        ])
    }
    private func buildPage() {
        emptyHeading.font = headline(27,.semibold)
        for text in [emptyHeading,emptyText,emptyLine] { text.alignment = .center }
        slot.tall(144)
        empty.setCustomSpacing(8,after:emptyHeading)
        empty.setCustomSpacing(6,after:slot)
        // The menu is populated asynchronously. Reserve its space even on
        // the first frame, before AppKit can measure the current mode.
        stack([modes.wide(144),includeMac],false,4).fill(options.content,7,6)
        liveText.fill(editorContainer)

        heading.font = headline(23)
        titles.translatesAutoresizingMaskIntoConstraints = false
        strip.addSubview(titles)
        for button in [raw,editButton,copyButton,more] { button.contentTintColor = .labelColor }
        stack([dropEdit,saveEdit,raw,editButton,copyButton,more],false,2).fill(actions.content,5)

        pictures.orientation = .horizontal
        pictures.spacing = 6
        pictures.alignment = .centerY
        stack([pictures,pictureInfo,undoInk],false,10).fill(pictureBar,10,8)
        pictureBar.toggled = { [weak self] in self?.clearConsole() }

        titleField.isBordered = false
        titleField.drawsBackground = false
        titleField.focusRingType = .none
        titleField.font = headline(18)
        let lock = imageView("lock.fill",10,.secondaryLabelColor)
        // The first line only reads. Everything you click starts below the
        // height of the title bar.
        let leaf = stack([stack([lock,notesHeading],false,6),titleField,titleRule,notes],true,12)
        leaf.setCustomSpacing(18,after:leaf.arrangedSubviews[0])
        leaf.fill(notesCard,20,20)
    }
    private func buildConsole() {
        timer.font = .monospacedDigitSystemFont(ofSize:15,weight:.medium)
        timer.setContentCompressionResistancePriority(.required,for:.horizontal)
        timer.setContentHuggingPriority(.required,for:.horizontal)
        modes.setAccessibilityLabel("Formatting mode")
        includeMac.state = .off
        includeMac.toolTip = "Mix sound from all apps with your microphone for this meeting. Use headphones to avoid echo."
        let glass = console.content
        for view in [leading,trailing,record] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            glass.addSubview(view)
        }
        // At rest the lens is narrower than these groups, and they are empty.
        let first = leading.leftAnchor.constraint(equalTo:glass.leftAnchor,constant:16)
        let last = trailing.rightAnchor.constraint(equalTo:glass.rightAnchor,constant:-16)
        first.priority = .init(700)
        last.priority = .init(700)
        NSLayoutConstraint.activate([
            record.centerXAnchor.constraint(equalTo:glass.centerXAnchor),
            record.centerYAnchor.constraint(equalTo:glass.centerYAnchor),
            leading.centerYAnchor.constraint(equalTo:glass.centerYAnchor),
            trailing.centerYAnchor.constraint(equalTo:glass.centerYAnchor),
            first,last
        ])
        for text in [status,hint] {
            text.maximumNumberOfLines = 2
            text.preferredMaxLayoutWidth = 380
            text.cell?.truncatesLastVisibleLine = true
        }
        hint.alignment = .center
        alarm.isHidden = true
        banner.outlined = false
        accessAction.isHidden = true
        stack([alarm,status,accessAction],false,6).fill(banner,12,4)
    }
    // Back to front: the string, the words, the paper, then the glass.
    private func buildStage() {
        let handle = DragStrip()
        let lines = stack([centered(banner),centered(hint)],true,0)
        for view in [handle,wave,editorContainer,empty,strip,options,lines,pictureBar,notesCard,actions,console,sidebar] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            root.addSubview(view)
        }
        root.addLayoutGuide(desk)
        root.addLayoutGuide(pageArea)
        // Stay below 500, where AppKit keeps the window's own size. Anything
        // stronger would resize the window instead of the page.
        let pageWidth = pageArea.widthAnchor.constraint(equalTo:desk.widthAnchor,constant:-64)
        pageWidth.priority = .init(480)
        let notesWidth = notesCard.widthAnchor.constraint(equalTo:root.widthAnchor,multiplier:0.28)
        notesWidth.priority = .init(480)
        NSLayoutConstraint.activate([
            sidebarEdge,deskWide,dockHigh,dockWidth,dockHeight,textBeneath,pageWidth,notesWidth,
            sidebar.widthAnchor.constraint(equalToConstant:sidebarWidth),
            sidebar.topAnchor.constraint(equalTo:root.topAnchor,constant:8),
            sidebar.bottomAnchor.constraint(equalTo:root.bottomAnchor,constant:-8),
            desk.leftAnchor.constraint(equalTo:sidebar.rightAnchor),
            desk.topAnchor.constraint(equalTo:root.topAnchor),
            desk.bottomAnchor.constraint(equalTo:root.bottomAnchor),
            pageArea.centerXAnchor.constraint(equalTo:desk.centerXAnchor),
            pageArea.topAnchor.constraint(equalTo:root.topAnchor),
            pageArea.bottomAnchor.constraint(equalTo:root.bottomAnchor),
            pageArea.widthAnchor.constraint(lessThanOrEqualToConstant:680),
            pageArea.leftAnchor.constraint(greaterThanOrEqualTo:desk.leftAnchor,constant:20),

            handle.topAnchor.constraint(equalTo:root.topAnchor),
            handle.leftAnchor.constraint(equalTo:desk.leftAnchor),
            handle.rightAnchor.constraint(equalTo:root.rightAnchor),
            handle.heightAnchor.constraint(equalToConstant:52),
            // Keep the live meter independent of window resizing.
            wave.widthAnchor.constraint(equalToConstant:690),
            wave.heightAnchor.constraint(equalToConstant:152),
            wave.centerXAnchor.constraint(equalTo:console.centerXAnchor),
            wave.centerYAnchor.constraint(equalTo:console.centerYAnchor),
            console.centerXAnchor.constraint(equalTo:desk.centerXAnchor),

            empty.leftAnchor.constraint(equalTo:desk.leftAnchor,constant:24),
            empty.rightAnchor.constraint(equalTo:desk.rightAnchor,constant:-24),
            empty.centerYAnchor.constraint(equalTo:root.centerYAnchor,constant:-26),
            options.centerXAnchor.constraint(equalTo:desk.centerXAnchor),
            options.leftAnchor.constraint(greaterThanOrEqualTo:desk.leftAnchor,constant:16),
            options.bottomAnchor.constraint(equalTo:root.bottomAnchor,constant:-56),
            lines.leftAnchor.constraint(equalTo:desk.leftAnchor,constant:24),
            lines.rightAnchor.constraint(equalTo:desk.rightAnchor,constant:-24),
            lines.bottomAnchor.constraint(equalTo:root.bottomAnchor,constant:-12),

            strip.topAnchor.constraint(equalTo:root.topAnchor,constant:58),
            strip.leftAnchor.constraint(equalTo:pageArea.leftAnchor),
            strip.rightAnchor.constraint(equalTo:pageArea.rightAnchor),
            strip.heightAnchor.constraint(equalToConstant:52),
            titles.leftAnchor.constraint(equalTo:strip.leftAnchor),
            titles.centerYAnchor.constraint(equalTo:strip.centerYAnchor),
            titleAcrossPage,
            actions.rightAnchor.constraint(equalTo:pageArea.rightAnchor),
            actions.centerYAnchor.constraint(equalTo:strip.centerYAnchor),
            // The text column starts where the title does.
            editorContainer.topAnchor.constraint(equalTo:strip.bottomAnchor,constant:10),
            editorContainer.leftAnchor.constraint(equalTo:pageArea.leftAnchor,constant:-5),
            editorContainer.rightAnchor.constraint(equalTo:pageArea.rightAnchor,constant:5),
            pictureBar.centerXAnchor.constraint(equalTo:desk.centerXAnchor),
            pictureBar.widthAnchor.constraint(lessThanOrEqualTo:pageArea.widthAnchor),
            pictureBar.bottomAnchor.constraint(equalTo:console.topAnchor,constant:-14),

            notesCard.topAnchor.constraint(equalTo:root.topAnchor,constant:12),
            notesCard.rightAnchor.constraint(equalTo:root.rightAnchor,constant:-12),
            notesCard.bottomAnchor.constraint(equalTo:root.bottomAnchor,constant:-12),
            notesCard.widthAnchor.constraint(greaterThanOrEqualToConstant:280),
            notesCard.widthAnchor.constraint(lessThanOrEqualToConstant:400)
        ])
        arranged = true
        compose()
    }
    @objc func toggleSidebar() {
        let hiding = sidebarEdge.constant > 0
        sidebar.isHidden = false
        Motion.settle(root,{ sidebarEdge.constant = hiding ? -sidebarWidth : 8 },done:{ [weak self] in
            // Out of sight also means out of the keyboard's path.
            guard let self else { return }
            self.sidebar.isHidden = self.sidebarEdge.constant < 0
        })
    }
    private func connect() {
        quickSetup.invoke = { [weak self] in
            guard let self else { return }
            if self.offerModifierAccess { self.openInputSettings() }
            else if self.needsAccess { self.enableAccess() }
            else { self.openShortcuts(record:!self.bound) }
        }
        accessAction.invoke = { [weak self] in self?.enableAccess() }
        standardShortcut.invoke = { [weak self] in self?.useStandardShortcut() }
        emptyKeys.edit = { [weak self] in self?.openShortcuts(record:true) }
        record.invoke = { [weak self] in self?.toggle() }
        pencil.invoke = { [weak self] in self?.draw() }
        hud.draw.invoke = pencil.invoke
        sidebarButton.invoke = { [weak self] in self?.toggleSidebar() }
        pause.invoke = { [weak self] in self?.pauseRecording() }
        hud.pause.invoke = pause.invoke
        hud.close.invoke = { [weak self] in
            self?.live?.hudDismissed = true
            self?.hud.hide()
        }
        hud.stop.invoke = { [weak self] in
            guard let self else { return }
            if self.live?.cleaning == true { self.skip.invoke() }
            else { self.stop() }
        }
        cancel.invoke = { [weak self] in self?.abort() }
        hud.abort.invoke = cancel.invoke
        skip.invoke = { [weak self] in if let id = self?.live?.id { self?.engine.send("skip",["id":id]) } }
        undoInk.invoke = { [weak self] in self?.removeDrawing() }
        includeMac.invoke = { [weak self] in self?.audioChoiceChanged() }
        tab.choose = { [weak self] in self?.switchTab() }
        gear.invoke = { [weak self] in self?.settings() }
        openFile.invoke = { [weak self] in self?.importFile() }
        newEntry.invoke = { [weak self] in self?.startFresh() }
        copyButton.invoke = { [weak self] in self?.copyTranscript() }
        more.invoke = { [weak self] in self?.entryMenu() }
        raw.invoke = { [weak self] in self?.original.toggle(); self?.display() }
        editButton.invoke = { [weak self] in self?.edit(true) }
        saveEdit.invoke = { [weak self] in self?.persistEdit() }
        dropEdit.invoke = { [weak self] in self?.edit(false) }
        previousPage.invoke = { [weak self] in self?.page(-80) }
        nextPage.invoke = { [weak self] in self?.page(80) }
        modes.choose = { [weak self] id in self?.save(["modeId":id]) }
        notes.text.setAccessibilityLabel("Private meeting notes")
        liveText.text.setAccessibilityLabel("Transcript")
    }

    func listen() {
        keys.action = { [weak self] action in self?.receiveShortcut(action) }
        keys.stroke = { [weak self] point,begin in self?.trace(point,begin:begin) }
        listenForReturn()
        pen.clock = { [weak self] in (self?.live?.samples ?? 0) / 16 }
        pen.finish = { [weak self] result in self?.receivedDrawing(result) }
        escMonitor = NSEvent.addLocalMonitorForEvents(matching:[.keyDown,.flagsChanged]) { [weak self] key in
            guard let self else { return key }
            if key.type == .flagsChanged {
                if self.keys.canDraw && !self.keys.gesturesAvailable && [56,60].contains(key.keyCode) {
                    self.keys.shiftFlags(UInt32(truncatingIfNeeded:key.modifierFlags.rawValue))
                }
                return key
            }
            return self.handleWindowKey(key) ? nil : key
        }
        for event in [NSWorkspace.willSleepNotification,NSWorkspace.sessionDidResignActiveNotification] {
            observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName:event,object:nil,queue:.main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.shortcutGeneration += 1
                    self?.abort()
                    self?.keys.detach()
                    self?.engine.send("releaseIdle")
                }
            })
        }
    }
    func apply(_ value:Fields) {
        guard !value.isEmpty else { return }
        let previous = prefs
        system = value
        let theme = prefs.str("theme")
        if previous.str("theme") != theme {
            NSApp.appearance = theme == "auto" ? nil : NSAppearance(named:theme == "dark" ? .darkAqua : .aqua)
        }
        let list = prefs.rows("modes").map{ ($0.str("id"),$0.str("name")) }
        if previous.str("modeId") != prefs.str("modeId") ||
           !list.elementsEqual(previous.rows("modes").map { ($0.str("id"),$0.str("name")) },by: ==) {
            modes.replace(list,prefs.str("modeId"))
        }
        if !test {
            updateDock(windowOpen:main.isVisible)
            configure()
        }
        refresh()
    }
    func configure() {
        bindGlobalShortcut()
    }
    func save(_ changes:Fields, done:(()->Void)? = nil) {
        engine.send("save",["patch":changes]) { [weak self] result,problem in
            if let problem { self?.report(problem); return }
            self?.apply(object(result))
            done?()
        }
    }
    func report(_ problem:String) {
        if test { FileHandle.standardError.write(Data(("SELF_TEST_FAILED "+problem+"\n").utf8)); exit(1) }
        accessAction.isHidden = true
        alarm.isHidden = false
        hint.isHidden = true
        banner.fill = Palette.caution
        banner.outlined = true
        status.textColor = .labelColor
        status.stringValue = problem
        status.toolTip = problem
        if let sheet { sheet.notice(problem,true) }
        else if live == nil && !main.isKeyWindow && !hud.showingNotice { hud.notice(problem) }
    }
    func inform(_ text:String) {
        accessAction.isHidden = true
        alarm.isHidden = true
        banner.fill = .clear
        banner.outlined = false
        status.textColor = .secondaryLabelColor
        status.stringValue = text
        status.toolTip = text
    }
    private func updateDock(windowOpen:Bool) {
        let policy:NSApplication.ActivationPolicy = windowOpen && prefs.flag("dock") ? .regular : .accessory
        if NSApp.activationPolicy() != policy { _ = NSApp.setActivationPolicy(policy) }
    }
    @objc func show() {
        guard !test else { return }
        updates.interacted()
        updateDock(windowOpen:true)
        main.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
    }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool)->Bool { false }
    func applicationDidBecomeActive(_ notification:Notification) {
        if ready && !test && live == nil { configure(); tool?.updateAccess(); updateHint() }
    }
    func windowShouldClose(_ sender:NSWindow)->Bool {
        if editing { inform("Save or discard your changes before closing."); return false }
        // Closing the window must not expose words the user has hidden.
        // The menu bar still shows capture and offers Stop and Cancel.
        sender.orderOut(nil)
        updateDock(windowOpen:false)
        return false
    }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        if (live != nil || editing) && !test {
            let alert = NSAlert()
            alert.messageText = live != nil ? "Cancel the current recording and quit?" : "Discard your edits and quit?"
            alert.addButton(withTitle:"Keep working")
            alert.addButton(withTitle:"Quit")
            guard alert.runModal() == .alertSecondButtonReturn else { return .terminateCancel }
        }
        return .terminateNow
    }
    func applicationWillTerminate(_ notification:Notification) {
        updates.stop()
        pen.cancel()
        live?.target?.invalidate()
        mic.stop(discard:true)
        keys.detach()
        engine.close()
        if let escMonitor { NSEvent.removeMonitor(escMonitor) }
        observers.forEach { NSWorkspace.shared.notificationCenter.removeObserver($0) }
        if let activity { ProcessInfo.processInfo.endActivity(activity) }
    }
    func menus() {
        let app = NSMenu(), edit = NSMenu(title:"Edit")
        let root = NSMenuItem(), editItem = NSMenuItem()
        menuBar.addItem(root)
        root.submenu = app
        app.addItem(withTitle:"About Tess Voice",action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)),keyEquivalent:"")
        app.addItem(.separator())
        app.addItem(withTitle:"Settings…",action:#selector(settings),keyEquivalent:",").target = self
        app.addItem(.separator())
        app.addItem(withTitle:"Hide Tess Voice",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        app.addItem(withTitle:"Quit Tess Voice",action:#selector(quitVoice),keyEquivalent:"q").target = self
        menuBar.addItem(editItem)
        editItem.submenu = edit
        for (name,sel,key) in [("Undo","undo:","z"),("Redo","redo:","Z"),("Cut","cut:","x"),("Copy","copy:","c"),
                              ("Paste","paste:","v"),("Select All","selectAll:","a")] {
            edit.addItem(withTitle:name,action:NSSelectorFromString(sel),keyEquivalent:key)
        }
        let speechItem = NSMenuItem(), speech = NSMenu(title:"Speech")
        menuBar.addItem(speechItem)
        speechItem.submenu = speech
        for (name,action,key) in [("Dictation",#selector(openDictation),"1"),("Meeting recorder",#selector(openMeetings),"2"),
                                  ("Start or stop recording",#selector(recordFromMenu),"r"),("Start fresh",#selector(newFromMenu),"n"),
                                  ("Search transcripts",#selector(findFromMenu),"f"),("Import…",#selector(importFromMenu),"o")] {
            speech.addItem(withTitle:name,action:action,keyEquivalent:key).target = self
        }
        speech.insertItem(.separator(),at:2)
        speech.addItem(.separator())
        speech.addItem(withTitle:"Voice practice…",action:#selector(teachVoice),keyEquivalent:"").target = self
        let viewItem = NSMenuItem(), view = NSMenu(title:"View")
        menuBar.addItem(viewItem)
        viewItem.submenu = view
        let side = view.addItem(withTitle:"Show or Hide Sidebar",action:#selector(toggleSidebar),keyEquivalent:"s")
        side.keyEquivalentModifierMask = [.command,.control]
        side.target = self
        let windowItem = NSMenuItem()
        menuBar.addItem(windowItem)
        let windows = NSMenu(title:"Window")
        windowItem.submenu = windows
        windows.addItem(withTitle:"Minimize",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
        windows.addItem(withTitle:"Close",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        NSApp.mainMenu = menuBar
        let item = NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
        item.button?.image = trayMark
        item.button?.toolTip = brandName
        let popup = NSMenu()
        popup.delegate = self
        item.menu = popup
        tray = item
    }
    func menuNeedsUpdate(_ menu:NSMenu) {
        menu.removeAllItems()
        menu.addItem(withTitle:"Open Tess Voice",action:#selector(show),keyEquivalent:"").target = self
        if live == nil && !updates.button.isHidden {
            let item = menu.addItem(withTitle:updates.button.title,action:updates.busy ? nil : #selector(installUpdate),keyEquivalent:"")
            item.target = self
        }
        menu.addItem(.separator())
        if let take = live {
            if !hud.window.isVisible && !take.training && take.file == nil {
                menu.addItem(withTitle:"Show recorder",action:#selector(showRecorder),keyEquivalent:"").target = self
            }
            if !take.stopping { menu.addItem(withTitle:"Stop recording",action:#selector(stop),keyEquivalent:"").target = self }
            menu.addItem(withTitle:"Cancel",action:#selector(cancelFromMenu),keyEquivalent:"").target = self
        } else {
            menu.addItem(withTitle:"Dictation",action:#selector(startHere),keyEquivalent:"").target = self
            menu.addItem(withTitle:"Meeting recorder",action:#selector(meetingHere),keyEquivalent:"").target = self
            menu.addItem(withTitle:"Settings…",action:#selector(settings),keyEquivalent:"").target = self
            menu.addItem(withTitle:"Release idle models",action:#selector(releaseIdleModels),keyEquivalent:"").target = self
        }
        menu.addItem(.separator())
        menu.addItem(withTitle:"Quit Tess Voice",action:#selector(quitVoice),keyEquivalent:"q").target = self
    }
    @objc func openDictation() { visit(0) }
    @objc func installUpdate() { updates.install() }
    @objc func openMeetings() { visit(1) }
    @objc func showRecorder() {
        guard let take = live, !take.training, take.file == nil else { return }
        take.hudDismissed = false
        take.pinnedHUD = true
        let style = prefs.str("overlay")
        hud.show(style == "none" ? "mini" : style)
        hud.updatePreview(take.feedback.words)
    }
    private func visit(_ index:Int) {
        guard atRest && sheet == nil else { return }
        show()
        guard tab.selectedSegment != index else { return }
        tab.selectedSegment = index
        switchTab()
    }
    @objc func recordFromMenu() { if sheet == nil && record.isEnabled && !editing { show(); toggle() } }
    @objc func newFromMenu() { if atRest && sheet == nil { show(); startFresh() } }
    @objc func findFromMenu() {
        guard atRest && sheet == nil else { return }
        show()
        if sidebarEdge.constant < 0 { toggleSidebar() }
        main.makeFirstResponder(search)
    }
    @objc func importFromMenu() { importFile() }
    @objc func cancelFromMenu() { abort() }
    @objc func releaseIdleModels() { engine.send("releaseIdle"); inform("Released idle models.") }
    @objc func startHere() { guard atRest && sheet == nil else { return }; start(kind:"dictation",target:reserveEditor()) }
    @objc func meetingHere() { guard atRest && sheet == nil else { return }; visit(1); if hasEntry { fresh() }; start(kind:"meeting") }
}
