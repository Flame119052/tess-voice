import AppKit

// The full sentence stays on screen while the microphone opens and closes.
// Only the sample-driven clock and meter change during a recording.
@MainActor final class PracticeRecorder: NSView {
    let control = Push("", "mic.fill", primary:true).disc(72)
    let cancel = Push("Cancel", "xmark", hint:"Cancel recording (Escape)").borderless()
    private let wave = VoiceMeter()
    private let status = label("", 15, .medium)
    private let help = label("", 13, .regular, .secondaryLabelColor)
    private let spinner = NSProgressIndicator()

    override init(frame:NSRect) {
        super.init(frame:frame)
        let lane = NSView().tall(132)
        wave.glow = true
        wave.resting = 0.58
        wave.fill(lane)
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.isDisplayedWhenStopped = false
        for item in [control, spinner] as [NSView] {
            item.translatesAutoresizingMaskIntoConstraints = false
            lane.addSubview(item)
            NSLayoutConstraint.activate([
                item.centerXAnchor.constraint(equalTo:lane.centerXAnchor),
                item.centerYAnchor.constraint(equalTo:lane.centerYAnchor)
            ])
        }
        status.alignment = .center
        help.alignment = .center
        let caption = NSView().tall(34)
        for item in [help, cancel] as [NSView] {
            item.translatesAutoresizingMaskIntoConstraints = false
            caption.addSubview(item)
            NSLayoutConstraint.activate([
                item.centerXAnchor.constraint(equalTo:caption.centerXAnchor),
                item.centerYAnchor.constraint(equalTo:caption.centerYAnchor)
            ])
        }
        stack([lane,status,caption],true,4).fill(self)
        set(nil)
    }
    required init?(coder:NSCoder) { fatalError() }

    func set(_ take:Take?, checking:Bool = false) {
        let working = take?.stopping == true || checking
        let live = take != nil
        let listening = live && !working && take?.phase == "Listening"
        if !listening { wave.clear() }
        wave.isHidden = working
        control.isHidden = working
        control.isEnabled = !working
        spinner.isHidden = !working
        if working { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
        control.tone = live ? .live : .primary
        control.image = icon(live ? "stop.fill" : "mic.fill",live ? 22 : 28)
        control.describe(live ? "Stop recording" : "Record clip")
        cancel.isHidden = !live
        help.isHidden = live || checking
        help.stringValue = "Speak naturally, then press Stop. Up to 20 seconds."
        status.textColor = listening ? Palette.live : .labelColor
        if checking { status.stringValue = "Checking this recording…" }
        else if working { status.stringValue = "Transcribing on this Mac…" }
        else if let take {
            status.stringValue = listening ?
                "Listening   \(duration(Double(take.samples)/16000)) / 0:20   ·   Press Stop when done" :
                "Starting microphone…"
        } else { status.stringValue = "Record" }
    }
    func update(_ level:Float) { wave.update(level) }
}

@MainActor final class PracticeSteps: NSView {
    private let approved:Int
    init(_ count:Int) {
        approved = count
        super.init(frame:.zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.progressIndicator)
        setAccessibilityLabel("Approved practice clips")
        setAccessibilityMinValue(NSNumber(value:0))
        setAccessibilityMaxValue(NSNumber(value:10))
        setAccessibilityValue(NSNumber(value:count))
        setContentHuggingPriority(.init(1),for:.horizontal)
    }
    required init?(coder:NSCoder) { fatalError() }
    override var intrinsicContentSize:NSSize { NSSize(width:NSView.noIntrinsicMetric,height:5) }
    override func draw(_ dirtyRect:NSRect) {
        let stride = (bounds.width+5)/10
        for index in 0..<10 {
            let ink = index < approved ? Palette.voice : Palette.shadeOver
            ink.setFill()
            let bar = NSRect(x:CGFloat(index)*stride,y:0,width:max(1,stride-5),height:5)
            NSBezierPath(roundedRect:bar,xRadius:2.5,yRadius:2.5).fill()
        }
    }
}

@MainActor enum PracticeLayout {
    // All pages can scroll, including a long spoken phrase or an accessibility
    // font. Center the short pages while keeping the progress line in place.
    static func page(_ content:NSView, top:NSView? = nil) -> NSView {
        let sheet = NSView()
        content.translatesAutoresizingMaskIntoConstraints = false
        sheet.addSubview(content)
        let height = sheet.heightAnchor.constraint(equalToConstant:442)
        height.priority = .init(1)
        NSLayoutConstraint.activate([
            height, sheet.heightAnchor.constraint(greaterThanOrEqualToConstant:442),
            content.leadingAnchor.constraint(equalTo:sheet.leadingAnchor,constant:12),
            content.trailingAnchor.constraint(equalTo:sheet.trailingAnchor,constant:-12),
            content.topAnchor.constraint(greaterThanOrEqualTo:sheet.topAnchor,constant:top == nil ? 8 : 56),
            content.bottomAnchor.constraint(lessThanOrEqualTo:sheet.bottomAnchor,constant:-8),
            content.centerYAnchor.constraint(equalTo:sheet.centerYAnchor,constant:top == nil ? 0 : 24)
        ])
        if let top {
            top.translatesAutoresizingMaskIntoConstraints = false
            sheet.addSubview(top)
            NSLayoutConstraint.activate([
                top.leadingAnchor.constraint(equalTo:sheet.leadingAnchor),
                top.trailingAnchor.constraint(equalTo:sheet.trailingAnchor),
                top.topAnchor.constraint(equalTo:sheet.topAnchor),
                top.heightAnchor.constraint(equalToConstant:36)
            ])
        }
        return sheet
    }
    static func center(_ items:NSView...) -> NSView {
        let left = spacer(), right = spacer()
        let row = stack([left]+items+[right],false,12)
        left.widthAnchor.constraint(equalTo:right.widthAnchor).isActive = true
        return row
    }
    static func note(_ text:String, _ size:CGFloat = 14, _ color:NSColor = .secondaryLabelColor) -> NSTextField {
        let v = paragraph(text,size)
        v.alignment = .center
        v.textColor = color
        v.preferredMaxLayoutWidth = 615
        v.setContentCompressionResistancePriority(.required,for:.vertical)
        return v
    }
    static func title(_ text:String, _ size:CGFloat = 26) -> NSTextField {
        let view = note(text,size,.labelColor)
        view.font = headline(size)
        return view
    }
    static func prompt(_ text:String, _ term:String, size:CGFloat = 29) -> NSTextField {
        let v = title(text,size)
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        style.lineBreakMode = .byWordWrapping
        let line = NSMutableAttributedString(string:text,attributes:[
            .paragraphStyle:style, .font:headline(size), .foregroundColor:NSColor.labelColor
        ])
        let range = (text as NSString).range(of:term,options:.backwards)
        if !term.isEmpty && range.location != NSNotFound {
            line.addAttribute(.foregroundColor,value:Palette.voice,range:range)
        }
        v.attributedStringValue = line
        return v
    }
    static func heading(_ title:String, _ detail:String) -> NSView {
        stack([self.title(title),note(detail)],true,8)
    }

