import Foundation

struct WatchRecovery {
    private var last: Date?
    private var attempts = 0
    private var previousReason: String?
    private var previousProgress: Date?

    mutating func begin(_ reason: String, at now: Date, lastAudio: Date?, lastUpload: Date?,
                        missing: UInt64?, pending: Int) -> Bool {
        guard ["upload","import","heartbeat"].contains(reason) else { return false }
        let progress = reason == "upload" ? lastUpload : lastAudio
        if reason != "heartbeat" {
            guard (missing ?? 0) > 0 else { return false }
            if reason == "upload" && pending == 0 { return false }
            if let progress, now.timeIntervalSince(progress) < (reason == "upload" ? 3600 : 1800) { return false }
        }
        if let last, now.timeIntervalSince(last) < 300 { return false }
        if progress != previousProgress || reason != previousReason { attempts = 0 }
        guard attempts < 3 else { return false }
        previousProgress = progress
        previousReason = reason
        last = now
        attempts += 1
        return true
    }
}
