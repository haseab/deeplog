import Foundation

/// Page counters describe verified custody, never an assumed audio duration.
public struct CollectionProgress: Equatable, Sendable {
    public let retainedPages: UInt64?
    public let pagesToDownload: UInt64?
    public let lastCompletePage: UInt64?
    public init(oldest: UInt64, newest: UInt64?, free: UInt64?, total: UInt64?, savedThrough: UInt64?, missingPages: UInt64? = nil) {
        if let free, let total, free <= total { retainedPages = total - free }
        else { retainedPages = newest.flatMap { $0 >= oldest ? $0 - oldest : nil } }
        // Firmware's newest counter points at the current, still-open page.
        lastCompletePage = newest.flatMap { $0 > oldest ? $0 - 1 : nil }
        if let lastCompletePage {
            let next = max(oldest, savedThrough.map { $0 + 1 } ?? oldest)
            pagesToDownload = missingPages ?? (next <= lastCompletePage ? lastCompletePage - next + 1 : 0)
        } else { pagesToDownload = newest == nil ? nil : 0 }
    }
}

public struct UploadRetry: Codable, Equatable, Sendable {
    public var attempts: Int
    public var after: Date
    public init(attempts: Int, now: Date, retryAfter: TimeInterval? = nil) {
        self.attempts = min(max(attempts, 1), 20)
        let backoff = min(1800, 5 * pow(2, Double(min(self.attempts - 1, 9))))
        after = now.addingTimeInterval(max(backoff, min(retryAfter ?? 0, 86400)))
    }
    public func isDue(at now: Date) -> Bool { now >= after }
}

public enum UploadPolicy {
    public static func request(base: URL, token: String, cellular: Bool) -> URLRequest {
        var request = URLRequest(url: base.appendingPathComponent("api/archive/chunks"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.allowsCellularAccess = cellular
        request.allowsExpensiveNetworkAccess = cellular
        request.allowsConstrainedNetworkAccess = cellular
        request.timeoutInterval = 60
        return request
    }
}
