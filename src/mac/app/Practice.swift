import AppKit

@MainActor final class Practice: PanelController {
    private typealias Layout = PracticeLayout
    private enum Step { case intro, record, review, ready, result, test, comparison }
    private var step = Step.intro
    private var managing = false, busy = false, closing = false
    private var personal = Fields(), result = Fields(), comparison = Fields()
    private var target = "", contrast = "", heard = ""
    private var approvedIDs = [String]()
    private var pending:String?
    private var expires:DispatchWorkItem?
    private var approved:Int { personal.number("approved") }
    private var profile:Fields { personal.fields("profile") }
    private var profileModel:String {
        let id = profile.str("model")
        return app.system.rows("models").first { $0.str("id") == id }?.str("name") ?? id
    }
    private var lessons:[Fields] { personal.rows("lessons").filter { $0.str("stage") == "s1" } }
    private var available:Bool { !closing && !busy && app.live == nil }
    private var hasClips:Bool { approved > 0 || pending != nil }

    private let page = PageScroll()
    private let manage = Push("Manage…", "slider.horizontal.3").borderless()
    private let start = Push("Try “tess-1”", "arrow.right", primary:true).sized(40)
    private let focusWord = field("Name or short phrase").wide(368)
    private let recorder = PracticeRecorder()
    private weak var navigation:NSView?
    private let transcript = TextArea(size:18,bordered:true,placeholder:"Enter the words you said").tall(100)
    private let approve = Push("Approve clip", "checkmark", primary:true).sized(40)
    private let usePrompt = Push("Use prompt").borderless()
    private let corrected = field("Optional preferred output for offline training")
    private let from = field("Heard phrase")
    private let to = field("Preferred wording")
    private let saved = Choice()
    private let remove = Push("", "minus.circle", hint:"Remove this lesson").borderless()
    private let teach = Push("Teach wording",primary:true)

    init(_ owner:VoiceApp) {
        super.init(owner,"Teach my voice",728,610)
        page.fill(body)
        close.tone = .quiet
        actionBar.addArrangedSubview(manage)
        focusWord.setAccessibilityLabel("Name to practice")
        focusWord.font = .systemFont(ofSize:17)
        focusWord.alignment = .center
        focusWord.target = self
        focusWord.action = #selector(beginSet)
        focusWord.changed = { [weak self] in self?.updateStart() }
        start.invoke = { [weak self] in self?.beginSet() }
        manage.invoke = { [weak self] in
            guard let self, self.available else { return }
            self.managing.toggle()
            self.render()
        }
        recorder.control.invoke = { [weak self] in self?.toggle() }
        recorder.cancel.invoke = { [weak self] in self?.app.abort() }
        transcript.text.setAccessibilityLabel("What you said")
        transcript.changed = { [weak self] in self?.updateReview() }
        usePrompt.invoke = { [weak self] in self?.swapText() }
        approve.invoke = { [weak self] in self?.confirmClip() }
        saved.setAccessibilityLabel("Wording lesson")
        saved.choose = { [weak self] id in self?.selectWording(id) }
        remove.invoke = { [weak self] in self?.removeWording() }
        teach.invoke = { [weak self] in self?.wording() }
        // Each presentation starts without a recording. Refresh the saved
        // profile after a previous sheet's clearTraining request has run.
        receive(owner.system.fields("personal"))
        render()
        guard !owner.test else { return }
        owner.engine.send("personal") { [weak self] value,problem in
            guard let self, !self.closing else { return }
            if let problem { self.notice(problem,true); return }
            let data = object(value)
            let changed = self.profile.isEmpty != data.fields("profile").isEmpty
            self.receive(data)
            if changed && self.step == .intro && self.available { self.render() }
        }
    }

