import Foundation
import Security

private struct VerdictReply: Decodable { var url: String }

struct BridgeError: LocalizedError {
    var errorDescription: String?
}

/// Talks to the bridge over TLS, trusting only the certificate named in the pairing.
final class Client: NSObject, URLSessionDelegate, @unchecked Sendable {
    let pairing: Pairing
    private var session: URLSession!

    init(pairing: Pairing) {
        self.pairing = pairing
        super.init()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge)
        async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              Pin.matches(certificate: SecCertificateCopyData(leaf) as Data, pin: pairing.pin)
        else { return (.cancelAuthenticationChallenge, nil) }
        return (.useCredential, URLCredential(trust: trust))
    }

    /// Raw bytes from the bridge, e.g. an org's picture.
    func bytes(_ path: String) async throws -> Data {
        guard let url = pairing.url(path: path, query: [:]) else { throw BridgeError(errorDescription: "Bad address.") }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw BridgeError(errorDescription: "No picture.") }
        return data
    }

    private func call<Reply: Decodable>(_ path: String, query: [String: String] = [:], body: Data? = nil) async throws -> Reply {
        guard let url = pairing.url(path: path, query: query) else { throw BridgeError(errorDescription: "Bad address.") }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            let reason = (try? JSONDecoder().decode(Failure.self, from: data))?.error ?? "status \(status)"
            throw BridgeError(errorDescription: status == 401 ? "The Mac no longer accepts this pairing. Pair again." : "The Mac said: \(reason)")
        }
        return try JSONDecoder().decode(Reply.self, from: data)
    }

    func tabs() async throws -> [TabInfo] { (try await call("/v1/tabs") as TabList).tabs }

    func posts(after: Int = 0) async throws -> [Post] {
        (try await call("/v1/posts", query: after > 0 ? ["after": String(after)] : [:]) as PostList).posts
    }

    func send(_ text: String, to pane: Int) async throws -> Post {
        let body = try JSONEncoder().encode(["text": text])
        return (try await call("/v1/tabs/\(pane)/message", body: body) as Sent).post
    }

    func watch(_ pane: Int, on: Bool) async throws -> Bool {
        let body = try JSONEncoder().encode(["on": on])
        return (try await call("/v1/tabs/\(pane)/watch", body: body) as Watching).watched
    }

    func prs() async throws -> [Pr] { (try await call("/v1/prs") as PrList).prs }

    func prDetail(_ url: String) async throws -> PrDetail { try await call("/v1/prs/detail", query: ["url": url]) }

    func judge(_ url: String, _ verdict: Pr.Verdict?) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["url": url, "verdict": verdict?.rawValue ?? NSNull()])
        let _: VerdictReply = try await call("/v1/prs/verdict", body: body)
    }

    func screen(of pane: Int) async throws -> Screen { try await call("/v1/tabs/\(pane)/screen") }

    func react(_ emoji: String, to post: Int) async throws -> Post {
        let body = try JSONEncoder().encode(["emoji": emoji])
        return (try await call("/v1/posts/\(post)/react", body: body) as Sent).post
    }
}