    static func scores(_ metrics:Fields, previous:Fields, accepted:Bool) -> NSView {
        let table = Paper(Palette.paper,16,lifted:true)
        func number(_ string:String, _ header:Bool = false, _ improved:Bool = false) -> NSTextField {
            let cell = label(string,header ? 12 : 20,header ? .medium : .semibold,
                             header ? .secondaryLabelColor : improved ? Palette.voice : .labelColor)
            cell.alignment = .center
            return cell.wide(94)
        }
        let compare = !previous.isEmpty
        func metric(_ title:String,_ before:Int,_ after:Int,_ prior:Int) -> NSView {
            let name = label(title,14,.medium)
            var cells:[NSView] = [name,spacer(),number("\(before)")]
            if compare { cells.append(number("\(prior)",false,!accepted && prior < before)) }
            cells.append(number("\(after)",false,accepted && after < before))
            let line = stack(cells,false,8)
            line.setAccessibilityElement(true)
            line.setAccessibilityLabel(compare ? "\(title), original \(before), previous \(prior), proposed \(after)" :
                "\(title), before \(before), after \(after)")
            return line.tall(38)
        }
        let count = metrics.number("words")
        let n = metrics.number("identifiers")
        let coverage = n > 0 ? "\(count) words   ·   \(n) identifiers" : "\(count) words checked"
        let titles = compare ? ["Original","Previous","New"] : ["Before","After"]
        var columns:[NSView] = [label(coverage,12,.medium,.secondaryLabelColor),spacer()]
        for title in titles { columns.append(number(title,true)) }
        let top = stack(columns,false,8)
        var lines:[NSView] = [top.tall(24),metric("Word errors",metrics.number("baselineErrors"),
                                                 metrics.number("adaptedErrors"),previous.number("errors"))]
        let before = metrics.number("baselineIdentifierErrors"), after = metrics.number("adaptedIdentifierErrors")
        if n > 0 || before > 0 || after > 0 || previous.number("identifierErrors") > 0 {
            let exact = metric("Name or code errors",before,after,previous.number("identifierErrors"))
            exact.toolTip = "Exact spelling of identifiers such as tess-1. Missing and extra identifiers also count."
            lines += [divider(),exact]
        }
        stack(lines,true,2).fill(table,20,12)
        return table
    }
}
