import SwiftUI

@main
struct TabfeedApp: App {
    @State private var feed = Feed()

    init() {
        #if DEBUG
        // For driving the simulator, which has no camera: `-pair <tabfeed://…>` on launch.
        if let link = UserDefaults.standard.string(forKey: "pair"), let pairing = Pairing(link: link) {
            _feed = State(initialValue: Feed(pairing: pairing))
        }
        #endif
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if feed.pairing == nil { PairView() } else { HomeView() }
            }
            .environment(feed)
        }
    }
}

struct HomeView: View {
    @Environment(Feed.self) private var feed
    // `-screen tabs|prs` or `-screen <pane>` opens there: only used to look at screens in the simulator.
    @State private var screen = ["tabs", "prs"].contains(UserDefaults.standard.string(forKey: "screen")) ? UserDefaults.standard.string(forKey: "screen")! : "feed"
    @State private var path: [Int] = (UserDefaults.standard.string(forKey: "screen").flatMap(Int.init)).map { [$0] } ?? []

    var body: some View {
        TabView(selection: $screen) {
            NavigationStack(path: $path) { FeedView() }
                .tabItem { Label("Feed", systemImage: "text.bubble") }
                .tag("feed")
            NavigationStack { TabsView() }
                .tabItem { Label("Tabs", systemImage: "square.stack") }
                .tag("tabs")
            NavigationStack { PrsView() }
                .tabItem { Label("PRs", systemImage: "arrow.triangle.pull") }
                .tag("prs")
        }
        .task { await feed.keepFresh() }
    }
}

/// The last problem, as a strip above the content; nothing when all is well.
struct ProblemBar: View {
    @Environment(Feed.self) private var feed

    var body: some View {
        if let problem = feed.problem {
            Label(problem, systemImage: "wifi.exclamationmark")
                .font(.callout)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(.orange.opacity(0.2))
        }
    }
}
