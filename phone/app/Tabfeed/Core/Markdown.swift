import Foundation

/// GitHub's Markdown cut into the blocks a SwiftUI view can lay out; inline marks (bold, code,
/// links) stay in the text, for `AttributedString(markdown:)` to draw.
enum Markdown {
    enum Block: Equatable {
        case heading(Int, String)
        case text(String)
        case bullet(String, depth: Int, ticked: Bool?)
        case quote(String)
        /// A fenced block, or a table: either reads right only in a fixed-width font.
        case code(String)
    }

    static func blocks(_ markdown: String) -> [Block] {
        // HTML comments are a template's hints to the author, never meant to be read.
        let plain = markdown.replacingOccurrences(of: "<!--[\\s\\S]*?-->", with: "", options: .regularExpression)
        var blocks: [Block] = []
        var paragraph: [String] = [], fence: [String]?, table: [String] = []
        func flush() {
            if !paragraph.isEmpty { blocks.append(.text(paragraph.joined(separator: "\n"))); paragraph = [] }
            if !table.isEmpty { blocks.append(.code(table.joined(separator: "\n"))); table = [] }
        }
        for line in plain.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if fence != nil {
                if trimmed.hasPrefix("```") { blocks.append(.code(fence!.joined(separator: "\n"))); fence = nil } else { fence!.append(line) }
                continue
            }
            if trimmed.hasPrefix("|") { if !paragraph.isEmpty { flush() }; table.append(trimmed); continue }
            if !table.isEmpty { flush() }
            if trimmed.hasPrefix("```") { flush(); fence = []; continue }
            if trimmed.isEmpty { flush(); continue }
            if let match = trimmed.firstMatch(of: #/^(#{1,6})\s+(.*)$/#) {
                flush(); blocks.append(.heading(match.1.count, String(match.2))); continue
            }
            if let match = line.firstMatch(of: #/^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.*)$/#) {
                flush()
                blocks.append(.bullet(String(match.3), depth: match.1.count / 2, ticked: match.2.map { $0 != " " }))
                continue
            }
            if trimmed.hasPrefix(">") {
                flush(); blocks.append(.quote(trimmed.dropFirst().trimmingCharacters(in: .whitespaces))); continue
            }
            paragraph.append(trimmed)
        }
        if let fence { flush(); blocks.append(.code(fence.joined(separator: "\n"))) }
        flush()
        return blocks
    }
}
