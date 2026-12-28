import AppKit

// Reusable rows bound only to visible words, even for large dictionaries.
// Existing spellings remain intact until the edited entry is saved.
@MainActor final class WordEditor: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    let view = NSView()
    private let term = field("Tess Voice")
    private let aliases = field("test voice, tess voice")
    private let list = NSTableView()
    private let scroll = NSScrollView()
    private let add = Push("New word","plus")
    private let remove = Push("Remove","minus.circle").borderless()
    private let empty = paragraph("Saved spellings will appear here.",13)
    private let summary = label("",13,.semibold)
    private var words:[Fields]
    private var editing:Int?
    private var staged:[Fields]?
    private var modified = false
    private var programmatic = false
    private(set) var revision = 0
    var write:()->Bool = { false }
    var changed:(Bool)->Void = { _ in }
    var problem:(String)->Void = { _ in }

    init(words:[Fields]) {
        self.words = words
        super.init()
        term.setAccessibilityLabel("Preferred spelling")
        aliases.setAccessibilityLabel("Other ways the word is heard, separated by commas")
        for (index,title) in ["Spelling","Also heard as"].enumerated() {
            let column = NSTableColumn(identifier:.init(String(index)))
            column.title = title
            column.width = index == 0 ? 190 : 290
            column.minWidth = 110
            column.resizingMask = .autoresizingMask
            list.addTableColumn(column)
        }
        list.headerView = nil
        list.dataSource = self
        list.delegate = self
        list.rowHeight = 32
        list.style = .inset
        list.allowsEmptySelection = true
        list.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        list.backgroundColor = .clear
        list.setAccessibilityLabel("Vocabulary")
        scroll.documentView = list
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        let paper = Paper(Palette.paper,16)
        scroll.fill(paper,0,8)
        empty.alignment = .center
        empty.translatesAutoresizingMaskIntoConstraints = false
        paper.addSubview(empty)
        NSLayoutConstraint.activate([
            paper.heightAnchor.constraint(equalToConstant:180),
            empty.centerXAnchor.constraint(equalTo:paper.centerXAnchor),
            empty.centerYAnchor.constraint(equalTo:paper.centerYAnchor)
        ])
        term.changed = { [weak self] in self?.edited() }
        aliases.changed = { [weak self] in self?.edited() }
        for input in [term,aliases] {
            input.target = self
            input.action = #selector(submit)
            (input.cell as? NSTextFieldCell)?.sendsActionOnEndEditing = false
        }
        add.invoke = { [weak self] in self?.startNew() }
        remove.invoke = { [weak self] in self?.deleteWord() }
        let editor = section("",[
            setting("Write this","Use the exact spelling you want.",term.wide(234)),
            setting("Also heard as","Optional. Separate variations with commas.",aliases.wide(234))
        ])
        let library = stack([row(summary,spacer(),remove,add),paper],true,8)
        stack([paragraph("Give names and technical terms a consistent spelling.",13),editor,library],true,20).fill(view)
        stored(words)
    }
    private func edited() {
        guard !programmatic else { return }
        revision += 1
        modified = true
        add.isEnabled = false
        remove.isEnabled = false
        problem("")
        changed(true)
    }
    @objc private func submit() {
        if modified { _ = write() }
    }
    private func startNew() {
        guard !modified else { return }
        list.deselectAll(nil)
        load(nil)
        term.window?.makeFirstResponder(term)
    }
    private func deleteWord() {
        guard let editing, !modified, words.indices.contains(editing) else { return }
        var copy = words
        copy.remove(at:editing)
        staged = copy
        if !write() { staged = nil }
    }
    private func load(_ index:Int?) {
        programmatic = true
        defer { programmatic = false }
        editing = index
        let word:Fields = index.map { words[$0] } ?? [:]
        term.stringValue = word.str("term")
        aliases.stringValue = (word["aliases"] as? [String] ?? []).joined(separator:", ")
        remove.isHidden = index == nil
    }
    func validated() -> [Fields]? {
        if let staged { return staged }
        let wanted = term.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        let existing = editing.map { words[$0]["aliases"] as? [String] ?? [] } ?? []
        let names = aliases.stringValue == existing.joined(separator:", ") ? existing :
            aliases.stringValue.components(separatedBy:",").map { $0.trimmingCharacters(in:.whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard !wanted.isEmpty else { problem("Enter a preferred spelling first."); return nil }
        guard wanted.utf16.count <= 120 && names.allSatisfy({ $0.utf16.count <= 120 }) && names.count <= 100 else {
            problem("Use up to 120 characters per spelling and up to 100 variations.")
            return nil
        }
        var copy = words
        let value:Fields = ["term":wanted,"aliases":names]
        if let editing { copy[editing] = value }
        else {
            guard words.count < 5000 else { problem("You can save up to 5,000 spellings."); return nil }
            copy.insert(value,at:0)
        }
        return copy
    }
    func stored(_ saved:[Fields],revision savedRevision:Int? = nil) {
        let removed = staged != nil
        words = saved
        staged = nil
        summary.stringValue = words.count == 1 ? "1 spelling" : "\(words.count) spellings"
        empty.isHidden = !words.isEmpty
        if let savedRevision, savedRevision != revision {
            // A fast typist can edit during an asynchronous save. Carry their
            // changes forward, without inserting a second copy of a new row.
            editing = removed ? nil : (editing ?? 0)
            list.reloadData()
            return
        }
        modified = false
        add.isEnabled = true
        remove.isEnabled = true
        list.deselectAll(nil)
        list.reloadData()
        load(nil)
        changed(false)
    }
    func numberOfRows(in tableView:NSTableView) -> Int { words.count }
    func tableView(_ tableView:NSTableView,shouldSelectRow row:Int) -> Bool {
        if modified { problem("Save or revert your edits before choosing another word.") }
        return !modified
    }
    func tableViewSelectionDidChange(_ notification:Notification) {
        guard !modified else { return }
        load(words.indices.contains(list.selectedRow) ? list.selectedRow : nil)
    }
    func tableView(_ tableView:NSTableView,viewFor tableColumn:NSTableColumn?,row:Int) -> NSView? {
        guard let id = tableColumn?.identifier, words.indices.contains(row) else { return nil }
        let value = words[row]
        let cell = tableView.makeView(withIdentifier:id,owner:nil) as? NSTextField ?? label()
        cell.identifier = id
        cell.stringValue = id.rawValue == "0" ? value.str("term") : (value["aliases"] as? [String] ?? []).joined(separator:", ")
        cell.toolTip = cell.stringValue
        return cell
    }
}
