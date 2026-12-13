// Bot replies, rendered.
//
// `Markdown.blocks` does the splitting; this draws each block and hands the
// inline run to Foundation, which knows emphasis, code spans, strikethrough
// and links. SwiftUI makes the links tappable on its own, which is most of
// why this is worth doing at all — a reply full of sources was previously a
// wall of bracketed URLs.
//
// Only bot messages get this. The desktop makes the same split: what you
// typed is shown as you typed it, because markdown you did not intend is
// worse than markdown you did.
import SwiftUI
import UIKit
import CompanionCore

private struct OptionalIdentifier: ViewModifier {
    let identifier: String?

    func body(content: Content) -> some View {
        if let identifier {
            content.accessibilityIdentifier(identifier)
        } else {
            content
        }
    }
}

struct MarkdownText: View {
    private final class CachedInline: NSObject {
        let text: AttributedString
        init(_ text: AttributedString) { self.text = text }
    }
    private static let inlineCache: NSCache<NSString, CachedInline> = {
        let cache = NSCache<NSString, CachedInline>()
        cache.countLimit = 256
        cache.totalCostLimit = 524_288
        return cache
    }()
    /// The live reply's last block is different text on almost every update.
    /// It gets its own small cache so a redraw for some other reason is still
    /// a lookup, while its one-use prefixes never push settled messages out
    /// of `inlineCache`.
    private static let liveInlineCache: NSCache<NSString, CachedInline> = {
        let cache = NSCache<NSString, CachedInline>()
        cache.countLimit = 64
        cache.totalCostLimit = 131_072
        return cache
    }()

    private final class CachedWidths: NSObject {
        let widths: [CGFloat]
        init(_ widths: [CGFloat]) { self.widths = widths }
    }
    /// A table's column widths, measured once per table rather than once per
    /// cell per render. Bold Text changes what the system font measures, so
    /// it is part of the key.
    private final class TableKey: NSObject {
        let table: MarkdownTable
        let boldText: Bool
        init(_ table: MarkdownTable, boldText: Bool) {
            self.table = table
            self.boldText = boldText
        }
        override var hash: Int {
            var hasher = Hasher()
            hasher.combine(table)
            hasher.combine(boldText)
            return hasher.finalize()
        }
        override func isEqual(_ object: Any?) -> Bool {
            guard let other = object as? TableKey else { return false }
            return boldText == other.boldText && table == other.table
        }
    }
    private static let widthCache: NSCache<TableKey, CachedWidths> = {
        let cache = NSCache<TableKey, CachedWidths>()
        cache.countLimit = 64
        return cache
    }()
    /// Same split as the inline caches: a table that is still streaming is a
    /// new value on almost every update.
    private static let liveWidthCache: NSCache<TableKey, CachedWidths> = {
        let cache = NSCache<TableKey, CachedWidths>()
        cache.countLimit = 4
        return cache
    }()

    let source: String
    /// Draws a caret after the last block. The streaming bubble sets this so
    /// the live reply and the settled one are the same view with the same
    /// layout — a caret bolted on outside would put it on its own line the
    /// moment the reply ends in a list item.
    var caret: Bool = false
    /// Identifier for the first table's horizontal scroll view. Settled
    /// bubbles pass `message-<id>-scroll`. Streaming and file preview pass nil.
    var scrollIdentifier: String? = nil
    var openLink: ((URL) -> OpenURLAction.Result)?
    @State private var expandedTable: MarkdownTable?

    init(
        source: String,
        caret: Bool = false,
        scrollIdentifier: String? = nil,
        openLink: ((URL) -> OpenURLAction.Result)? = nil
    ) {
        self.source = source
        self.caret = caret
        self.scrollIdentifier = scrollIdentifier
        self.openLink = openLink
    }

    var body: some View {
        // The caret marks the live bubble, whose text grows every batch: its
        // settled blocks are parsed once and only the open tail again.
        let blocks = Markdown.blocks(source, streaming: caret)
        VStack(alignment: .leading, spacing: 8) {
            let firstTable = blocks.firstIndex { if case .table = $0 { return true }; return false }
            ForEach(Array(blocks.enumerated()), id: \.offset) { item in
                view(
                    for: item.element,
                    tail: caret && item.offset == blocks.count - 1,
                    scrollIdentifier: item.offset == firstTable ? scrollIdentifier : nil
                )
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            openLink?(url) ?? .systemAction(url)
        })
    }

