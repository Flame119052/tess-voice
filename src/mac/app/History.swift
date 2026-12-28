import AppKit

enum HistoryItem {
    case day(String)
    case entry(Int)
}
@MainActor enum HistoryDates {
    static let day:DateFormatter = {
        let format = DateFormatter()
        format.dateStyle = .medium
        format.timeStyle = .none
        format.doesRelativeDateFormatting = true
        return format
    }()
    static let time:DateFormatter = {
        let format = DateFormatter()
        format.dateStyle = .none
        format.timeStyle = .short
        return format
    }()
    static let moment:DateFormatter = {
        let format = DateFormatter()
        format.dateStyle = .medium
        format.timeStyle = .short
        format.doesRelativeDateFormatting = true
        return format
    }()
    static func stamp(_ row:Fields) -> Date { Date(timeIntervalSince1970:row.decimal("created")/1000) }
    static func grouped(_ rows:[Fields]) -> [HistoryItem] {
        var items = [HistoryItem](), last = ""
        for (index,row) in rows.enumerated() {
            let name = day.string(from:stamp(row))
            if name != last { items.append(.day(name)); last = name }
            items.append(.entry(index))
        }
        return items
    }
}

final class HistoryRow: NSTableRowView {
    override var isEmphasized:Bool { get { false } set {} }
    override var interiorBackgroundStyle:NSView.BackgroundStyle { .normal }
    override func drawSelection(in dirtyRect:NSRect) {
        Palette.chosen.setFill()
        NSBezierPath(roundedRect:bounds.insetBy(dx:0,dy:1),xRadius:10,yRadius:10).fill()
    }
}
final class HistoryDay: NSTableCellView {
    private let name = label("",11,.semibold,.secondaryLabelColor)
    init() {
        super.init(frame:.zero)
        identifier = .init("day")
        name.translatesAutoresizingMaskIntoConstraints = false
        addSubview(name)
        NSLayoutConstraint.activate([
            name.leftAnchor.constraint(equalTo:leftAnchor,constant:10),
            name.rightAnchor.constraint(lessThanOrEqualTo:rightAnchor,constant:-10),
            name.bottomAnchor.constraint(equalTo:bottomAnchor,constant:-5)
        ])
    }
    required init?(coder:NSCoder) { fatalError() }
    func show(_ text:String) { name.stringValue = text }
}
final class HistoryCell: NSTableCellView {
    private let words = paragraph("",13)
    private let detail = label("",11,.regular,.secondaryLabelColor)
    private let drawn = TessVoice.imageView("pencil.tip",10,Palette.pen)
    init() {
        super.init(frame:.zero)
        identifier = .init("entry")
        words.font = .systemFont(ofSize:13,weight:.medium)
        words.textColor = .labelColor
        words.maximumNumberOfLines = 2
        // The sidebar has one width, so each row can measure itself once.
        words.preferredMaxLayoutWidth = 212
        words.cell?.truncatesLastVisibleLine = true
        detail.font = .monospacedDigitSystemFont(ofSize:11,weight:.regular)
        drawn.toolTip = "Includes drawings"
        let lines = stack([words,stack([detail,drawn,spacer()],false,5)],true,3)
        lines.translatesAutoresizingMaskIntoConstraints = false
        addSubview(lines)
        NSLayoutConstraint.activate([
            lines.leftAnchor.constraint(equalTo:leftAnchor,constant:10),
            lines.rightAnchor.constraint(equalTo:rightAnchor,constant:-10),
            lines.centerYAnchor.constraint(equalTo:centerYAnchor)
        ])
    }
    required init?(coder:NSCoder) { fatalError() }
    func show(_ row:Fields) {
        let title = row.str("title")
        let text = title.isEmpty ? row.str("text").replacingOccurrences(of:"\n",with:" ") : title
        words.stringValue = text.isEmpty ? "No words recognized" : text
        words.textColor = text.isEmpty ? .secondaryLabelColor : .labelColor
        let when = HistoryDates.time.string(from:HistoryDates.stamp(row))
        let app = row.str("app")
        // Where the words went says more than how long they took.
        detail.stringValue = when+"  ·  "+(app.isEmpty ? duration(row.decimal("duration")) : app)
        drawn.isHidden = row.number("illustrated") == 0
    }
}

extension VoiceApp: NSTableViewDataSource, NSTableViewDelegate, NSSearchFieldDelegate {
    func showRows(_ next:[Fields]) {
        rows = next
        items = HistoryDates.grouped(next)
        library.reloadData()
    }
    func select(entry id:String) {
        selecting = true
        defer { selecting = false }
        let match = items.firstIndex { item in
            if case .entry(let index) = item { return rows[index].str("id") == id }
            return false
        }
        if let match { library.selectRowIndexes(IndexSet(integer:match),byExtendingSelection:false) }
        else { library.deselectAll(nil) }
    }
    func numberOfRows(in tableView:NSTableView)->Int { items.count }
    func tableView(_ tableView:NSTableView,heightOfRow row:Int)->CGFloat {
        if items.indices.contains(row), case .day = items[row] { return 30 }
        return 64
    }
    func tableView(_ tableView:NSTableView,shouldSelectRow row:Int)->Bool {
        if items.indices.contains(row), case .entry = items[row] { return true }
        return false
    }
    func tableView(_ tableView:NSTableView,rowViewForRow row:Int)->NSTableRowView? { HistoryRow() }
    func tableView(_ tableView:NSTableView,viewFor tableColumn:NSTableColumn?,row:Int)->NSView? {
        guard items.indices.contains(row) else { return nil }
        switch items[row] {
        case .day(let name):
            let cell = tableView.makeView(withIdentifier:.init("day"),owner:nil) as? HistoryDay ?? HistoryDay()
            cell.show(name)
            return cell
        case .entry(let index):
            guard rows.indices.contains(index) else { return nil }
            let cell = tableView.makeView(withIdentifier:.init("entry"),owner:nil) as? HistoryCell ?? HistoryCell()
            cell.show(rows[index])
            return cell
        }
    }
    func tableViewSelectionDidChange(_ notification:Notification) {
        let chosen = library.selectedRow
        guard !selecting, atRest, items.indices.contains(chosen), case .entry(let index) = items[chosen],
              rows.indices.contains(index) else { return }
        loadEntry(rows[index].str("id"))
    }
    func page(_ delta:Int) {
        guard atRest else { return }
        offset = max(0,offset+delta)
        libraryPage()
    }
    func controlTextDidChange(_ obj:Notification) {
        guard obj.object as? NSSearchField === search else { return }
        queryWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.offset = 0; self?.libraryPage() }
        queryWork = work
        DispatchQueue.main.asyncAfter(deadline:.now()+0.18,execute:work)
    }
    func libraryPage() {
        pageVersion += 1
        let version = pageVersion
        engine.send("list",["meetings":meeting,"query":search.stringValue,"offset":offset]) { [weak self] result,problem in
            guard let self, version == self.pageVersion else { return }
            if let problem { self.report(problem); return }
            self.selecting = true
            self.showRows(result as? [Fields] ?? [])
            self.selecting = false
            self.select(entry:self.currentID)
            self.refreshSidebar()
        }
    }
}
