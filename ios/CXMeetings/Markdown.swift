import SwiftUI

/// Meeting notes and research as native text: headings, lists, checkboxes, quotes,
/// code and tables. Anything else reads as a paragraph.
struct Markdown: View {
  private let blocks: [Block]
  @Environment(\.palette) private var palette

  init(_ source: String) { blocks = Self.parse(source) }

  enum Block: Equatable {
    case heading(String, Int)
    case text(String)
    case item(String, depth: Int, mark: String)
    case quote(String)
    case code(String)
    case table([[String]])
    case rule
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { i, block in
        view(block).padding(.top, i == 0 ? 0 : space(block, after: blocks[i - 1]))
      }
    }
    .textSelection(.enabled)
    .tint(palette.accent)
  }

  private func space(_ block: Block, after last: Block) -> CGFloat {
    switch (block, last) {
    case (.heading, _): 26
    case (_, .heading): 10
    case (.item, .item): 9
    default: 14
    }
  }

  @ViewBuilder private func view(_ block: Block) -> some View {
    switch block {
    case .heading(let text, let level):
      Text(Self.inline(text)).font(level < 3 ? .heading : .strong).foregroundStyle(palette.text)
        .accessibilityAddTraits(.isHeader)
    case .text(let text): paragraph(text)
    case .item(let text, let depth, let mark):
      HStack(alignment: .firstTextBaseline, spacing: 11) {
        switch mark {
        case "[ ]": Image(systemName: "circle").font(.small).foregroundStyle(palette.faint)
        case "[x]":
          Image(systemName: "checkmark.circle.fill").font(.small).foregroundStyle(palette.done)
        default: Text(mark).font(.reading).foregroundStyle(palette.faint)
        }
        paragraph(text)
      }
      .padding(.leading, CGFloat(depth) * 20)
    case .quote(let text):
      paragraph(text).padding(.leading, 14)
        .overlay(alignment: .leading) { Capsule().fill(palette.line).frame(width: 2.5) }
    case .code(let text):
      ScrollView(.horizontal) {
        Text(text).font(.small).foregroundStyle(palette.text).padding(14)
      }
      .scrollIndicators(.hidden)
      .background(palette.card, in: .rect(cornerRadius: 12, style: .continuous))
    case .table(let rows):
      ScrollView(.horizontal) {
        Grid(alignment: .topLeading, horizontalSpacing: 22, verticalSpacing: 10) {
          ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
            GridRow {
              ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                Text(Self.inline(cell)).font(i == 0 ? .smallStrong : .small)
                  .foregroundStyle(i == 0 ? palette.secondary : palette.text)
                  .frame(maxWidth: 260, alignment: .leading)
              }
            }
            if i < rows.count - 1 { Rule() }
          }
        }
      }
      .scrollIndicators(.hidden).padding(.vertical, 8)
    case .rule: Rule()
    }
  }

  private func paragraph(_ text: String) -> some View {
    Text(Self.inline(text)).font(.reading).foregroundStyle(palette.text).lineSpacing(3)
      .fixedSize(horizontal: false, vertical: true)
  }

  /// Bold in the same typeface, since a custom font has no automatic bold.
  static func inline(_ source: String) -> AttributedString {
    guard
      var text = try? AttributedString(
        markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    else { return AttributedString(source) }
    for run in text.runs {
      if run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true {
        text[run.range].font = .strong
      }
      if let url = run.link, !["https", "http"].contains(url.scheme ?? "") {
        text[run.range].link = nil
      }
    }
    return text
  }

  static func parse(_ source: String) -> [Block] {
    var blocks = [Block]()
    var text = [String]()
    var code: [String]?
    var table = [[String]]()
    func flush() {
      if !text.isEmpty { blocks.append(.text(text.joined(separator: " "))) }
      if !table.isEmpty { blocks.append(.table(table)) }
      text = []
      table = []
    }
    for raw in source.replacingOccurrences(of: "\r", with: "").components(separatedBy: "\n") {
      let line = raw.trimmingCharacters(in: .whitespaces)
      if line.hasPrefix("```") {
        if let lines = code {
          blocks.append(.code(lines.joined(separator: "\n")))
          code = nil
        } else {
          flush()
          code = []
        }
        continue
      }
      if code != nil {
        code?.append(raw)
        continue
      }
      if line.hasPrefix("|") {
        let cells = line.trimmingCharacters(in: ["|"]).components(separatedBy: "|")
          .map { $0.trimmingCharacters(in: .whitespaces) }
        if !text.isEmpty { flush() }
        if !cells.allSatisfy({ !$0.isEmpty && $0.allSatisfy { "-:".contains($0) } }) {
          table.append(cells)
        }
        continue
      }
      if !table.isEmpty { flush() }
      if line.isEmpty {
        flush()
      } else if let match = line.firstMatch(of: /^(#{1,6}) +(.+)$/) {
        flush()
        blocks.append(.heading(String(match.2), match.1.count))
      } else if line.wholeMatch(of: /(-{3,}|\*{3,}|_{3,})/) != nil {
        flush()
        blocks.append(.rule)
      } else if let match = line.firstMatch(of: /^(?:[-*+]|(\d+)[.)]) +(?:\[([ xX])\] +)?(.+)$/) {
        flush()
        let depth = min(3, raw.prefix { $0 == " " || $0 == "\t" }.count / 2)
        let box = match.2.map { $0 == " " ? "[ ]" : "[x]" }
        blocks.append(
          .item(String(match.3), depth: depth, mark: box ?? match.1.map { $0 + "." } ?? "•"))
      } else if line.hasPrefix(">") {
        flush()
        blocks.append(.quote(line.drop { $0 == ">" || $0 == " " }.description))
      } else {
        text.append(line)
      }
    }
    if let code { blocks.append(.code(code.joined(separator: "\n"))) }
    flush()
    return blocks
  }
}
