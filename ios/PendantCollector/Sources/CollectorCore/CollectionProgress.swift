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

struct StorageWatch {
    private var baseline:(stream:String, newest:UInt64, duplicates:Int, since:Date)?
    mutating func warning(stream:String,newest:UInt64,used:UInt64?,total:UInt64?,duplicates:Int,now:Date)->String? {
        if baseline?.stream != stream || baseline?.newest != newest {
            baseline=(stream,newest,duplicates,now)
        }
        if let used,let total,total>0,Double(used)/Double(total)>=0.9 {
            return used>=total ? "Pendant storage is full. New audio may be missing. Check sync now." :
                "Pendant storage is at least 90% full. Check sync before recording stops."
        }
        if let baseline,now.timeIntervalSince(baseline.since)>=600,duplicates-baseline.duplicates>=500 {
            return "Pendant has replayed old pages for 10 minutes without advancing. Check recording and sync."
        }
        return nil
    }
}