    @ViewBuilder
    private func view(for block: MarkdownBlock, tail: Bool, scrollIdentifier: String?) -> some View {
        switch block {
        case let .paragraph(text):
            inline(text, tail: tail)
                .font(.system(size: ChatText.size))
                .fixedSize(horizontal: false, vertical: true)

        case let .heading(level, text):
            // Three sizes, not six. A chat bubble is not a document, and an
            // h4 that looks exactly like body text is a heading that failed.
            inline(text, tail: tail)
                .font(.system(size: level <= 1 ? 22 : level == 2 ? 20 : ChatText.size, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2)

        case let .bullet(indent, text):
            marker("•", indent: indent, text: text, tail: tail)

        case let .ordered(indent, number, text):
            marker("\(number).", indent: indent, text: text, tail: tail)

        case let .task(indent, number, checked, text):
            taskRow(indent: indent, number: number, checked: checked, text: text, tail: tail)

        case let .table(table):
            tableView(table, tail: tail, scrollIdentifier: scrollIdentifier)

        case let .quote(text):
            HStack(alignment: .top, spacing: 8) {
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(Color.secondary.opacity(0.4))
                    .frame(width: 3)
                inline(text, tail: tail)
                    .font(.system(size: ChatText.size))
                    .foregroundStyle(Color.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)

        case let .code(language, text):
            VStack(alignment: .leading, spacing: 4) {
                if let language, !language.isEmpty {
                    Text(language)
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundStyle(Color.secondary)
                }
                // Horizontal scroll rather than wrapping: wrapped code is
                // harder to read than code you have to push sideways, and
                // indentation is most of what a snippet is saying.
                ScrollView(.horizontal, showsIndicators: false) {
                    (Text(text) + caretText(tail))
                        .font(.system(size: 14, design: .monospaced))
                        .textSelection(.enabled)
                }
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color.secondary.opacity(0.14))
            )

        case .rule:
            Divider().padding(.vertical, 2)
        }
    }

    private func taskRow(indent: Int, number: Int?, checked: Bool, text: String, tail: Bool) -> some View {
        let state = String(localized: checked ? "completed" : "not completed")
        let attributed = attributedInline(text, live: tail)
        let words = String(attributed.characters)
        let label = words.isEmpty ? state : "\(state), \(words)"
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let number {
                Text("\(number).")
                    .font(.system(size: ChatText.size))
                    .foregroundStyle(Color.secondary)
                    .frame(minWidth: 16, alignment: .trailing)
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: checked ? "checkmark.square.fill" : "square")
                    .font(.system(size: ChatText.size))
                    .foregroundStyle(Color.secondary)
                inline(attributed, tail: tail).font(.system(size: ChatText.size))
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
        }
        .padding(.leading, CGFloat(indent) * 14)
        .fixedSize(horizontal: false, vertical: true)
    }

    /// `tail` is set on the live reply's last block: the caret goes after its
    /// last cell, and nothing measured from it is kept with settled tables.
    private func tableView(_ table: MarkdownTable, tail: Bool, scrollIdentifier: String?) -> some View {
        let natural = columnWidths(table, live: tail)
        return TableCard(
            widths: natural.map { min($0, Self.inlineCellCap) },
            rows: table.rows.count + 1,
            scrollIdentifier: scrollIdentifier,
            expand: tail ? nil : { expandedTable = table }
        ) { row, column, width in
            cell(table, row: row, column: column, width: width, tail: tail, identifier: scrollIdentifier)
        }
        .fullScreenCover(item: $expandedTable) { shown in
            ExpandedTable(table: shown) {
                TableCard(
                    widths: columnWidths(shown, live: false).map { min($0, Self.expandedCellCap) },
                    rows: shown.rows.count + 1, scrollIdentifier: nil, expand: nil, vertical: true
                ) { row, column, width in
                    cell(shown, row: row, column: column, width: width, tail: false, identifier: nil)
                        .textSelection(.enabled)
                }
            }
        }
    }

    private static let inlineCellCap: CGFloat = 180
    private static let expandedCellCap: CGFloat = 280
    private static let tableFontSize: CGFloat = 16

    @ViewBuilder
    private func cell(
        _ table: MarkdownTable, row: Int, column: Int, width: CGFloat, tail: Bool, identifier: String?
    ) -> some View {
        let values = row == 0 ? table.headers : table.rows[row - 1]
        let text = column < values.count ? values[column] : ""
        let isLast = row == table.rows.count && column == table.headers.count - 1
        // One inline render serves both the drawn words and the spoken ones.
        let attributed = attributedInline(text, live: tail)
        inline(attributed, tail: tail && isLast)
            .font(.system(size: Self.tableFontSize, weight: row == 0 ? .medium : .regular))
            .foregroundStyle(row == 0 ? Color.secondary : Color.primary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: width, alignment: frameAlignment(table.alignments[column]))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(String(attributed.characters))
            .modifier(OptionalIdentifier(identifier: identifier.map { "\($0)-cell-\(row)-\(column)" }))
    }

