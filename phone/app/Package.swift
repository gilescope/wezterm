// swift-tools-version:5.9
// Runs the app's plain logic (Tabfeed/Core) under `swift test` on the Mac, no simulator.
// The app itself is built from Tabfeed.xcodeproj, which compiles the same files.
import PackageDescription

let package = Package(
    name: "TabfeedCore",
    platforms: [.macOS(.v14), .iOS(.v17)],
    targets: [
        .target(name: "TabfeedCore", path: "Tabfeed/Core"),
        .testTarget(name: "CoreTests", dependencies: ["TabfeedCore"], path: "Tests/CoreTests"),
    ]
)
