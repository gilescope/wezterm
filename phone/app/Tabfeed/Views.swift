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
                    if let said = post.said {
                        Label("said", systemImage: said == .err ? "speaker.slash" : "speaker.wave.2")
                            .font(.subheadline)
                            .foregroundStyle(said == .err ? .red : said == .warn ? .orange : .secondary)
                    }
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
        let waiting = Post.waiting(feed.posts)
        let recent = feed.posts.filter { post in !waiting.contains { $0.id == post.id } }
        // The row at the very bottom: the newest waiting question, else the newest post.
        let bottom = waiting.first?.id ?? recent.first?.id
        ScrollViewReader { proxy in
        List {
            if feed.posts.isEmpty {
                ContentUnavailableView("Nothing yet", systemImage: "text.bubble",
                                       description: Text("Nothing is read until you switch a tab on: open Tabs, pick one, and turn on Summarise."))
            }
            // Read like a chat, as a tab's thread and terminal are: newest at the bottom, where it
            // opens. Tabs stopped on a question come last, nearest the thumb: they make no
            // progress until answered.
            Section(waiting.isEmpty ? "" : "Recent") {
                ForEach(recent.reversed()) { post in
                    NavigationLink(value: post.pane) { PostRow(post: post) }.id(post.id)
                }
            }
            if !waiting.isEmpty {
                Section("Waiting on you") {
                    ForEach(waiting.reversed()) { post in
                        NavigationLink(value: post.pane) { PostRow(post: post) }.id(post.id)
                            .listRowBackground(Color.orange.opacity(0.12))
                    }
                }
            }
        }
        .listStyle(.plain)
        .defaultScrollAnchor(.bottom)
        // The anchor only holds for the first layout, and the posts arrive after it: follow
        // the bottom whenever it changes, as a chat does.
        .onChange(of: bottom, initial: true) { _, bottom in
            if let bottom { proxy.scrollTo(bottom, anchor: .bottom) }
        }
        }
        .safeAreaInset(edge: .top) { ProblemBar() }
        .refreshable { await feed.refresh() }
        .navigationTitle("Feed")
        .navigationDestination(for: Int.self) { ThreadView(pane: $0) }
    }
}

/// Pull requests to triage: swipe right to want one landed, left to call it boring.
struct PrsView: View {
    @Environment(Feed.self) private var feed
    @State private var showBoring = false

    var body: some View {
        let open = feed.prs.filter { $0.verdict == nil }
        let land = feed.prs.filter { $0.verdict == .land }
        let boring = feed.prs.filter { $0.verdict == .boring }
        List {
            if feed.prs.isEmpty {
                ContentUnavailableView("No pull requests", systemImage: "arrow.triangle.pull",
                                       description: Text("None of yours is open, and none asks for your review."))
            }
            if !open.isEmpty { Section("To triage · \(open.count)") { rows(open) } }
            if !land.isEmpty { Section("Want it landed · \(land.count)") { rows(land) } }
            if !boring.isEmpty {
                Section {
                    if showBoring { rows(boring) }
                } header: {
                    Button { showBoring.toggle() } label: {
                        Label("Boring · \(boring.count)", systemImage: showBoring ? "chevron.down" : "chevron.right")
                    }
                }
            }
        }
        .listStyle(.plain)
        .safeAreaInset(edge: .top) { ProblemBar() }
        .refreshable { await feed.refreshPrs() }
        .task { await feed.refreshPrs() }
        .navigationTitle("Pull requests")
        .navigationDestination(for: Int.self) { ThreadView(pane: $0) }
        .navigationDestination(for: Pr.self) { PrView(url: $0.url) }
    }

    private func rows(_ prs: [Pr]) -> some View {
        ForEach(prs) { pr in
            NavigationLink(value: pr) { PrRow(pr: pr) }
            .swipeActions(edge: .leading) {
                Button { Task { await feed.judge(pr, pr.verdict == .land ? nil : .land) } } label: {
                    Label(pr.verdict == .land ? "Untriage" : "Land it", systemImage: "flag.fill")
                }
                .tint(.green)
            }
            .swipeActions(edge: .trailing) {
                Button { Task { await feed.judge(pr, pr.verdict == .boring ? nil : .boring) } } label: {
                    Label(pr.verdict == .boring ? "Untriage" : "Boring", systemImage: "moon.zzz.fill")
                }
                .tint(.gray)
            }
        }
    }
}