    private func frameAlignment(_ alignment: MarkdownTableAlignment) -> Alignment {
        switch alignment {
        case .leading: .leading
        case .trailing: .trailing
        case .center: .center
        }
    }

    private func columnWidths(_ table: MarkdownTable, live: Bool) -> [CGFloat] {
        let key = TableKey(table, boldText: UIAccessibility.isBoldTextEnabled)
        let cache = live ? Self.liveWidthCache : Self.widthCache
        if let cached = cache.object(forKey: key) { return cached.widths }
        let widths = measuredColumnWidths(table, live: live)
        cache.setObject(CachedWidths(widths), forKey: key)
        return widths
    }

    /// Column width is the widest single-line cell, before the cap that wraps it, measured on the words
    /// that are actually drawn. A code span is also measured in monospace,
    /// which is wider than the proportional font.
    private func measuredColumnWidths(_ table: MarkdownTable, live: Bool) -> [CGFloat] {
        let headerFont = UIFont.systemFont(ofSize: Self.tableFontSize, weight: .medium)
        let bodyFont = UIFont.systemFont(ofSize: Self.tableFontSize, weight: .regular)
        return table.headers.indices.map { index in
            var widest = textWidth(table.headers[index], font: headerFont, live: live)
            for row in table.rows where index < row.count {
                widest = max(widest, textWidth(row[index], font: bodyFont, live: live))
            }
            return max(widest + caretWidth, 24)
        }
    }

    private var caretWidth: CGFloat {
        textWidth("\u{2007}▍", font: UIFont.systemFont(ofSize: Self.tableFontSize), live: false)
    }

    private func textWidth(_ text: String, font: UIFont, live: Bool) -> CGFloat {
        let plain = String(attributedInline(text, live: live).characters)
        var width = ceil((plain as NSString).size(withAttributes: [.font: font]).width)
        if text.contains("`") {
            let mono = UIFont.monospacedSystemFont(ofSize: font.pointSize, weight: .regular)
            width = max(width, ceil((plain as NSString).size(withAttributes: [.font: mono]).width))
        }
        return width
    }

