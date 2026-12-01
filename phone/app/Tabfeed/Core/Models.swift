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

    static let reactions = ["👍", "👎", "❤️"]

    var isMine: Bool { mine ?? false }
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

    var id: Int { pane }
}

struct TabList: Codable { var tabs: [TabInfo] }
struct PostList: Codable { var posts: [Post] }
struct Watching: Codable { var pane: Int; var watched: Bool }
struct Sent: Codable { var post: Post }
struct Failure: Codable { var error: String }
