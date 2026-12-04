import Foundation

/// Addresses in what the tabs say, made tappable; a pull request's opens in the app.
enum Links {
    /// The pull request a GitHub address points into (its files, a comment on it), as its
    /// canonical address; nil for anything else. https only: that is all GitHub serves.
    static func pullRequest(_ url: URL) -> String? {
        guard url.scheme == "https", url.host == "github.com" else { return nil }
        let parts = url.path.split(separator: "/")
        guard parts.count >= 4, parts[2] == "pull", Int(parts[3]) != nil else { return nil }
        return "https://github.com/\(parts[0])/\(parts[1])/pull/\(parts[3])"
    }

    // Written out with its scheme only: a bare `main.ts` or `x.io` in a terminal is seldom an address.
    private static let address = #/https?://[^\s<>"'`]+/#
    private static let trailing: Set<Character> = [".", ",", ";", ":", "!", "?", ")", "]", "}", "'", "\""]

    /// The http(s) addresses in plain text, less the punctuation of the sentence around them.
    static func find(in text: String) -> [(Range<String.Index>, URL)] {
        text.matches(of: address).compactMap { match in
            var end = match.range.upperBound
            while end > match.range.lowerBound, trailing.contains(text[text.index(before: end)]) {
                // A closing bracket the address itself opened stays: wiki-style `Foo_(bar)`.
                let closing = text[text.index(before: end)]
                let opener: Character? = closing == ")" ? "(" : closing == "]" ? "[" : nil
                if let opener, text[match.range.lowerBound..<end].contains(opener) { break }
                end = text.index(before: end)
            }
            let range = match.range.lowerBound..<end
            return URL(string: String(text[range])).map { (range, $0) }
        }
    }

    /// The text with every bare address made a link; links it already has are left as they are.
    static func linked(_ text: AttributedString) -> AttributedString {
        var out = text
        let plain = String(text.characters)
        for (range, url) in find(in: plain) {
            let lower = plain.distance(from: plain.startIndex, to: range.lowerBound)
            let upper = plain.distance(from: plain.startIndex, to: range.upperBound)
            let start = out.index(out.startIndex, offsetByCharacters: lower)
            let span = start..<out.index(out.startIndex, offsetByCharacters: upper)
            if out[span].runs.allSatisfy({ $0.link == nil }) { out[span].link = url }
        }
        return out
    }

    static func linked(_ text: String) -> AttributedString { linked(AttributedString(text)) }
}
