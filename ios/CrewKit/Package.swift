// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "CrewKit",
    platforms: [.iOS(.v17), .macOS(.v14), .macCatalyst(.v17)],
    products: [
        .library(name: "CrewKit", targets: ["CrewKit"]),
    ],
    targets: [
        .target(name: "CrewKit"),
        .testTarget(
            name: "CrewKitTests",
            dependencies: ["CrewKit"],
            resources: [.copy("Fixtures")]
        ),
    ],
    swiftLanguageModes: [.v5]
)
