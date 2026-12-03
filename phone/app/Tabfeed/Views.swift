import SwiftUI

/// A steady colour per tab name, so a tab is recognisable in the feed at a glance.
func tabColour(_ name: String) -> Color {
    let sum = name.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) % 360 }
    return Color(hue: Double(sum) / 360, saturation: 0.55, brightness: 0.75)
}

/// A tab's badge: its org's GitHub picture, or its initial on the tab's colour until there is one.
struct Badge: View {
    @Environment(Feed.self) private var feed
    let name: String
    let pane: Int

    var body: some View {
        Group {
            if let picture = feed.avatar(forPane: pane) {
                Image(uiImage: picture).resizable().scaledToFill()
            } else {
                Text(name.prefix(1).uppercased())
                    .font(.title3.bold())
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(tabColour(name))
            }
        }
        .frame(width: 44, height: 44)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}

/// Long-press a post to react, as in a messaging app: the choice is typed into the post's
/// tab for Claude, and stays on the post as a small badge.
struct Reactable: ViewModifier {
    @Environment(Feed.self) private var feed
    let post: Post

    func body(content: Content) -> some View {
        if feed.canReact(to: post) {
            content.contextMenu {
                ForEach(Post.reactions, id: \.self) { emoji in
                    Button("\(emoji)  \(Self.names[emoji] ?? "")") {
                        Task { await feed.react(emoji, to: post) }
                    }
                }
            }
        } else {
            content
        }
    }

    static let names = ["👍": "Thumbs up", "👎": "Thumbs down", "❤️": "Heart"]
}

/// The reaction already given to a post, if any.
struct ReactionBadge: View {
    let post: Post

    var body: some View {
        if let reaction = post.reaction {
            Text(reaction).font(.body)
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(.quaternary, in: Capsule())
                .accessibilityLabel("You reacted \(Reactable.names[reaction] ?? reaction)")
        }
    }
}

/// Marks a post where the tab stopped to wait on its owner.
struct NeedsYou: View {
    var body: some View {
        Label("Needs you", systemImage: "hand.raised.fill")
            .font(.subheadline.bold())
            .padding(.horizontal, 10).padding(.vertical, 3)
            .foregroundStyle(.white)
            .background(.orange, in: Capsule())
    }
}

struct PostRow: View {
    let post: Post

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Badge(name: post.tab, pane: post.pane)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(post.tab).font(.headline)
                    if post.isMine { Text("you wrote").font(.subheadline).foregroundStyle(.secondary) }
                    Spacer()
                    Text(Post.age(of: post.date)).font(.subheadline).foregroundStyle(.secondary)
                }
                if post.isAsk { NeedsYou() }
                Text(post.text).font(.title3)
                ReactionBadge(post: post)
            }
        }
        .padding(.vertical, 6)
        .modifier(Reactable(post: post))
    }
}

struct FeedView: View {
    @Environment(Feed.self) private var feed

    var body: some View {
        List {
            if feed.posts.isEmpty {
                ContentUnavailableView("Nothing yet", systemImage: "text.bubble",
                                       description: Text("Nothing is read until you switch a tab on: open Tabs, pick one, and turn on Summarise."))
            }
            // Read like a chat, as a tab's thread and terminal are: newest at the bottom, where it
            // opens. Tabs stopped on a question come last, nearest the thumb: they make no
            // progress until answered.
            let waiting = Post.waiting(feed.posts)
            Section(waiting.isEmpty ? "" : "Recent") {
                ForEach(feed.posts.filter { post in !waiting.contains { $0.id == post.id } }.reversed()) { post in
                    NavigationLink(value: post.pane) { PostRow(post: post) }
                }
            }
            if !waiting.isEmpty {
                Section("Waiting on you") {
                    ForEach(waiting.reversed()) { post in
                        NavigationLink(value: post.pane) { PostRow(post: post) }
                            .listRowBackground(Color.orange.opacity(0.12))
                    }
                }
            }
        }
        .listStyle(.plain)
        .defaultScrollAnchor(.bottom)
        .safeAreaInset(edge: .top) { ProblemBar() }
        .refreshable { await feed.refresh() }
        .navigationTitle("Feed")
        .navigationDestination(for: Int.self) { ThreadView(pane: $0) }
    }
}

struct TabsView: View {
    @Environment(Feed.self) private var feed
    @State private var confirmUnpair = false

    private static func rank(_ entry: (offset: Int, element: TabInfo)) -> (Int, Int, Int) {
        (entry.element.latest?.isAsk == true ? 1 : 0, entry.element.latest?.id ?? 0, -entry.offset)
    }

