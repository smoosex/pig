import Foundation

public enum MarkdownBlock: Sendable, Equatable, Identifiable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case codeBlock(language: String?, code: String)
    case bulletList([String])
    case numberedList([String])
    case blockquote(String)
    case divider

    public var id: String {
        switch self {
        case let .heading(level, text): return "h\(level):\(text.hashValue)"
        case let .paragraph(text): return "p:\(text.hashValue)"
        case let .codeBlock(lang, code): return "c:\(lang ?? ""):\(code.hashValue)"
        case let .bulletList(items): return "ul:\(items.joined(separator: "\n").hashValue)"
        case let .numberedList(items): return "ol:\(items.joined(separator: "\n").hashValue)"
        case let .blockquote(text): return "q:\(text.hashValue)"
        case .divider: return "hr"
        }
    }
}

/// Fast, zero-dependency block-level Markdown splitter tuned for streaming LLM replies.
/// Inline styles (bold, italic, inline code, links) are rendered natively via `AttributedString(markdown:)`.
public enum MarkdownBlockParser {
    public static func parse(_ markdown: String) -> [MarkdownBlock] {
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var i = 0

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                i += 1
                continue
            }

            // Fenced code block (also gracefully renders unclosed fences mid-stream)
            if trimmed.hasPrefix("```") {
                let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var codeLines: [String] = []
                i += 1
                while i < lines.count {
                    if lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
                }
                blocks.append(.codeBlock(language: lang.isEmpty ? nil : lang, code: codeLines.joined(separator: "\n")))
                continue
            }

            // Horizontal rule
            if trimmed == "---" || trimmed == "***" || trimmed == "___" {
                blocks.append(.divider)
                i += 1
                continue
            }

            // ATX heading
            if let heading = parseHeading(trimmed) {
                blocks.append(heading)
                i += 1
                continue
            }

            // Blockquote
            if trimmed.hasPrefix(">") {
                var quoteLines: [String] = []
                while i < lines.count {
                    let t = lines[i].trimmingCharacters(in: .whitespaces)
                    guard t.hasPrefix(">") else { break }
                    let stripped = t.dropFirst().trimmingCharacters(in: .whitespaces)
                    quoteLines.append(stripped)
                    i += 1
                }
                blocks.append(.blockquote(quoteLines.joined(separator: "\n")))
                continue
            }

            // Bullet list
            if isBulletItem(trimmed) != nil {
                var items: [String] = []
                while i < lines.count, let item = isBulletItem(lines[i].trimmingCharacters(in: .whitespaces)) {
                    items.append(item)
                    i += 1
                }
                blocks.append(.bulletList(items))
                continue
            }

            // Numbered list
            if isNumberedItem(trimmed) != nil {
                var items: [String] = []
                while i < lines.count, let item = isNumberedItem(lines[i].trimmingCharacters(in: .whitespaces)) {
                    items.append(item)
                    i += 1
                }
                blocks.append(.numberedList(items))
                continue
            }

            // Paragraph until blank line or next structural marker
            var paraLines: [String] = []
            while i < lines.count {
                let cur = lines[i]
                let t = cur.trimmingCharacters(in: .whitespaces)
                if t.isEmpty || t.hasPrefix("```") || t.hasPrefix(">") ||
                    t == "---" || t == "***" || t == "___" ||
                    parseHeading(t) != nil || isBulletItem(t) != nil || isNumberedItem(t) != nil
                {
                    break
                }
                paraLines.append(cur)
                i += 1
            }
            if !paraLines.isEmpty {
                blocks.append(.paragraph(paraLines.joined(separator: "\n")))
            }
        }

        return blocks
    }

    private static func parseHeading(_ line: String) -> MarkdownBlock? {
        var hashes = 0
        for ch in line {
            if ch == "#" { hashes += 1 } else { break }
        }
        guard (1...6).contains(hashes) else { return nil }
        let rest = line.dropFirst(hashes)
        guard rest.first == " " else { return nil }
        let title = rest.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty else { return nil }
        return .heading(level: hashes, text: title)
    }

    private static func isBulletItem(_ line: String) -> String? {
        guard line.count >= 2 else { return nil }
        let first = line[line.startIndex]
        let second = line[line.index(after: line.startIndex)]
        guard (first == "-" || first == "*" || first == "+"), second == " " else { return nil }
        return String(line.dropFirst(2)).trimmingCharacters(in: .whitespaces)
    }

    private static func isNumberedItem(_ line: String) -> String? {
        guard let dotIdx = line.firstIndex(of: ".") else { return nil }
        let prefix = line[..<dotIdx]
        guard !prefix.isEmpty, prefix.allSatisfy(\.isNumber) else { return nil }
        let afterDot = line.index(after: dotIdx)
        guard afterDot < line.endIndex, line[afterDot] == " " else { return nil }
        return String(line[line.index(after: afterDot)...]).trimmingCharacters(in: .whitespaces)
    }
}
