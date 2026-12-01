import Foundation

/// Where the bridge is and how to prove ourselves to it, as scanned from its QR code.
struct Pairing: Codable, Equatable {
    var host: String
    var port: Int
    var token: String
    /// SHA-256 of the bridge's certificate, hex. The only certificate the app will talk to.
    var pin: String

    init(host: String, port: Int, token: String, pin: String) {
        self.host = host
        self.port = port
        self.token = token
        self.pin = pin
    }

    /// `tabfeed://pair?host=…&port=…&token=…&pin=…`; nil for anything else.
    init?(link: String) {
        guard let parts = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme == "tabfeed", parts.host == "pair" else { return nil }
        var fields: [String: String] = [:]
        for item in parts.queryItems ?? [] { fields[item.name] = item.value }
        guard let host = fields["host"], !host.isEmpty,
              host.allSatisfy({ $0.isLetter || $0.isNumber || ".-:".contains($0) }),
              let port = fields["port"].flatMap(Int.init), (1...65535).contains(port),
              let token = fields["token"], !token.isEmpty,
              let pin = fields["pin"], pin.count == 64, pin.allSatisfy(\.isHexDigit) else { return nil }
        self.init(host: host, port: port, token: token, pin: pin.lowercased())
    }

    func url(path: String, query: [String: String] = [:]) -> URL? {
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = host
        parts.port = port
        parts.path = path
        if !query.isEmpty {
            parts.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        return parts.url
    }
}