    private func receive(_ data:Fields) {
        if let source = data["contrast"] as? String { contrast = source }
        // Do not leak test text, review prompts or a failed attempt into
        // application state. Only the durable profile summary and lessons
        // belong outside this sheet.
        personal = data.filter { $0.key != "result" && $0.key != "contrast" }
        app.system["personal"] = personal.filter { $0.key == "profile" || $0.key == "lessons" }
        let items = lessons.map { ($0.str("id"),"\($0.str("before")) → \($0.str("after"))") }
        saved.replace([("","New lesson")]+items,saved.value)
    }

    private func button(_ title:String,_ symbol:String = "",primary:Bool = false,
                        _ run:@escaping (Practice)->Void) -> Push {
        let control = Push(title,symbol,primary:primary).sized(40)
        control.invoke = { [weak self] in
            guard let self, self.available else { return }
            run(self)
        }
        return control
    }

    private func show(_ next:Step) {
        if next != .comparison { comparison = [:] }
        step = next
        managing = false
        render()
    }

    private func render() {
        panel.makeFirstResponder(nil)
        notice("")
        heading.stringValue = managing ? "Manage practice" : "Teach my voice"
        manage.title = managing ? "Back" : "Manage…"
        manage.image = icon(managing ? "chevron.left" : "slider.horizontal.3")
        manage.isHidden = false
        close.title = "Done"
        navigation = nil
        let view:NSView
        if managing { view = management() }
        else {
            switch step {
            case .intro: view = welcome()
            case .record, .test: view = capture()
            case .review: view = reviewPage()
            case .ready: view = summary()
            case .result: view = report()
            case .comparison: view = checkResult()
            }
        }
        page.show(view)
        if !managing && step == .review {
            panel.makeFirstResponder(transcript.text)
            transcript.text.scrollRangeToVisible(transcript.text.selectedRange())
        }
    }

