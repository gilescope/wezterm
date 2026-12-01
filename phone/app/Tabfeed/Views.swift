import SwiftUI

/// A steady colour per tab name, so a tab is recognisable in the feed at a glance.
func tabColour(_ name: String) -> Color {
    let sum = name.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) % 360 }
    return Color(hue: Double(sum) / 360, saturation: 0.55, brightness: 0.75)
}

struct Badge: View {
    let name: String

    var body: some View {
        Text(name.prefix(1).uppercased())
            .font(.title3.bold())
            .foregroundStyle(.white)
            .frame(width: 44, height: 44)
            .background(tabColour(name), in: Circle())
            .accessibilityHidden(true)
    }
}

struct PostRow: View {
    let post: Post

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Badge(name: post.tab)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(post.tab).font(.headline)
                    if post.isMine { Text("you wrote").font(.subheadline).foregroundStyle(.secondary) }
                    Spacer()
                    Text(Post.age(of: post.date)).font(.subheadline).foregroundStyle(.secondary)
                }
                Text(post.text).font(.title3)
            }
        }
        .padding(.vertical, 6)
    }
}

struct FeedView: View {
    @Environment(Feed.self) private var feed

    var body: some View {
        List {
            if feed.posts.isEmpty {
                ContentUnavailableView("Nothing yet", systemImage: "text.bubble",
                                       description: Text("A post appears when a main tab has news."))
            }
            ForEach(feed.posts) { post in
                NavigationLink(value: post.pane) { PostRow(post: post) }
            }
        }
        .listStyle(.plain)
        .safeAreaInset(edge: .top) { ProblemBar() }
        .refreshable { await feed.refresh() }
        .navigationTitle("Feed")
        .navigationDestination(for: Int.self) { ThreadView(pane: $0) }
    }
}

struct TabsView: View {
    @Environment(Feed.self) private var feed
    @State private var confirmUnpair = false

    var body: some View {
        // Tabs with the freshest news first; the quiet ones keep the terminal's order.
        List(feed.tabs.enumerated().sorted { ($0.element.latest?.id ?? 0, -$0.offset) > ($1.element.latest?.id ?? 0, -$1.offset) }.map(\.element)) { tab in
            NavigationLink(value: tab.pane) {
                HStack(alignment: .top, spacing: 12) {
                    Badge(name: tab.name)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(tab.name).font(.headline)
                            if tab.claude {
                                Text("Claude").font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 2)
                                    .background(.orange.opacity(0.25), in: Capsule())
                            }
                            Spacer()
                            if let latest = tab.latest {
                                Text(Post.age(of: latest.date)).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                        Text(tab.latest?.text ?? "No news yet").font(.body).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
                .padding(.vertical, 6)
            }
        }
        .listStyle(.plain)
        .safeAreaInset(edge: .top) { ProblemBar() }
        .refreshable { await feed.refresh() }
        .navigationTitle("Tabs")
        .navigationDestination(for: Int.self) { ThreadView(pane: $0) }
        .toolbar {
            Button("Unpair", role: .destructive) { confirmUnpair = true }
        }
        .confirmationDialog("Forget this Mac?", isPresented: $confirmUnpair, titleVisibility: .visible) {
            Button("Unpair", role: .destructive) { feed.unpair() }
        }
    }
}

/// One tab as a conversation: its posts on the left, what you sent on the right.
struct ThreadView: View {
    @Environment(Feed.self) private var feed
    let pane: Int
    @State private var draft = ""
    @State private var sending = false

    private var tab: TabInfo? { feed.tabs.first { $0.pane == pane } }

    var body: some View {
        let posts = Array(feed.posts(in: pane).reversed())
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(posts) { post in
                        Bubble(post: post).id(post.id)
                    }
                }
                .padding()
            }
            .onChange(of: posts.last?.id, initial: true) { _, last in
                if let last { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .safeAreaInset(edge: .top) { ProblemBar() }
        .safeAreaInset(edge: .bottom) { composer }
        .navigationTitle(tab?.name ?? "Tab")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 10) {
            TextField(tab?.claude == true ? "Message Claude in this tab" : "Type into this tab", text: $draft, axis: .vertical)
                .font(.title3)
                .lineLimit(1...6)
                .padding(12)
                .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 22))
            Button {
                let text = draft
                sending = true
                Task {
                    if await feed.send(text, to: pane) { draft = "" }
                    sending = false
                }
            } label: {
                Image(systemName: "arrow.up.circle.fill").font(.system(size: 40))
            }
            .disabled(sending || tab == nil || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("Send")
        }
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(.bar)
    }
}

struct Bubble: View {
    let post: Post

    var body: some View {
        VStack(alignment: post.isMine ? .trailing : .leading, spacing: 2) {
            Text(post.text)
                .font(.title3)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .foregroundStyle(post.isMine ? .white : .primary)
                .background(post.isMine ? AnyShapeStyle(.tint) : AnyShapeStyle(.quaternary), in: RoundedRectangle(cornerRadius: 18))
            Text(Post.age(of: post.date)).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: post.isMine ? .trailing : .leading)
    }
}