extension Pr {
    /// Symbol, colour and spoken label for the CI state.
    var checksLook: (String, Color, String) {
        switch checks {
        case "pass": ("checkmark.circle.fill", .green, "CI green")
        case "fail": ("xmark.circle.fill", .red, "CI red")
        case "pending": ("clock.fill", .orange, "CI running")
        default: ("circle.dashed", .secondary, "No CI")
        }
    }
}

struct PrRow: View {
    let pr: Pr

    private var checks: (String, Color, String) { pr.checksLook }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Image(systemName: checks.0).foregroundStyle(checks.1).accessibilityLabel(checks.2)
                Text(pr.label).font(.subheadline.monospaced()).foregroundStyle(.secondary)
                if !pr.mine {
                    Text("review").font(.caption.bold()).padding(.horizontal, 7).padding(.vertical, 2)
                        .background(.blue.opacity(0.2), in: Capsule())
                }
                if pr.draft { Text("draft").font(.caption).foregroundStyle(.secondary) }
                if pr.review == "APPROVED" { Image(systemName: "hand.thumbsup.fill").foregroundStyle(.green).accessibilityLabel("Approved") }
                if pr.review == "CHANGES_REQUESTED" { Image(systemName: "exclamationmark.bubble.fill").foregroundStyle(.orange).accessibilityLabel("Changes requested") }
                Spacer()
                if pr.pane != nil { Image(systemName: "terminal").foregroundStyle(.secondary).accessibilityLabel("Has a tab") }
                Text(Post.age(of: Date(timeIntervalSince1970: pr.updated / 1000))).font(.subheadline).foregroundStyle(.secondary)
            }
            Text(pr.title).font(.body).lineLimit(2)
        }
        .padding(.vertical, 4)
    }
}

struct TabsView: View {
    @Environment(Feed.self) private var feed
    @State private var confirmUnpair = false
    @State private var search = ""
    @AppStorage("tabsActiveOnly") private var activeOnly = true

    /// Worth a look now: Claude runs in it, it waits on me, or it had news today.
    private func active(_ tab: TabInfo) -> Bool {
        tab.claude || tab.latest?.isAsk == true || (tab.latest.map { Date().timeIntervalSince($0.date) < 86_400 } ?? false)
    }

    private func matches(_ tab: TabInfo) -> Bool {
        let words = search.trimmingCharacters(in: .whitespaces)
        return words.isEmpty || [tab.name, tab.cwd, tab.latest?.text ?? ""].contains { $0.localizedCaseInsensitiveContains(words) }
    }

    private static func rank(_ entry: (offset: Int, element: TabInfo)) -> (Int, Int, Int) {
        (entry.element.latest?.isAsk == true ? 1 : 0, entry.element.latest?.id ?? 0, -entry.offset)
    }