    private func welcome() -> NSView {
        updateStart()
        let title = Layout.heading("Which name does Tess get wrong?",
            "Read ten short lines, correct what Tess hears and see what changed.")
        let entry = stack([Layout.center(focusWord),
            Layout.note("Type the spelling you want, or try the example.",13)],true,8)
        let actions = profile.isEmpty ? Layout.center(start) :
            Layout.center(button("Test saved profile") { $0.show(.test) },start)
        let privacy = Layout.note("Practice stays on this Mac. Recordings disappear after training,\nwhen you close this window or after 30 minutes of inactivity.",12)
        return Layout.page(stack([Layout.center(VoiceMark()),title,entry,actions,privacy],true,22))
    }
    private var chosen:String {
        focusWord.stringValue.split(whereSeparator:{ $0.isWhitespace }).joined(separator:" ")
    }
    private func updateStart() {
        start.title = chosen.isEmpty ? "Try “tess-1”" : "Start practice"
    }
    @objc private func beginSet() {
        guard available, step == .intro, !managing else { return }
        let name = chosen.isEmpty ? "tess-1" : chosen
        guard name.utf16.count <= 120, name.split(separator:" ").count <= 8,
              name.range(of:#"^[\p{L}\p{M}\p{N}_.+#'’ -]+$"#,options:.regularExpression) != nil,
              name.rangeOfCharacter(from:.alphanumerics) != nil else {
            notice("Choose a short name of up to eight words. Leave out quotes and sentence punctuation.",true)
            return
        }
        target = name
        contrast = ""
        result = [:]
        show(.record)
    }

    // Repeat the immediate neighbours in two groups. Vary what comes
    // before them so that the user doesn't have to recite a single line.
    static func prompt(_ index:Int,_ target:String) -> String {
        if index == 8 { return "The next meeting starts at noon." }
        if index == 9 { return target.lowercased() == "tess-1" ? "This is test one." : "Please check the first line." }
        guard (0..<8).contains(index) else { return "Ready to Train & check." }
        let trimmed = target.trimmingCharacters(in:.whitespacesAndNewlines)
        let term = trimmed.isEmpty ? "tess-1" : String(trimmed.prefix(120))
        let technical = term.rangeOfCharacter(from:CharacterSet(charactersIn:"0123456789._-+#")) != nil
        let lead = technical ?
            ["Open","Please open","Now open","First open","Try to open","Update","Now update","We should update"] :
            ["Send this to","I spoke to","Please reply to","Pass this to","You can talk to","Ask for","Look for","This is for"]
        return "\(lead[index]) \(term)."
    }
    private var prompt:String {
        if approved == 9, !contrast.isEmpty, contrast.lowercased() != target.lowercased() {
            return "The note says \(contrast)."
        }
        return Self.prompt(personal.flag("whole") && approved < 8 ? 0 : approved,target)
    }
    private func progress(_ title:String,_ controls:[NSView] = []) -> NSView {
        let count = label(title,13,.semibold)
        count.setContentCompressionResistancePriority(.required,for:.horizontal)
        let line = stack([count,PracticeSteps(approved)],false,14)
        if !controls.isEmpty {
            let group = stack(controls,false,6)
            navigation = group
            line.addArrangedSubview(group)
        }
        return line
    }
    private func capture() -> NSView {
        recorder.set(nil)
        let test = step == .test
        let back = button("Back","chevron.left") { $0.exitCapture() }.borderless().sized(32)
        if test {
            navigation = back
            let overrideID = app.mode.str("modelId")
            let activeID = overrideID.isEmpty ? app.prefs.str("modelId") : overrideID
            if !activeID.isEmpty && activeID != profile.str("model") {
                let info = Layout.heading("This profile uses a different model",
                    "Choose \(profileModel) in Settings before testing this profile.")
                return Layout.page(stack([info,Layout.center(back)],true,24))
            }
            let first = profile.rows("pairs").first ?? [:]
            let term = first.str("after","the name")
            let intro = first.flag("whole") ?
                Layout.heading("Repeat the full phrase","Say “\(term)” again to test this profile.") :
                Layout.heading("Try a new sentence","Say “\(term)” with the same nearby words you practiced.")
            let detail = Layout.note("Compare with and without your profile. This test won’t train Tess or enter History.",12)
            return Layout.page(stack([intro,recorder,detail],true,20),top:row(back,spacer()))
        }
        var buttons:[NSView] = approved > 0 ?
            [button("Undo last","arrow.uturn.backward") { $0.undoLast() }.borderless().sized(32)] : [back]
        if approved >= 3 { buttons.append(button("Finish early") { $0.show(.ready) }.borderless().sized(32)) }
        let top = progress("Clip \(approved+1) of 10",buttons)
        let line = Layout.prompt(prompt,approved < 8 ? target : "")
        let directions:String
        if approved >= 8 { directions = "Read this line as written. It helps Tess learn when to leave words alone." }
        else if personal.flag("whole") { directions = "This model needs the entire phrase. Repeat the same line." }
        else { directions = "Read the line aloud or say your own sentence." }
        let script = stack([Layout.note(directions),line],true,12)
        return Layout.page(stack([script,recorder],true,20),top:top)
    }
    private func exitCapture() {
        show(result.isEmpty ? .intro : .result)
    }
    private func toggle() {
        if app.live?.training == true { app.stop(); return }
        guard available, !managing, step == .record || step == .test else { return }
        notice("")
        app.start(kind:"dictation",training:true)
    }
    func phase(_ text:String) {
        guard !closing, let take = app.live, take.training else { return }
        manage.isHidden = true
        navigation?.isHidden = true
        close.title = "Close"
        recorder.set(take)
    }
    func meter(_ level:Float) {
        guard !closing, let take = app.live, take.training, !take.stopping,
              panel.occlusionState.contains(.visible) else { return }
        recorder.update(level)
    }
    func cancelled(_ problem:String? = nil) {
        guard !closing else { return }
        render()
        notice(problem ?? "Recording discarded. You can try again.",problem != nil)
    }
    func review(_ entry:Fields) {
        guard !closing, !managing, step == .record || step == .test else { return }
        let id = entry.str("id")
        if step == .test {
            recorder.set(nil,checking:true)
            perform("checkVoice",["id":id]) { owner,data in
                owner.comparison = data
                owner.show(.comparison)
            }
            return
        }
        recorder.set(nil)
        pending = id
        heard = entry.str("raw")
        transcript.string = heard
        transcript.text.setSelectedRange(NSRange(location:(heard as NSString).length,length:0))
        renewExpiry()
        show(.review)
    }

    private func reviewPage() -> NSView {
        let top = progress("Review \(approved+1) of 10")
        let reference = stack([Layout.note("Prompt",13),Layout.prompt(prompt,approved < 8 ? target : "",size:22)],true,5)
        updateReview()
        let edit = stack([
            row(label("What you said",13,.semibold),spacer(),usePrompt),
            transcript,paragraph("Fix any misheard words. If you said something different, keep your actual words.",13)
        ],true,8)
        let actions = Layout.center(button("Record again","arrow.counterclockwise") { $0.retry() },approve)
        return Layout.page(stack([reference,edit,actions],true,22),top:top)
    }
    private func updateReview() {
        let original = transcript.string == heard
        usePrompt.isHidden = original && heard == prompt
        usePrompt.title = original ? "Use prompt" : "Restore original"
        usePrompt.toolTip = original ? "Use only if you read the prompt as written." : "Restore what Tess heard."
        approve.isEnabled = !transcript.string.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
    }
    private func swapText() {
        guard available else { return }
        transcript.string = transcript.string == heard ? prompt : heard
        transcript.text.setSelectedRange(NSRange(location:(transcript.string as NSString).length,length:0))
        updateReview()
        panel.makeFirstResponder(transcript.text)
    }
    private func clearPending() {
        pending = nil
        heard = ""
        transcript.string = ""
        corrected.stringValue = ""
    }
    private func retry() {
        guard let id = pending else { return }
        perform("discardClip",["id":id]) { owner,_ in
            owner.clearPending()
            owner.renewExpiry()
            owner.show(.record)
        }
    }
    private func undoLast() {
        guard let id = approvedIDs.last else { return }
        perform("discardClip",["id":id]) { owner,_ in
            owner.approvedIDs.removeLast()
            owner.renewExpiry()
            owner.show(.record)
        }
    }
    private func confirmClip() {
        guard let id = pending else { return }
        let data:Fields = ["id":id,"reviewed":transcript.string,"corrected":corrected.stringValue,"approved":true]
        perform("approve",data) { owner,_ in
            owner.approvedIDs.append(id)
            owner.clearPending()
            owner.renewExpiry()
            owner.show(owner.approved == 10 ? .ready : .record)
        }
    }

    private func summary() -> NSView {
        let n = personal.number("adjusted")
        let detail = n == 0 ? "You approved every line without changing the words." :
            "You corrected words in \(n) of \(approved) clips."
        let title = Layout.heading("Ready to check your clips",detail)
        let keep = profile.isEmpty ? "saves" : "replaces your existing profile with"
        let early = approved < 10
        let checks = early ? "The final two lines help catch changes to words that were right." :
            "Tess tests each recording using the others."
        let explanation = Layout.note("\(checks)\nIf results improve, Tess \(keep) a profile of corrections and sound patterns on this Mac.")
        let back = button(early ? "Keep recording" : "Undo last",early ? "chevron.left" : "arrow.uturn.backward") {
            if early { $0.show(.record) } else { $0.undoLast() }
        }
        let actions = Layout.center(back,button("Train & check","waveform",primary:true) { $0.learn() })
        let privacy = Layout.note("Training clears your clips. To save a copy first, choose Manage → Export approved.",12)
        return Layout.page(stack([title,explanation,actions,privacy],true,24),top:progress("\(approved) clips approved"))
    }
    private func learn() {
        guard approved >= 3, pending == nil else { return }
        let indicator = NSProgressIndicator()
        indicator.style = .spinning
        indicator.startAnimation(nil)
        let title = Layout.heading("Checking your recordings","Testing each clip against the others on this Mac.")
        page.show(Layout.page(stack([Layout.center(indicator),title],true,24)))
        perform("train",[:]) { owner,data in
            owner.result = data.fields("result")
            owner.clearSet()
            owner.show(.result)
        }
    }

    private func resultHeading() -> (String,String) {
        if result.flag("accepted") {
            let count = result.number("improved"), all = result.number("clips")
            let correct = result.number("correct")
            let kept = correct == 1 ? "One clip was already correct." : "\(correct) clips were already correct."
            return ("\(count) of \(all) clips improved",
                "Profile saved on this Mac. " + (correct == 0 ? "No clip got worse." : kept))
        }
        switch result.str("reason") {
        case "accurate":
            return ("No word errors to fix","Tess already matched the words you approved. Try a name you often have to correct.")
        case "case":
            return ("Only capitalization changed","Set your preferred spelling in Settings → Vocabulary. Voice practice checks words and ignores capitalization.")
        case "current":
            return ("Your profile already helps","The new profile couldn’t beat your saved one on these clips. Try a fresh sentence to see what changes.")
        case "previousBetter":
            let n = result.fields("prior").number("regressions")
            let loss = n == 1 ? "one clip" : "\(n) clips"
            return ("We kept your saved profile","The new profile made more mistakes on \(loss). Include both old and new names in your next set.")
        case "regression":
            return ("A correction went too far","A new correction would have changed words you approved. Try keeping a different word next to each meaning.")
        case "conflict":
            return ("Two corrections disagreed","Tess heard the same words for different spellings. Practice one spelling consistently across your clips.")
        case "confidence":
            return ("Tess kept a confident guess","The recognizer strongly preferred its original words. Try a longer phrase or add a specific spelling in Settings → Vocabulary.")
        case "context":
            return ("The nearby words varied","Keep the word just before the name the same. For example, end several lines with “open” and your project name.")
        case "whole":
            return ("Repeat the entire line","This model gives Tess no word timings. Record the same short line several times and correct it consistently.")
        case "timing":
            return ("The audio didn’t line up","Tess couldn’t match some word timings to your clips. Try shorter lines without long pauses.")
        case "sound":
            return ("The recordings sounded different","Try the same microphone and a steady distance. Repeat the name at your usual pace.")
        case "unsupported":
            return ("No short phrase to learn","Try correcting a short, misheard phrase. Use a wording lesson in Manage for changes to style.")
        case "oneOff":
            return ("No mistake repeated","Try one name Tess gets wrong often. Correct the same phrase in at least three recordings.")
        default:
            return ("No reliable improvement","Try the same phrase in at least three clips, including the word just before the name.")
        }
    }
    private func report() -> NSView {
        let (title,detail) = resultHeading()
        let success = result.flag("accepted")
        var parts:[NSView] = [Layout.heading(title,detail)]
        if success, let first = result.rows("pairs").first {
            let pair = "“\(first.str("before"))” → “\(first.str("after"))”"
            let evidence = Layout.note("\(pair)   ·   \(first.number("clips")) clips",16,Palette.voice)
            parts.append(evidence)
        }
        parts.append(Layout.scores(result.fields("metrics"),previous:result.fields("prior"),accepted:success))
        let saved = profile.isEmpty ? "No profile saved." : "Previous profile kept."
        let explanation = success ?
            (app.mode.flag("cleanup") ? "Applies to formatted dictation up to 20 seconds with \(profileModel)." :
             "Turn on formatting for dictation up to 20 seconds with \(profileModel).") : "\(saved) Practice recordings cleared."
        parts.append(Layout.note("Each clip was checked without training on it. New speech may differ.\n\(explanation)",13))
        let next = button(success ? "New practice" : "Try another set",primary:!success) { owner in
            owner.result = [:]
            if success { owner.focusWord.stringValue = "" }
            owner.show(.intro)
        }
        if profile.isEmpty { parts.append(Layout.center(next)) }
        else {
            parts.append(Layout.center(next,button("Test saved profile","mic.fill",primary:success) { $0.show(.test) }))
        }
        return Layout.page(stack(parts,true,18))
    }

    private func checkResult() -> NSView {
        let why:String
        switch comparison.str("reason") {
        case "changed": why = "Tess recognized the sound and wording you practiced."
        case "already": why = "The original transcript already has your spelling."
        case "model": why = "This profile belongs to a different speech model. Switch models in Settings first."
        case "context": why = "The nearby words didn’t match your examples. Try the same words before and after the name."
        case "confidence": why = "The speech model was confident in its original words."
        case "timing": why = "Tess couldn’t match the words to the recording. Try a shorter sentence."
        case "sound": why = "The sound or duration was different. Try your usual microphone and pace."
        case "code": why = "Tess leaves text containing inline code alone."
        default: why = "Tess didn’t hear a phrase this profile learned to correct."
        }
        let changed = comparison.str("reason") == "changed"
        let heading = Layout.heading(changed ? "Your profile made a change" : "No change this time",why)
        func line(_ title:String,_ text:String,_ accent:Bool) -> NSView {
            let words = paragraph(text,17)
            words.textColor = accent ? Palette.voice : .labelColor
            words.isSelectable = true
            return stack([label(title,12,.semibold,.secondaryLabelColor),words],true,5)
        }
        let card = Paper(Palette.paper,16,lifted:true)
        stack([line("Original",comparison.str("before"),false),divider(),
               line("With your profile",comparison.str("after"),changed)],true,14).fill(card,20,16)
        let caption = Layout.note("This compares speech recognition before formatting. The test recording has been cleared.",12)
        let actions = Layout.center(button("Back") { $0.exitCapture() },
                                     button("Test again","mic.fill",primary:true) { $0.show(.test) })
        return Layout.page(stack([heading,card,caption,actions],true,22))
    }

    // Only the active sheet owns a practice reply. Probe text must stay out
    // of the normal state path even if a future reply gains more metadata.
    private func perform(_ op:String,_ data:Fields,_ finish:@escaping (Practice,Fields)->Void) {
        guard available else { return }
        busy = true
        close.isEnabled = false
        manage.isEnabled = false
        transcript.text.isEditable = false
        app.engine.send(op,data) { [weak self] value,problem in
            guard let self, !self.closing else { return }
            self.busy = false
            self.close.isEnabled = true
            self.manage.isEnabled = true
            self.transcript.text.isEditable = true
            if let problem {
                if op == "checkVoice" || op == "train" { self.render() }
                self.notice(problem,true)
                return
            }
            let state = object(value)
            if op != "checkVoice", state["approved"] != nil { self.receive(state) }
            finish(self,state)
        }
    }
    private func renewExpiry() {
        expires?.cancel()
        expires = nil
        guard hasClips else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.closing else { return }
            self.clearSet()
            self.personal["approved"] = 0
            self.personal["adjusted"] = 0
            self.personal["whole"] = false
            // The engine independently clears expired audio. Do not send an
            // unscoped clear that could discard a recording just finishing.
            if self.available {
                self.show(.intro)
                self.notice("Practice expired after 30 minutes. The recordings were cleared.")
            }
        }
        expires = work
        DispatchQueue.main.asyncAfter(deadline:.now()+1800,execute:work)
    }
    private func clearSet() {
        expires?.cancel()
        expires = nil
        clearPending()
        contrast = ""
        target = ""
        approvedIDs = []
    }
    override func dismiss() {
        guard !closing, !busy else { return }
        if app.live?.training == true { app.abort() }
        if hasClips && !app.confirm("Discard your practice clips?",
            "Closing clears these recordings and any corrections you haven’t trained. Your saved profile and wording lessons stay on this Mac.",
            "Discard clips") { return }
        closing = true
        clearSet()
        app.engine.send("clearTraining")
        super.dismiss()
    }

