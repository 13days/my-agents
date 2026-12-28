// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "MyAgents",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "MyAgents")
    ]
)