    var body: some View {
        // Tabs waiting on you first, then the freshest news; the quiet ones keep the terminal's order.
        let shown = feed.tabs.enumerated().sorted { Self.rank($0) > Self.rank($1) }.map(\.element)
            .filter { (!activeOnly || active($0)) && matches($0) }
        List(shown) { tab in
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
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Name, folder or news")
        .safeAreaInset(edge: .top) {
            Picker("Show", selection: $activeOnly) {
                Text("Active · \(feed.tabs.filter(active).count)").tag(true)
                Text("All · \(feed.tabs.count)").tag(false)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)
            .padding(.bottom, 6)
            .background(.bar)
        }
        .overlay {
            if shown.isEmpty && !feed.tabs.isEmpty {
                ContentUnavailableView.search(text: search.isEmpty ? "active tabs" : search)
            }
        }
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
        .modifier(OpensPullRequests())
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
            TerminalText(text: Screen.asText(screen?.text ?? ""),
                         fontSize: Screen.fittingFontSize(width: geometry.size.width - 32, columns: screen?.columns ?? 0),
                         zoom: $zoom, following: $following)
        }
        // Sideways, the safe area keeps ~59 pt each side clear for the Dynamic Island: too dear
        // for a terminal. The text runs to the edges, with a margin of its own.
        .ignoresSafeArea(.container, edges: .horizontal)
        .background(.black)
        .overlay(alignment: .top) { ProblemBar() }
        .safeAreaInset(edge: .bottom) { Composer(pane: pane) }
        .modifier(OpensPullRequests())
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
    static let blockLines = 60
    let text: String
    let fontSize: Double
    @Binding var zoom: Double
    @Binding var following: Bool

    func makeCoordinator() -> Coordinator { Coordinator() }

    /// White on black, with every address underlined in blue: a tap on one follows it.
    static func styled(_ text: String, font: UIFont) -> NSAttributedString {
        let out = NSMutableAttributedString(string: text, attributes: [.font: font, .foregroundColor: UIColor.white])
        for (range, _) in Links.find(in: text) {
            out.addAttributes([.foregroundColor: UIColor.systemBlue, .underlineStyle: NSUnderlineStyle.single.rawValue], range: NSRange(range, in: text))
        }
        return out
    }

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.delegate = context.coordinator
        scroll.addGestureRecognizer(UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:))))
        scroll.minimumZoomScale = Self.zoomRange.lowerBound
        scroll.maximumZoomScale = Self.zoomRange.upperBound
        scroll.backgroundColor = .black
        scroll.indicatorStyle = .white
        scroll.alwaysBounceVertical = true
        let page = UIView()
        scroll.addSubview(page)
        context.coordinator.page = page
        return scroll
    }

    func updateUIView(_ scroll: UIScrollView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        coordinator.open = context.environment.openURL
        guard let page = coordinator.page else { return }
        let font = UIFont.monospacedSystemFont(ofSize: fontSize, weight: .regular)
        if coordinator.text != text || coordinator.font != font {
            coordinator.text = text
            coordinator.font = font
            // In blocks of lines, each its own layer: one label for all of it is taller than the
            // biggest layer iOS draws (16384 px), and past that it draws nothing, a black screen.
            let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
            let blocks = stride(from: 0, to: max(lines.count, 1), by: Self.blockLines).map {
                lines[$0..<min($0 + Self.blockLines, lines.count)].joined(separator: "\n")
            }
            while coordinator.labels.count < blocks.count {
                let label = UILabel()
                label.numberOfLines = 0
                label.lineBreakMode = .byClipping
                label.textColor = .white
                page.addSubview(label)
                coordinator.labels.append(label)
            }
            var y = 8.0, width = 0.0
            for (index, label) in coordinator.labels.enumerated() {
                label.isHidden = index >= blocks.count
                guard index < blocks.count else { continue }
                label.attributedText = Self.styled(blocks[index], font: font)
                let fits = label.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
                label.frame = CGRect(x: 16, y: y, width: fits.width, height: fits.height)
                y += font.lineHeight * Double(blocks[index].split(separator: "\n", omittingEmptySubsequences: false).count)
                width = max(width, fits.width)
            }
            // The page is laid out unscaled; the scroll view's zoom scales it and sizes the content.
            let unscaled = CGSize(width: width + 32, height: y + 8)
            let scale = scroll.zoomScale
            page.bounds = CGRect(origin: .zero, size: unscaled)
            page.center = CGPoint(x: unscaled.width * scale / 2, y: unscaled.height * scale / 2)
            scroll.contentSize = CGSize(width: unscaled.width * scale, height: unscaled.height * scale)
            coordinator.sharpen(scroll)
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
        var labels: [UILabel] = []
        var text = ""
        var font: UIFont?
        var shown = false
        var open: OpenURLAction?

        /// The address under the finger, if any. The font is fixed-width, so the column is the
        /// distance across over one character's width; the line, the distance down over the line height.
        @objc func tapped(_ tap: UITapGestureRecognizer) {
            guard let page, let font, let open else { return }
            let point = tap.location(in: page)
            guard let label = labels.first(where: { !$0.isHidden && $0.frame.minY <= point.y && point.y < $0.frame.maxY }),
                  let text = label.attributedText?.string else { return }
            let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
            let row = Int((point.y - label.frame.minY) / font.lineHeight)
            let width = ("M" as NSString).size(withAttributes: [.font: font]).width
            guard lines.indices.contains(row), width > 0 else { return }
            let line = String(lines[row]), column = Int((point.x - label.frame.minX) / width)
            for (range, url) in Links.find(in: line) {
                let start = line.distance(from: line.startIndex, to: range.lowerBound)
                if (start..<line.distance(from: line.startIndex, to: range.upperBound)).contains(column) { open(url); return }
            }
        }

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
            for label in labels where !label.isHidden {
                // Never past the biggest layer iOS draws: past it, a black block.
                let most = 16_000 / max(label.bounds.width, label.bounds.height, 1)
                label.contentScaleFactor = min(scroll.zoomScale * scroll.traitCollection.displayScale, most)
                label.setNeedsDisplay()
            }
        }
    }
}

