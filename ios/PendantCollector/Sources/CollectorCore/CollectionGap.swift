import Foundation

public struct CollectionGap: Codable, Sendable, Equatable {
    public let previousStreamId: String
    public let firstMissingPage: UInt64
    public let lastMissingPage: UInt64
    public let observedAt: String
}

struct SavedCollectionGap: Codable, Sendable {
    let streamId: String
    let firstPage: UInt64
    let gap: CollectionGap
}

