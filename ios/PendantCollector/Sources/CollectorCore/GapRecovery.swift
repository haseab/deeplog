import Foundation

/// Replay evidence contains counters and error codes only, never audio bytes.
public struct GapReplay: Codable, Equatable, Sendable {
    public let startedAt: Date
    public let firstMissing: UInt64
    public let missingCount: UInt64
    public let goal: UInt64
    public var endedAt: Date?
    public var outcome: String?
    public var firstReceived: UInt64?
    public var highestReceived: UInt64?
    public var lastAdvancedAt: Date?
    public var received = 0
    public var inserted = 0
    public var duplicates = 0
    public var firmwareErrors = 0
    public var rejected = 0
    public var saveErrors = 0
    public var missingRangeReceipts = 0
    public var errors: [GapPageError] = []
    public var cursor:ReplayCursor?
}

public struct GapPageError: Codable, Equatable, Sendable {
    public let observedAt: Date
    public let page: UInt64?
    public let reason: String
    public let firmwareCode: UInt64?
}

/// This policy can only delay batch reads. It never authorizes an ACK, deletion,
/// a new stream origin, or a declaration that missing audio has been lost.
public struct GapRecovery: Codable, Equatable, Sendable {
    public private(set) var revision: UInt64 = 0
    public private(set) var stream: String?
    public private(set) var firstMissing: UInt64?
    public private(set) var missingCount: UInt64 = 0
    public private(set) var unsuccessfulPasses = 0
    public private(set) var retryAt: Date?
    public private(set) var active: GapReplay?
    public private(set) var history: [GapReplay] = []
    public private(set) var recentErrors: [GapPageError] = []
    public private(set) var firmwareErrorCount = 0
    public private(set) var rejectedCount = 0
    public init() {}
    public var last: GapReplay? { history.last }
    public func mayBegin(at now:Date,transferRunning:Bool=false,traversalIncomplete:Bool=false,hasAdditionalMissing:Bool=false)->Bool {
        guard firstMissing != nil,missingCount>0,active == nil,(retryAt.map{now >= $0} ?? true) else{return false}
        // Never restart a healthy stored transfer before its current range drains.
        // An attempted unchanged gap can wait for a natural reconnect while the
        // same transfer keeps collecting new durable recordings at the tail.
        if transferRunning {
            if traversalIncomplete {return false}
            if !hasAdditionalMissing,last?.outcome == "missing_ranges_checked",
               last?.firstMissing == firstMissing,last?.missingCount == missingCount {return false}
        }
        return true
    }
    public mutating func observeGap(stream: String, first: UInt64?, count: UInt64, at now: Date) {
        guard self.stream != stream || firstMissing != first || missingCount != count else { return }
        if active != nil { finish(outcome: self.stream == stream ? "gap_changed" : "stream_changed", at: now) }
        self.stream = stream; firstMissing = first; missingCount = count
        unsuccessfulPasses = 0; retryAt = nil; revision &+= 1
    }
    @discardableResult public mutating func begin(goal: UInt64, from:UInt64?=nil, at now: Date) -> Bool {
        guard mayBegin(at: now), let firstMissing, missingCount > 0, goal >= firstMissing else { return false }
        active = GapReplay(startedAt: now, firstMissing: firstMissing, missingCount: missingCount, goal: goal)
        active!.cursor=ReplayCursor(first:from ?? firstMissing,goal:goal,at:now)
        retryAt = nil; revision &+= 1; return true
    }
    public mutating func received(page: UInt64, inserted: Bool, at now: Date = Date()) {
        guard active != nil else { return }
        active!.cursor?.receive(page,at:now)
        active!.received += 1
        active!.firstReceived = active!.firstReceived ?? page
        if active!.highestReceived.map({page > $0}) ?? true {active!.lastAdvancedAt=now}
        active!.highestReceived = max(active!.highestReceived ?? page, page)
        if inserted { active!.inserted += 1 } else { active!.duplicates += 1 }
        if page >= active!.firstMissing, page - active!.firstMissing < active!.missingCount { active!.missingRangeReceipts += 1 }
        revision &+= 1
    }
    public mutating func rejected(page: UInt64?, reason: String, firmwareCode: UInt64? = nil, at now: Date = Date()) {
        let error=GapPageError(observedAt:now,page:page,reason:reason,firmwareCode:firmwareCode)
        recentErrors.append(error);recentErrors=Array(recentErrors.suffix(32))
        if reason == "firmware_read_error" {firmwareErrorCount += 1} else {rejectedCount += 1}
        revision &+= 1
        guard active != nil else {return}
        if reason == "firmware_read_error",let page {active!.cursor?.receive(page,at:now)}
        if reason == "firmware_read_error" { active!.firmwareErrors += 1 }
        else if reason == "save_error" { active!.saveErrors += 1 }
        else { active!.rejected += 1 }
        if active!.errors.count < 32 { active!.errors.append(error) }
    }
    public func stopReason(at now: Date, savesDrained: Bool) -> String? {
        guard let active else { return nil }
        if let cursor=active.cursor {return cursor.stopReason(at:now,savesDrained:savesDrained)}
        // A frozen goal prevents continuing live pages from prolonging replay.
        if savesDrained, let highest = active.highestReceived, highest >= active.goal { return "range_replayed" }
        // Bound lack of forward progress, not healthy replay duration. A large
        // retained prefix may take over an hour to reach the frozen end page.
        if now.timeIntervalSince(active.lastAdvancedAt ?? active.startedAt) >= 35 { return "no_forward_progress" }
        return nil
    }
    public mutating func finish(outcome: String, at now: Date) {
        guard var pass = active else { return }
        pass.endedAt = now; pass.outcome = outcome
        history.append(pass); history = Array(history.suffix(8)); active = nil
        if outcome != "gap_changed" && outcome != "stream_changed" && outcome != "app_interrupted" {
            unsuccessfulPasses = min(unsuccessfulPasses + 1, 10)
            if outcome == "missing_ranges_checked" {
                // An unchanged attempted gap stays explicit. Keep live collection
                // running while retries back off to five, fifteen and sixty minutes.
                let delays:[TimeInterval]=[300,900,3600]
                retryAt=now.addingTimeInterval(delays[min(unsuccessfulPasses-1,delays.count-1)])
            }else if unsuccessfulPasses >= 2 {
                retryAt = now.addingTimeInterval(min(300, 60 * pow(2, Double(unsuccessfulPasses - 2))))
            }
        }
        revision &+= 1
    }
    public mutating func resumeAfterLaunch(at now: Date) {
        if active != nil { finish(outcome: "app_interrupted", at: now) }
    }
}