struct Bubble: View {
    let post: Post

    var body: some View {
        VStack(alignment: post.isMine ? .trailing : .leading, spacing: 2) {
            if post.isAsk { NeedsYou() }
            Text(Links.linked(post.text))
                .font(.title3)
                .tint(post.isMine ? .white : nil)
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

/// One pull request read in the app, from the Mac's git-bug store: description, then the
/// conversation oldest first, as on GitHub. GitHub itself is one tap away in the toolbar.
struct PrView: View {
    @Environment(Feed.self) private var feed
    let url: String
    @State private var detail: PrDetail?
    @State private var loaded = false

    var body: some View {
        // The list's copy carries the verdict just given; the detail's is as it was fetched.
        let pr = feed.prs.first { $0.url == url } ?? detail?.pr
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let pr { header(pr) }
                if let detail {
                    if detail.body.isEmpty {
                        Text("No description.").foregroundStyle(.secondary)
                    } else {
                        MarkdownText(detail.body)
                    }
                    if !detail.events.isEmpty {
                        Divider()
                        ForEach(detail.events) { EventCard(event: $0) }
                    }
                } else if loaded {
                    ContentUnavailableView("Not to hand", systemImage: "tray",
                                           description: Text("The Mac's git-bug store does not hold it: its repository is not mirrored, or not synced yet. The compass above opens it on GitHub."))
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .padding()
        }
        .safeAreaInset(edge: .top) { ProblemBar() }
        .refreshable { await load() }
        .task { await load() }
        .modifier(OpensPullRequests())
        .navigationTitle(pr?.label ?? "Pull request")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // Only my list's pull requests take a verdict: the Mac refuses any other.
            if let pr, feed.prs.contains(where: { $0.url == url }) {
                Menu {
                    Button { Task { await feed.judge(pr, pr.verdict == .land ? nil : .land) } } label: {
                        Label(pr.verdict == .land ? "Untriage" : "Land it", systemImage: "flag.fill")
                    }
                    Button { Task { await feed.judge(pr, pr.verdict == .boring ? nil : .boring) } } label: {
                        Label(pr.verdict == .boring ? "Untriage" : "Boring", systemImage: "moon.zzz.fill")
                    }
                } label: { Image(systemName: "flag") }
                    .accessibilityLabel("Triage")
            }
            if let link = URL(string: url) {
                // Straight to the system: through openURL, a pull request's address would come back here.
                Button { UIApplication.shared.open(link) } label: { Image(systemName: "safari") }.accessibilityLabel("Open on GitHub")
            }
        }
    }

    private func load() async {
        detail = await feed.prDetail(url) ?? detail
        loaded = true
    }

    @ViewBuilder private func header(_ pr: Pr) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(pr.title).font(.title2.bold())
            HStack(spacing: 8) {
                let checks = pr.checksLook
                Label(checks.2, systemImage: checks.0).foregroundStyle(checks.1)
                if pr.review == "APPROVED" { Label("Approved", systemImage: "hand.thumbsup.fill").foregroundStyle(.green) }
                if pr.review == "CHANGES_REQUESTED" { Label("Changes asked", systemImage: "exclamationmark.bubble.fill").foregroundStyle(.orange) }
                if pr.draft { Text("draft").foregroundStyle(.secondary) }
                if let state = detail?.state, state == "merged" || state == "closed" {
                    Label(state, systemImage: state == "merged" ? "arrow.triangle.merge" : "xmark.circle")
                        .foregroundStyle(state == "merged" ? .purple : .secondary)
                }
                if pr.verdict == .land { Image(systemName: "flag.fill").foregroundStyle(.green).accessibilityLabel("Want it landed") }
                if pr.verdict == .boring { Image(systemName: "moon.zzz.fill").foregroundStyle(.secondary).accessibilityLabel("Boring") }
            }
            .font(.subheadline)
            Group {
                Text("\(detail?.author ?? (pr.mine ? "you" : "")) · \(pr.branch) → \(detail?.base ?? "…") · \(Post.age(of: Date(timeIntervalSince1970: pr.updated / 1000)))")
                if let labels = detail?.labels, !labels.isEmpty { Text(labels.joined(separator: " · ")) }
            }
            .font(.subheadline.monospaced()).foregroundStyle(.secondary)
            if !pr.mine, feed.prs.contains(where: { $0.url == url }) {
                Text("Asks for your review").font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 3)
                    .background(.blue.opacity(0.2), in: Capsule())
            }
            if let pane = pr.pane {
                NavigationLink(value: pane) { Label("Open its tab", systemImage: "terminal") }
                    .buttonStyle(.bordered)
            }
        }
    }
}

