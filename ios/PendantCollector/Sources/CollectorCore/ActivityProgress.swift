import Foundation

public struct ActivityBucket: Codable, Equatable, Sendable, Identifiable {
    public let at: String
    public let uploadedSeconds: Double
    public let processedSeconds: Double
    public var id: String { at }
}
public struct ConfirmedActivity: Codable, Equatable, Sendable {
    public let sampledAt: String
    public let from: String
    public let uploadedSeconds: Double
    public let processedSeconds: Double
    public let uploadedLastHourSeconds: Double
    public let processedLastHourSeconds: Double
    public let unmeasuredRecordings: Int
    public let buckets: [ActivityBucket]
}
public enum AudioTime {
    public static func text(_ seconds: Double) -> String {
        guard seconds.isFinite,seconds>=0 else { return "Unknown" }
        if seconds>0 && seconds<1 {return "<1s"}
        let value=Int(min(seconds,Double(Int.max/2)).rounded(.down))
        if value<60 {return "\(value)s"}
        if value<3600 {return value%60==0 ? "\(value/60)m":"\(value/60)m \(value%60)s"}
        return value%3600<60 ? "\(value/3600)h":"\(value/3600)h \((value%3600)/60)m"
    }
    public static func isReceiving(last: Date?, now: Date) -> Bool {
        guard let last else {return false}
        return (0...6).contains(now.timeIntervalSince(last))
    }
}
public struct PendingAudio: Sendable {
    public let seconds: Double?
    public let hasRecordings: Bool
}

