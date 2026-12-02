import CryptoKit
import Foundation

/// The bridge's certificate is self-made, so no authority vouches for it: the app instead
/// accepts exactly the certificate whose fingerprint was in the scanned code.
enum Pin {
    static func fingerprint(of certificate: Data) -> String {
        SHA256.hash(data: certificate).map { String(format: "%02x", $0) }.joined()
    }

    static func matches(certificate: Data, pin: String) -> Bool {
        !pin.isEmpty && fingerprint(of: certificate) == pin.lowercased()
    }
}