private struct EventCard: View {
    let event: PrDetail.Event

    private var badge: (String, Color)? {
        switch event.state {
        case "APPROVED": ("hand.thumbsup.fill", .green)
        case "CHANGES_REQUESTED": ("exclamationmark.bubble.fill", .orange)
        default: event.kind == .note ? ("text.line.first.and.arrowtriangle.forward", .secondary) : nil
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                if let badge { Image(systemName: badge.0).foregroundStyle(badge.1) }
                Text(event.who).font(.subheadline.bold())
                if let verdict = event.verdict { Text(verdict).font(.subheadline).foregroundStyle(.secondary) }
                Spacer()
                Text(Post.age(of: event.date)).font(.subheadline).foregroundStyle(.secondary)
            }
            if let place = event.place { Text(place).font(.caption.monospaced()).foregroundStyle(.secondary) }
            if !event.text.isEmpty { MarkdownText(event.text) }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 12))
    }
}

/// GitHub Markdown, block by block; inline marks drawn by Foundation's own parser.
struct MarkdownText: View {
    let blocks: [Markdown.Block]
    init(_ text: String) { blocks = Markdown.blocks(text) }

    private func inline(_ text: String) -> AttributedString {
        Links.linked((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case let .heading(level, text):
                    Text(inline(text)).font(level <= 2 ? .title3.bold() : .headline)
                case let .text(text):
                    Text(inline(text))
                case let .bullet(text, depth, ticked):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let ticked {
                            Image(systemName: ticked ? "checkmark.square.fill" : "square").foregroundStyle(ticked ? .green : .secondary)
                        } else {
                            Text("•")
                        }
                        Text(inline(text))
                    }
                    .padding(.leading, CGFloat(depth) * 16)
                case let .quote(text):
                    Text(inline(text)).foregroundStyle(.secondary).padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(.secondary).frame(width: 3) }
                case let .code(text):
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(text).font(.footnote.monospaced()).padding(10)
                    }
                    .background(.fill.quaternary, in: RoundedRectangle(cornerRadius: 8))
                }
            }
        }
        .textSelection(.enabled)
    }
}

/// Links followed in this screen: a GitHub pull request's opens in the app's own reader, pushed
/// onto this stack; anything else goes to the browser.
struct OpensPullRequests: ViewModifier {
    @State private var pr: String?

    func body(content: Content) -> some View {
        content
            .environment(\.openURL, OpenURLAction { url in
                guard let found = Links.pullRequest(url) else { return .systemAction }
                pr = found
                return .handled
            })
            .navigationDestination(item: $pr) { PrView(url: $0) }
    }
}
