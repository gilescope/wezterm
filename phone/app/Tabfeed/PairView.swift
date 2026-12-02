import SwiftUI
import VisionKit

struct PairView: View {
    @Environment(Feed.self) private var feed
    @State private var pasted = ""
    @State private var refused = false

    private var canScan: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    var body: some View {
        VStack(spacing: 20) {
            Text("Pair with your Mac").font(.largeTitle.bold())
            Text("On the Mac, run the bridge's pair command, then point the camera at the code.")
                .font(.title3).multilineTextAlignment(.center)
            if canScan {
                Scanner { accept($0) }
                    .clipShape(RoundedRectangle(cornerRadius: 20))
                    .frame(maxHeight: 360)
            }
            TextField("or paste the tabfeed:// link", text: $pasted)
                .font(.title3)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(12)
                .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 14))
                .onSubmit { accept(pasted) }
            Button("Pair") { accept(pasted) }
                .font(.title3.bold())
                .buttonStyle(.borderedProminent)
                .disabled(pasted.isEmpty)
            if refused {
                Label("That is not a Tabfeed pairing code.", systemImage: "xmark.octagon").foregroundStyle(.red)
            }
            Spacer()
        }
        .padding(24)
    }

    private func accept(_ link: String) {
        if let pairing = Pairing(link: link) { feed.pair(pairing) } else { refused = true }
    }
}

/// The system's live QR scanner.
private struct Scanner: UIViewControllerRepresentable {
    let found: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Void
        init(found: @escaping (String) -> Void) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case let .barcode(code) in items {
                if let text = code.payloadStringValue { found(text) }
            }
        }
    }
}