    var body: some View {
        // Tabs waiting on you first, then the freshest news; the quiet ones keep the terminal's order.
        List(feed.tabs.enumerated().sorted { Self.rank($0) > Self.rank($1) }.map(\.element)) { tab in
            NavigationLink(value: tab.pane) {
                HStack(alignment: .top, spacing: 12) {
                    Badge(name: tab.name, pane: tab.pane)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(tab.name).font(.headline)
                            if tab.claude {
                                Text("Claude").font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 2)
                                    .background(.orange.opacity(0.25), in: Capsule())
                            }
                            if tab.watched {
                                Image(systemName: "eye.fill").font(.caption).foregroundStyle(.tint)
                                    .accessibilityLabel("Being summarised")
                            }
                            Spacer()
                            if let latest = tab.latest {
                                Text(Post.age(of: latest.date)).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                        if tab.latest?.isAsk == true { NeedsYou() }
                        Text(tab.latest?.text ?? (tab.watched ? "No news yet" : "Off: not read, nothing sent to Claude")).font(.body).foregroundStyle(.secondary).lineLimit(2)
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
    // Compact height is a phone on its side: the screen is for reading, the switch can wait.
    @Environment(\.verticalSizeClass) private var height
    let pane: Int
    // `-terminal 1` with `-screen <pane>`: straight into the terminal, to look at it in the simulator.
    @State private var showTerminal = UserDefaults.standard.bool(forKey: "terminal")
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
        .safeAreaInset(edge: .top) {
            VStack(spacing: 0) {
                ProblemBar()
                if let tab, height != .compact { watchSwitch(tab) }
            }
        }
        .safeAreaInset(edge: .bottom) { Composer(pane: pane) }
        .navigationTitle(tab?.name ?? "Tab")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button { showTerminal = true } label: { Image(systemName: "terminal") }
                .accessibilityLabel("Show the whole terminal")
        }
        .navigationDestination(isPresented: $showTerminal) { TerminalView(pane: pane) }
    }

    /// The opt-in: until this is on, the Mac does not read the tab and Claude sees none of it.
    private func watchSwitch(_ tab: TabInfo) -> some View {
        Toggle(isOn: Binding(get: { tab.watched }, set: { on in Task { await feed.watch(pane, on: on) } })) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Summarise this tab").font(.headline)
                Text(tab.watched ? "Its text goes to Claude." : "Off: not summarised, nothing goes to Claude.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 10)
        .background(.bar)
    }
}

/// Type into a tab: sent as a paste, then Enter.
struct Composer: View {
    @Environment(Feed.self) private var feed
    let pane: Int
    @State private var draft = ""
    @State private var sending = false

    private var tab: TabInfo? { feed.tabs.first { $0.pane == pane } }

    var body: some View {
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

/// The tab's whole terminal, screen and scrollback, for reading: monospaced, sized so the
/// widest line fits, following the bottom as it grows. Pinch or − / + to zoom; it turns with the phone.
struct TerminalView: View {
    @Environment(Feed.self) private var feed
    let pane: Int
    @State private var screen: Screen?
    // On top of the size that fits the widest line; kept between visits.
    @AppStorage("terminalZoom") private var zoom = 1.0
    @State private var following = true

    private var tab: TabInfo? { feed.tabs.first { $0.pane == pane } }

    var body: some View {
        GeometryReader { geometry in
            TerminalText(text: screen?.text ?? "",
                         fontSize: Screen.fittingFontSize(width: geometry.size.width - 32, columns: screen?.columns ?? 0),
                         zoom: $zoom, following: $following)
        }
        // Sideways, the safe area keeps ~59 pt each side clear for the Dynamic Island: too dear
        // for a terminal. The text runs to the edges, with a margin of its own.
        .ignoresSafeArea(.container, edges: .horizontal)
        .background(.black)
        .overlay(alignment: .top) { ProblemBar() }
        .safeAreaInset(edge: .bottom) { Composer(pane: pane) }
        .navigationTitle(tab?.name ?? "Terminal")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            Button { zoom = max(TerminalText.zoomRange.lowerBound, zoom / 1.15) } label: { Image(systemName: "minus.magnifyingglass") }
                .accessibilityLabel("Smaller text")
            Button { zoom = min(TerminalText.zoomRange.upperBound, zoom * 1.15) } label: { Image(systemName: "plus.magnifyingglass") }
                .accessibilityLabel("Larger text")
            Button { following.toggle() } label: {
                Image(systemName: following ? "arrow.down.to.line.circle.fill" : "arrow.down.to.line.circle")
            }
            .accessibilityLabel(following ? "Following the bottom" : "Not following the bottom")
        }
        .task {
            while !Task.isCancelled {
                if let fresh = await feed.screen(of: pane) { screen = fresh }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }
}

/// The terminal's text in UIKit's own zooming scroll view: a pinch keeps the text between the
/// fingers where it is (SwiftUI's re-laid the text out at each new size, and it jumped), and
/// the text is redrawn sharp at the new scale when the pinch ends.
struct TerminalText: UIViewRepresentable {
    static let zoomRange = 0.4...4.0
    let text: String
    let fontSize: Double
    @Binding var zoom: Double
    @Binding var following: Bool

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.delegate = context.coordinator
        scroll.minimumZoomScale = Self.zoomRange.lowerBound
        scroll.maximumZoomScale = Self.zoomRange.upperBound
        scroll.backgroundColor = .black
        scroll.indicatorStyle = .white
        scroll.alwaysBounceVertical = true
        let page = UIView()
        let label = UILabel()
        label.numberOfLines = 0
        label.lineBreakMode = .byClipping
        label.textColor = .white
        page.addSubview(label)
        scroll.addSubview(page)
        context.coordinator.page = page
        context.coordinator.label = label
        return scroll
    }

    func updateUIView(_ scroll: UIScrollView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        guard let page = coordinator.page, let label = coordinator.label else { return }
        let font = UIFont.monospacedSystemFont(ofSize: fontSize, weight: .regular)
        if label.text != text || label.font != font {
            label.font = font
            label.text = text
            let fits = label.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
            label.frame = CGRect(x: 16, y: 8, width: fits.width, height: fits.height)
            // The page is laid out unscaled; the scroll view's zoom scales it and sizes the content.
            let unscaled = CGSize(width: fits.width + 32, height: fits.height + 16)
            let scale = scroll.zoomScale
            page.bounds = CGRect(origin: .zero, size: unscaled)
            page.center = CGPoint(x: unscaled.width * scale / 2, y: unscaled.height * scale / 2)
            scroll.contentSize = CGSize(width: unscaled.width * scale, height: unscaled.height * scale)
            if following { coordinator.toBottom(scroll) }
        }
        // − / + (or a saved zoom on opening): the pinch itself never comes this way while zooming.
        if !scroll.isZooming, abs(scroll.zoomScale - zoom) > 0.001 {
            scroll.setZoomScale(zoom, animated: coordinator.shown)
            coordinator.sharpen(scroll)
        }
        coordinator.shown = true
    }

    final class Coordinator: NSObject, UIScrollViewDelegate {
        var parent: TerminalText?
        var page: UIView?
        var label: UILabel?
        var shown = false

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { page }

        func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
            sharpen(scrollView)
            parent?.zoom = scale
        }

        // Scrolling up to read stops following; coming back to the bottom starts it again.
        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard scrollView.isDragging || scrollView.isDecelerating, let parent else { return }
            let atBottom = scrollView.contentOffset.y + scrollView.bounds.height - scrollView.adjustedContentInset.bottom
                >= scrollView.contentSize.height - 24
            if parent.following != atBottom { parent.following = atBottom }
        }

        func toBottom(_ scroll: UIScrollView) {
            let bottom = scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: max(-scroll.adjustedContentInset.top, bottom)), animated: false)
        }

        /// Zooming scales the drawn text like a picture; redraw it at the new scale so it is crisp.
        func sharpen(_ scroll: UIScrollView) {
            label?.contentScaleFactor = scroll.zoomScale * scroll.traitCollection.displayScale
            label?.setNeedsDisplay()
        }
    }
}

struct Bubble: View {
    let post: Post

    var body: some View {
        VStack(alignment: post.isMine ? .trailing : .leading, spacing: 2) {
            if post.isAsk { NeedsYou() }
            Text(post.text)
                .font(.title3)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .foregroundStyle(post.isMine ? .white : .primary)
                .background(post.isMine ? AnyShapeStyle(.tint) : post.isAsk ? AnyShapeStyle(.orange.opacity(0.2)) : AnyShapeStyle(.quaternary), in: RoundedRectangle(cornerRadius: 18))
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 18))
                .modifier(Reactable(post: post))
            ReactionBadge(post: post)
            Text(Post.age(of: post.date)).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: post.isMine ? .trailing : .leading)
    }
}
