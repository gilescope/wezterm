import Foundation
import Observation
import UIKit

/// Everything the screens show: the pairing, the tabs, the posts, and the last problem.
@MainActor @Observable
final class Feed {
    private(set) var pairing: Pairing?
    private(set) var tabs: [TabInfo] = []
    private(set) var posts: [Post] = []
    private(set) var problem: String?
    private(set) var prs: [Pr] = []
    private var client: Client?
    /// Org pictures, fetched once per run; an org with none stays nil and keeps its initial.
    private(set) var avatars: [String: UIImage] = [:]
    @ObservationIgnored private var asked: Set<String> = []

    init(pairing: Pairing? = Keychain.load()) {
        if let pairing { use(pairing) }
    }

    private func use(_ pairing: Pairing) {
        self.pairing = pairing
        client = Client(pairing: pairing)
    }

    func pair(_ pairing: Pairing) {
        Keychain.save(pairing)
        use(pairing)
        Task { await refresh() }
    }

    func unpair() {
        Keychain.save(nil)
        pairing = nil
        client = nil
        tabs = []
        posts = []
        problem = nil
    }

    func refresh() async {
        guard let client else { return }
        do {
            async let tabs = client.tabs()
            async let fresh = client.posts(after: posts.first?.id ?? 0)
            self.tabs = try await tabs
            posts = Post.merge(posts, with: try await fresh)
            problem = nil
        } catch is CancellationError {
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Can't reach the Mac. Same wifi? Is the bridge running?"
        }
    }

    /// Refreshes for as long as the calling view is on screen.
    func keepFresh() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(10))
        }
    }

    /// The org picture for a tab, fetching it the first time it is wanted.
    func avatar(forPane pane: Int) -> UIImage? {
        guard let org = tabs.first(where: { $0.pane == pane })?.org else { return nil }
        if let image = avatars[org] { return image }
        if let client, asked.insert(org).inserted {
            Task {
                if let data = try? await client.bytes("/v1/orgs/\(org)/avatar"), let image = UIImage(data: data) { avatars[org] = image }
            }
        }
        return nil
    }

    func posts(in pane: Int) -> [Post] { posts.filter { $0.pane == pane } }

    func send(_ text: String, to pane: Int) async -> Bool {
        guard let client else { return false }
        do {
            posts = Post.merge(posts, with: [try await client.send(text, to: pane)])
            problem = nil
            return true
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Not sent: can't reach the Mac."
            return false
        }
    }

    func watch(_ pane: Int, on: Bool) async {
        guard let client else { return }
        do {
            let watched = try await client.watch(pane, on: on)
            if let index = tabs.firstIndex(where: { $0.pane == pane }) { tabs[index].watched = watched }
            problem = nil
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Not changed: can't reach the Mac."
        }
    }

    func refreshPrs() async {
        guard let client else { return }
        do {
            prs = try await client.prs()
            problem = nil
        } catch is CancellationError {
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Can't reach the Mac."
        }
    }

    /// Boring, land, or nil to take the verdict back. Shown at once; put right if the Mac refuses.
    func judge(_ pr: Pr, _ verdict: Pr.Verdict?) async {
        guard let client, let index = prs.firstIndex(of: pr) else { return }
        prs[index].verdict = verdict
        do {
            try await client.judge(pr.url, verdict)
            problem = nil
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Not saved: can't reach the Mac."
            await refreshPrs()
        }
    }

    /// One pull request in full; nil, with the problem said, when the Mac cannot be reached.
    func prDetail(_ url: String) async -> PrDetail? {
        guard let client else { return nil }
        do {
            let detail = try await client.prDetail(url)
            problem = nil
            return detail
        } catch is CancellationError {
            return nil
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Can't reach the Mac."
            return nil
        }
    }

    /// The tab's terminal as text; nil, with the problem said, when the Mac cannot be reached.
    func screen(of pane: Int) async -> Screen? {
        guard let client else { return nil }
        do {
            let screen = try await client.screen(of: pane)
            problem = nil
            return screen
        } catch is CancellationError {
            return nil
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Can't reach the Mac."
            return nil
        }
    }

    /// Whether a reaction to this post can be delivered: Claude must be running in its tab.
    func canReact(to post: Post) -> Bool {
        !post.isMine && tabs.contains { $0.pane == post.pane && $0.claude }
    }

    func react(_ emoji: String, to post: Post) async {
        guard let client else { return }
        do {
            posts = Post.merge(posts, with: [try await client.react(emoji, to: post.id)])
            problem = nil
        } catch {
            problem = (error as? BridgeError)?.errorDescription ?? "Not sent: can't reach the Mac."
        }
    }
}
