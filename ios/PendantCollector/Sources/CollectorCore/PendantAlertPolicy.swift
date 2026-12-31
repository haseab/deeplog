import Foundation

enum PendantAlert: String, CaseIterable, Codable {
    case stalledImport, capture, storage, battery, upload

    var title: String {
        switch self {
        case .stalledImport: return "Import stalled"
        case .capture: return "Recording interrupted"
        case .storage: return "Storage nearly full"
        case .battery: return "Low battery"
        case .upload: return "Upload stalled"
        }
    }

    var identifier: String {
        switch self {
        case .capture: return "pendant.capture.failure"
        case .storage: return "pendant.storage.warning"
        default: return "pendant." + rawValue
        }
    }

    func message(level: Int) -> String {
        switch self {
        case .stalledImport: return "Recordings are waiting on your Pendant. No new audio has reached this phone for 30 minutes. Check the connection."
        case .capture: return "Your Pendant reported a recording problem. Open Pendant to check audio capture."
        case .battery: return "Pendant battery is at or below \(level == 2 ? 5 : 20)%. Connect it to power."
        case .upload: return "No upload has finished for an hour. More recordings are waiting on your Pendant. Check the phone’s internet connection."
        case .storage:
            if level == 3 { return "Pendant storage is full. New audio may be missing. Check sync now." }
            if level == 2 { return "Pendant storage is at least 98% full. Check sync now to avoid losing recordings." }
            return "Pendant storage is at least 90% full. Check sync before recording stops."
        }
    }

    static func storageLevel(used: UInt64?, total: UInt64?) -> Int? {
        guard let used, let total, total > 0 else { return nil }
        let ratio = Double(used) / Double(total)
        return used >= total ? 3 : ratio >= 0.98 ? 2 : ratio >= 0.9 ? 1 : 0
    }
}

struct PendantAlertPolicy: Codable, Equatable {
    private var waitingSince: Date?
    var hasBacklog: Bool { waitingSince != nil }
    private var queuedSince: Date?
    private var stoppedSince: Date?
    private var sawActive = false
    private var lastStatus: Date?
    private var lastRecording: Date?

    // Nil means no reliable observation. Zero resolves an existing incident.
    static func batteryLevel(_ battery: Wire.Battery) -> Int? {
        if battery.percent > 20 || battery.charging || battery.chargeStatus == .full { return 0 }
        guard battery.chargeStatus == .notCharging else { return nil }
        return battery.percent <= 5 ? 2 : 1
    }

    mutating func queue(waiting: Bool, lastUpload: Date?, now: Date) {
        queuedSince = waiting ? Self.start(queuedSince, lastUpload, now) : nil
    }

    private static func start(_ since: Date?, _ progress: Date?, _ now: Date) -> Date {
        min(now, max(since ?? now, progress ?? .distantPast))
    }

    mutating func observe(missing: UInt64?, recording: UInt64?, lastImport: Date?,
                          queueFresh: Bool, now: Date) -> (importLevel: Int?, uploadLevel: Int?, stopped: Bool?) {
        if CollectionFeedback.stale(lastStatus, now: now, after: 180) {
            stoppedSince = nil
            sawActive = false
            lastRecording = nil
        }
        var stopped: Bool?
        if let recording {
            lastStatus = now
            if recording == 1 || recording == 2 {
                sawActive = true
                stoppedSince = nil
                stopped = false
                if recording == 1 { lastRecording = now }
            } else if recording == 0 && sawActive {
                stoppedSince = stoppedSince ?? now
                stopped = now.timeIntervalSince(stoppedSince ?? now) >= 120
            }
        }
        guard let missing else { return (nil, nil, stopped) }
        if missing == 0 {
            waitingSince = nil
            return (0, 0, stopped)
        }
        // Silence must not start an import timer or clear a reported stall.
        let active = !CollectionFeedback.stale(lastRecording, now: now, after: 180)
        let start = Self.start(waitingSince, lastImport, now)
        if active { waitingSince = start }
        let stalled = now.timeIntervalSince(start) >= 1800
        let importLevel: Int? = stalled && (!active || recording == 0) ? nil : (stalled ? 1 : 0)
        let upload = queuedSince.map { now.timeIntervalSince($0) >= 3600 } ?? false
        return (importLevel, queueFresh ? (upload ? 1 : 0) : nil, stopped)
    }
}

struct AlertIncidents: Codable, Equatable {
    private var delivered: [String: Int] = [:]

    func shouldSend(_ alert: PendantAlert, level: Int) -> Bool {
        level > (delivered[alert.rawValue] ?? 0)
    }

    mutating func mark(_ alert: PendantAlert, level: Int) {
        delivered[alert.rawValue] = level > 0 ? level : nil
    }
}