    private func management() -> NSView {
        var groups = [NSView]()
        let export = button("Export approved…", "square.and.arrow.up") { $0.saveExamples() }.sized(32)
        export.isEnabled = approved > 0 || !lessons.isEmpty
        var clips:[NSView] = []
        if pending != nil {
            clips.append(padded(stack([label("This clip’s export text",13,.medium),corrected,
                paragraph("For offline training only. Approve this clip before you export.",12)],true,6)))
        }
        let count = approved == 1 ? "1 approved clip" : "\(approved) approved clips"
        clips.append(setting(count,"Export saves approved audio, transcripts and wording lessons in a folder you choose.",export))
        if hasClips {
            let discard = button("Clear clips…") { $0.discardSet() }.sized(32)
            clips.append(setting("Start over","Only clears recordings in this practice set.",discard))
        }
        if hasClips { groups.append(section("Current practice",clips)) }

        if !profile.isEmpty {
            let metrics = profile.fields("metrics")
            let before = metrics.number("baselineErrors"), after = metrics.number("adaptedErrors")
            let summary = "\(profile.number("clips")) practice clips · \(before) → \(after) word errors"
            var rows = [setting(summary,"Applies to formatted dictation up to 20 seconds with \(profileModel).")]
            for pair in profile.rows("pairs") {
                let example = paragraph("\(pair.str("before"))  →  \(pair.str("after"))",14)
                example.textColor = .labelColor
                rows.append(padded(example))
            }
            if !hasClips {
                let test = button("Test profile","mic.fill") { $0.show(.test) }.sized(32)
                let erase = button("Remove profile…") { $0.eraseVoice() }.sized(32)
                rows.append(padded(row(spacer(),erase,test)))
            }
            groups.append(section("Saved on this Mac",rows))
        }

        let pair = row(from,to,teach)
        from.widthAnchor.constraint(equalTo:to.widthAnchor).isActive = true
        controlsForLesson()
        let selector = row(saved,remove)
        groups.append(section("Wording lessons",[
            padded(stack([paragraph("Always replace a phrase after S1-mini formatting. Each saved pair also goes into your S2 export.",12),
                          selector,pair],true,10))
        ]))
        if !hasClips { groups.append(section("Offline training",clips)) }
        let reset = button("Reset…") { $0.forget() }.sized(32)
        reset.isEnabled = hasClips || !profile.isEmpty || !lessons.isEmpty
        groups.append(section("",[setting("Reset personalization","Erase the profile, current clips and all wording lessons. Exported files stay where you saved them.",reset)]))
        return stack(groups,true,24)
    }
    private func controlsForLesson() {
        let fresh = saved.value.isEmpty
        remove.isEnabled = !fresh
        from.isEnabled = fresh
        teach.title = fresh ? "Teach wording" : "Update wording"
    }
    private func selectWording(_ id:String) {
        let lesson = lessons.first { $0.str("id") == id }
        if id.isEmpty { saved.selectItem(at:0) }
        from.stringValue = lesson?.str("before") ?? ""
        to.stringValue = lesson?.str("after") ?? ""
        controlsForLesson()
    }
    private func wording() {
        perform("teach",["before":from.stringValue,"after":to.stringValue,"approved":true]) { owner,_ in
            owner.selectWording("")
            owner.render()
            owner.notice("Wording saved on this Mac.")
        }
    }
    private func removeWording() {
        let id = saved.value
        guard available, !id.isEmpty, app.confirm("Remove this wording lesson?",
            "This removes the S1 correction and its S2 export entry. Earlier exports stay unchanged.","Remove") else { return }
        perform("unteach",["id":id,"approved":true]) { owner,_ in
            owner.selectWording("")
            owner.render()
            owner.notice("Wording lesson removed.")
        }
    }
    private func saveExamples() {
        let dialog = NSOpenPanel()
        dialog.canChooseDirectories = true
        dialog.canChooseFiles = false
        dialog.canCreateDirectories = true
        dialog.prompt = "Export"
        dialog.message = "Save approved WAV clips, transcripts and wording lessons in a private folder. These files remain until you delete them."
        guard dialog.runModal() == .OK, let directory = dialog.url else { return }
        perform("exportTraining",["directory":directory.path,"approved":true]) { owner,_ in
            owner.notice("Exported approved examples.")
        }
    }
    private func discardSet() {
        guard app.confirm("Clear these practice clips?","This erases your current recordings. Your profile and wording lessons stay on this Mac.","Clear clips") else { return }
        perform("clearTraining",[:]) { owner,_ in
            owner.clearSet()
            owner.show(.intro)
            owner.notice("Practice recordings cleared.")
        }
    }
    private func eraseVoice() {
        guard !hasClips, app.confirm("Remove your voice profile?",
            "Tess will forget these sound patterns and corrections. Wording lessons and exported files stay unchanged.","Remove") else { return }
        perform("forgetVoice",[:]) { owner,_ in
            owner.result = [:]
            owner.focusWord.stringValue = ""
            owner.show(.intro)
            owner.notice("Voice profile removed.")
        }
    }
    private func forget() {
        guard app.confirm("Reset personalization?",
            "Erase the local profile, corrections and current recordings. Exported files stay where you saved them.","Reset") else { return }
        perform("forget",[:]) { owner,_ in
            owner.clearSet()
            owner.result = [:]
            owner.focusWord.stringValue = ""
            owner.selectWording("")
            owner.show(.intro)
            owner.notice("Profile, clips and wording lessons removed.")
        }
    }

