// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PigCore",
    platforms: [
        .iOS(.v17),
        .macOS(.v14)
    ],
    products: [
        .library(name: "PigProtocol", targets: ["PigProtocol"]),
        .library(name: "PigCrypto", targets: ["PigCrypto"]),
        .library(name: "PigTransport", targets: ["PigTransport"]),
        .library(name: "PigStore", targets: ["PigStore"])
    ],
    targets: [
        .target(
            name: "PigProtocol"
        ),
        .target(
            name: "PigCrypto"
        ),
        .target(
            name: "PigTransport",
            dependencies: ["PigProtocol", "PigCrypto"]
        ),
        .target(
            name: "PigStore",
            dependencies: ["PigProtocol", "PigCrypto", "PigTransport"]
        ),
        .testTarget(
            name: "PigCoreTests",
            dependencies: ["PigProtocol", "PigCrypto", "PigTransport", "PigStore"]
        )
    ]
)