    private func marker(_ symbol: String, indent: Int, text: String, tail: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(symbol)
                .font(.system(size: ChatText.size))
                .foregroundStyle(Color.secondary)
                .frame(minWidth: 16, alignment: .trailing)
            inline(text, tail: tail).font(.system(size: ChatText.size))
        }
        .padding(.leading, CGFloat(indent) * 14)
        .fixedSize(horizontal: false, vertical: true)
    }

    /// Inline markdown via Foundation. `.inlineOnlyPreservingWhitespace`
    /// because the blocks are already split — asking for `.full` here would
    /// have it re-interpret list markers this has already consumed.
    ///
    /// Falling back to the raw string on a parse failure is the point: a
    /// half-typed link mid-stream should show as the characters the model has
    /// sent so far, not vanish until it closes the bracket.
    ///
    /// `tail` is only ever set on the live reply's last block, which is also
    /// the one block whose text is still changing.
    private func inline(_ text: String, tail: Bool = false) -> Text {
        inline(attributedInline(text, live: tail), tail: tail)
    }

    private func inline(_ attributed: AttributedString, tail: Bool) -> Text {
        Text(attributed) + caretText(tail)
    }

    /// The words VoiceOver should hear are this with the markers gone:
    /// `String(attributed.characters)`. The visible text still goes through
    /// Foundation so emphasis stays styled.
    private func attributedInline(_ text: String, live: Bool) -> AttributedString {
        let key = text as NSString
        if let cached = Self.inlineCache.object(forKey: key) { return cached.text }
        if live, let cached = Self.liveInlineCache.object(forKey: key) { return cached.text }
        let attributed = (try? AttributedString(
            markdown: text,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(text)
        let bytes = text.utf8.count
        if bytes <= 8_192 {
            let cache = live ? Self.liveInlineCache : Self.inlineCache
            cache.setObject(CachedInline(attributed), forKey: key, cost: bytes * 4)
        }
        return attributed
    }

    /// A figure space then a block, so the caret sits off the last glyph
    /// rather than touching it. Empty when not streaming — an empty `Text`
    /// concatenated in costs nothing and keeps the callers branch-free.
    private func caretText(_ tail: Bool) -> Text {
        tail ? Text("\u{2007}▍").foregroundColor(Color.secondary) : Text("")
    }
}

extension MarkdownTable: @retroactive Identifiable {
    public var id: Int { hashValue }
}

/// A table in a bordered card. Cells wrap at a capped width, every column
/// scrolls together, and a footer offers the full-screen view when columns
/// are out of sight.
private struct TableCard<Cell: View>: View {
    let widths: [CGFloat]
    let rows: Int
    let scrollIdentifier: String?
    let expand: (() -> Void)?
    var vertical = false
    @ViewBuilder let cell: (_ row: Int, _ column: Int, _ width: CGFloat) -> Cell

    @State private var scroll: CGPoint = .zero
    @State private var visibleWidth: CGFloat = 0

    private static var padding: CGFloat { 10 }
    private static var fade: CGFloat { 36 }

    var body: some View {
        let ends = widths.reduce(into: [CGFloat]()) { $0.append(($0.last ?? 0) + $1 + Self.padding * 2) }
        let overflows = visibleWidth > 0 && (ends.last ?? 0) > visibleWidth + 1
        let hidden = ends.filter { $0 > scroll.x + visibleWidth + 1 }.count
        VStack(spacing: 0) {
            ScrollView(vertical ? [.horizontal, .vertical] : .horizontal, showsIndicators: vertical) {
                grid
            }
            .scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
            .defaultScrollAnchor(.topLeading)
            .onScrollGeometryChange(for: CGPoint.self) {
                CGPoint(x: $0.contentOffset.x + $0.contentInsets.leading, y: $0.contentOffset.y + $0.contentInsets.top)
            } action: { _, point in
                scroll = point
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { visibleWidth = $0 }
            // Full screen shows scroll bars instead; a mask there would also fade the vertical one.
            .mask { trailingFade(!vertical && hidden > 0) }
            .background(alignment: .topLeading) {
                if let scrollIdentifier {
                    Color.white.opacity(0.001)
                        .frame(width: 12, height: 12)
                        .accessibilityIdentifier(scrollIdentifier)
                }
            }
            if overflows, let expand {
                Divider()
                Button(action: expand) {
                    HStack(spacing: 8) {
                        if hidden > 0 {
                            Text(hidden == 1 ? "Swipe for 1 more column" : "Swipe for \(hidden) more columns")
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                        Label("Expand", systemImage: "arrow.up.left.and.arrow.down.right")
                            .fontWeight(.medium)
                    }
                    .font(.system(size: 13))
                    .padding(.horizontal, 12)
                    .frame(minHeight: 40)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("table-expand")
            }
        }
        .frame(maxWidth: vertical ? nil : ends.last, alignment: .leading)
        .background(BubbleColor.theirs)
        .clipShape(RoundedRectangle(cornerRadius: vertical ? 0 : 12))
        .overlay {
            if !vertical { RoundedRectangle(cornerRadius: 12).strokeBorder(Color.primary.opacity(0.10)) }
        }
    }

    private func trailingFade(_ on: Bool) -> some View {
        HStack(spacing: 0) {
            Color.black
            LinearGradient(colors: [.black, on ? .clear : .black], startPoint: .leading, endPoint: .trailing)
                .frame(width: Self.fade)
                .animation(.easeOut(duration: 0.12), value: on)
        }
    }

    private var grid: some View {
        Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
            ForEach(0..<rows, id: \.self) { row in
                if row > 1 { Divider() }
                GridRow {
                    ForEach(widths.indices, id: \.self) { column in
                        let padded = cell(row, column, widths[column])
                            .padding(.horizontal, Self.padding)
                            .padding(.vertical, 8)
                            .frame(maxHeight: .infinity, alignment: .topLeading)
                        if row == 0 {
                            padded
                                .background {
                                    ZStack {
                                        BubbleColor.theirs
                                        Color.primary.opacity(0.07)
                                    }
                                }
                                .overlay(alignment: .bottom) { Divider() }
                                .offset(y: vertical ? max(0, scroll.y) : 0)
                                .zIndex(1)
                        } else {
                            padded
                        }
                    }
                }
            }
        }
        // Rows take their tallest cell's height; the cells' maxHeight only fills that row, so the header's fill
        // covers its whole row.
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct ExpandedTable<Content: View>: View {
    let table: MarkdownTable
    @ViewBuilder let content: Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .background(BubbleColor.theirs)
                .navigationTitle("Table")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Menu {
                            Button("Copy", systemImage: "doc.on.doc") {
                                PlatformBridge.copyToPasteboard(table.tabSeparated)
                            }
                            Button("Copy as Markdown", systemImage: "doc.text") {
                                PlatformBridge.copyToPasteboard(table.markdown)
                            }
                        } label: {
                            Label("Copy", systemImage: "doc.on.doc")
                        }
                        .accessibilityIdentifier("table-copy")
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
    }
}
