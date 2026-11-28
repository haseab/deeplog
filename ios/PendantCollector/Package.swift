// swift-tools-version: 6.0
import PackageDescription
let package = Package(name:"PendantCollector", platforms:[.macOS(.v14),.iOS(.v17)],
 products:[.library(name:"CollectorCore",targets:["CollectorCore"])],
 targets:[.target(name:"CollectorCore"),.testTarget(name:"CollectorCoreTests",dependencies:["CollectorCore"])],
 swiftLanguageModes:[.v5])
