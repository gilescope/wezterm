import Foundation

struct Post: Codable, Identifiable, Equatable {
    var id: Int
    var pane: Int
    var tab: String
    var text: String
    /// Milliseconds since 1970.
    var at: Double
    /// Set on messages sent from the phone.
    var mine: Bool?
    /// What the owner answered this post with; it was typed into the tab for Claude.
    var reaction: String?

    /// Set when the tab stopped to wait on its owner: a question, a choice, a permission.
    var asks: Bool?
    /// Set on a line the tab said aloud through `announcer`, at that level.
    var level: String?

    enum Said: String { case ok, warn, err, run }
    /// The level of a line said aloud; nil for anything else. An unknown level reads as ok.
    var said: Said? { level.map { Said(rawValue: $0) ?? .ok } }

    static let reactions = ["👍", "👎", "❤️"]

    var isMine: Bool { mine ?? false }
    var isAsk: Bool { asks ?? false }

    /// The questions still open, newest first: a tab waits on its owner for as long as its
    /// newest post is a question. Anything after it (news, or a message from the phone) closes it.
    static func waiting(_ posts: [Post]) -> [Post] {
        var newest: [Int: Post] = [:]
        for post in posts where post.id > (newest[post.pane]?.id ?? 0) { newest[post.pane] = post }
        return newest.values.filter(\.isAsk).sorted { $0.id > $1.id }
    }
    var date: Date { Date(timeIntervalSince1970: at / 1000) }

    /// Newest first, each id once.
    static func merge(_ old: [Post], with new: [Post]) -> [Post] {
        var byId: [Int: Post] = [:]
        for post in old + new { byId[post.id] = post }
        return byId.values.sorted { $0.id > $1.id }
    }

    static func age(of date: Date, now: Date = Date()) -> String {
        let seconds = Int(now.timeIntervalSince(date))
        if seconds < 60 { return "now" }
        if seconds < 3600 { return "\(seconds / 60)m" }
        if seconds < 86400 { return "\(seconds / 3600)h" }
        return "\(seconds / 86400)d"
    }
}

struct TabInfo: Codable, Identifiable, Equatable {
    var pane: Int
    var name: String
    var cwd: String
    var claude: Bool
    /// Opted in: the Mac reads this tab and sends its new text to Claude for a summary.
    var watched: Bool
    var latest: Post?
    /// The GitHub org its checkout is in (~/git/<org>/…), whose picture is its badge.
    var org: String?

    var id: Int { pane }
}

struct TabList: Codable { var tabs: [TabInfo] }
struct PostList: Codable { var posts: [Post] }
struct Watching: Codable { var pane: Int; var watched: Bool }
struct Sent: Codable { var post: Post }
struct Failure: Codable { var error: String }

/// A tab's terminal as text: its screen and scrollback, for reading in full on the phone.
struct Screen: Codable, Equatable {
    var pane: Int
    var text: String
    var at: Double

    /// The widest line, in characters.
    var columns: Int { text.split(separator: "\n", omittingEmptySubsequences: false).map(\.count).max() ?? 0 }

    /// `text` with every symbol that has an emoji form, but is text by default, pinned to its
    /// text form (U+FE0E). A terminal draws ⏺ as a dot; iOS, finding no glyph in the font,
    /// would borrow the colour emoji, a button in a bevelled box.
    static func asText(_ text: String) -> String {
        var out = String.UnicodeScalarView()
        let scalars = Array(text.unicodeScalars)
        for (index, scalar) in scalars.enumerated() {
            out.append(scalar)
            let next = index + 1 < scalars.count ? scalars[index + 1].value : 0
            let chosen = next == 0xFE0E || next == 0xFE0F
            if scalar.value > 0x7F, scalar.properties.isEmoji, !scalar.properties.isEmojiPresentation, !chosen {
                out.append(Unicode.Scalar(0xFE0E)!)
            }
        }
        return String(out)
    }

    /// The point size at which `columns` monospaced characters fill `width`, kept readable:
    /// below 6 pt it scrolls sideways instead, and a narrow screen is never blown up past 16.
    static func fittingFontSize(width: Double, columns: Int) -> Double {
        guard columns > 0 else { return 16 }
        return min(16, max(6, width / (0.6 * Double(columns))))
    }
}

/// A pull request to triage: mine, or one asking for my review.
struct Pr: Codable, Identifiable, Hashable {
    enum Verdict: String, Codable { case boring, land }
    var repo: String
    var number: Int
    var title: String
    var url: String
    var draft: Bool
    /// pass, fail, pending or none.
    var checks: String
    /// GitHub's review decision: APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or empty.
    var review: String
    var updated: Double
    var branch: String
    var mine: Bool
    var verdict: Verdict?
    /// The main tab working on its branch, if one is.
    var pane: Int?

    var id: String { url }
    /// Short enough for a row: the repo's own name and the number.
    var label: String { "\(repo.split(separator: "/").last.map(String.init) ?? repo) \(number)" }
}

struct PrList: Codable { var prs: [Pr] }

/// One pull request in full, as the git-bug store holds it: offline, like the list.
struct PrDetail: Codable, Equatable {
    struct Event: Codable, Equatable, Identifiable {
        enum Kind: String, Codable { case comment, review, note }
        var kind: Kind
        var who: String
        var at: Double
        var text: String
        /// A review's: APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED.
        var state: String?
        /// A line note's file and first line.
        var path: String?
        var line: Int?

        var id: String { "\(kind)\(at)\(who)\(text.hashValue)" }
        var date: Date { Date(timeIntervalSince1970: at / 1000) }
        var place: String? { path.map { line.map { "\(path!):\($0)" } ?? $0 } }
        var verdict: String? { kind == .review ? state?.lowercased().replacingOccurrences(of: "_", with: " ") : nil }
    }

    var pr: Pr
    /// open, draft, closed or merged.
    var state: String?
    var base: String
    var labels: [String]
    var author: String
    var body: String
    var events: [Event]
}