    // Isolated installer checks only. These views use scripted text and
    // level readings without opening a device, changing the engine or
    // touching the user's library.
    func testStages(_ render:(String) throws -> Void) rethrows {
        guard app.test, !busy, app.live == nil, !hasClips, step == .intro else { return }
        let initial = personal
        defer {
            personal = initial
            clearSet()
            result = [:]
            comparison = [:]
            recorder.set(nil)
            show(.intro)
        }
        func layout() { panel.contentView?.layoutSubtreeIfNeeded() }
        target = "tess-1"
        personal["approved"] = 2
        personal["adjusted"] = 2
        show(.record)
        layout()
        try render("practice-record")

        let sample = Take("dictation",target:nil,file:nil,training:true,key:false,trigger:"hold")
        sample.phase = "Listening"
        sample.samples = 48_000
        manage.isHidden = true
        navigation?.isHidden = true
        close.title = "Close"
        recorder.set(sample)
        layout()
        for level in [0.26,0.5,0.8,0.91] { recorder.update(Float(level)) }
        try render("practice-live")

        recorder.set(nil)
        heard = "Now open test one."
        transcript.string = heard
        show(.review)
        layout()
        try render("practice-review")

        clearPending()
        personal["approved"] = 10
        personal["adjusted"] = 8
        show(.ready)
        layout()
        try render("practice-ready")

        let metrics:Fields = ["words":32,"baselineErrors":16,"adaptedErrors":0,
                             "identifiers":8,"baselineIdentifierErrors":8,"adaptedIdentifierErrors":0]
        let pairs:[Fields] = [["before":"test one","after":"tess-1","clips":8]]
        let savedProfile:Fields = ["clips":10,"model":nanoID,"heads":1,"metrics":metrics,"pairs":pairs]
        personal = ["approved":0,"profile":savedProfile]
        result = ["accepted":true,"clips":10,"improved":8,"correct":2,
                  "reason":"improved","metrics":metrics,"pairs":pairs]
        show(.result)
        layout()
        try render("practice-results")

        comparison = ["reason":"changed","before":"We can open test one.","after":"We can open tess-1."]
        show(.comparison)
        layout()
        try render("practice-check")

        personal = ["approved":0]
        result = ["accepted":false,"clips":10,"improved":0,"correct":10,
                  "reason":"accurate","metrics":["words":35,"baselineErrors":0,"adaptedErrors":0]]
        show(.result)
        layout()
        try render("practice-unchanged")
    }
}
