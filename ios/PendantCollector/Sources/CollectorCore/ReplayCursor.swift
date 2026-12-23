import Foundation

/// Observed replay coverage is separate from saved/deletable coverage. A read
/// failure proves traversal only; it never proves custody of the missing audio.
public struct ReplayCursor:Codable,Equatable,Sendable {
    public let first:UInt64
    public let goal:UInt64
    public let startedAt:Date
    public private(set) var observed=PageCoverage()
    public private(set) var observedCount:UInt64=0
    public private(set) var lastProgressAt:Date
    public private(set) var liveThrough:UInt64?
    public private(set) var lastLiveAt:Date?
    public private(set) var liveReceipts=0
    public init?(first:UInt64,goal:UInt64,at now:Date) {
        guard first<=goal,goal<UInt32.max else{return nil}
        self.first=first;self.goal=goal;self.startedAt=now;self.lastProgressAt=now
    }
    public var complete:Bool {observedCount==goal-first+1}
    /// Only enables the store's existing durable provisional-origin check.
    /// It does not declare page zero saved or authorize its deletion.
    public var completedAfterProvisionalZero:Bool {
        first==0 && goal>0 && observedCount==goal && !observed.ranges.contains(where:{$0.contains(0)})
    }
    public var awaitingReplayObservations:Bool {!complete && !completedAfterProvisionalZero}
    public var nextPage:UInt64? {observed.missing(in:first...goal).first?.lowerBound}
    /// Only first observations within the frozen replay range advance backfill.
    @discardableResult public mutating func receive(_ page:UInt64,at now:Date)->Bool {
        if page>goal {
            liveThrough=max(liveThrough ?? page,page);lastLiveAt=now;liveReceipts += 1
            return false
        }
        guard page>=first,!observed.ranges.contains(where:{$0.contains(page)}) else{return false}
        observed.insert(page...page);observedCount += 1;lastProgressAt=now;return true
    }
    public func stopReason(at now:Date,savesDrained:Bool,remainingMissing:[ClosedRange<UInt64>]?=nil)->String? {
        // A local inventory says which bytes still need an attempt. Already saved
        // ranges do not need another traversal. Errors prove an attempt, not custody.
        if savesDrained,let remainingMissing {
            let scoped=remainingMissing.compactMap { range -> ClosedRange<UInt64>? in
                let low=max(first,range.lowerBound),high=min(goal,range.upperBound)
                return low<=high ? low...high:nil
            }
            if (!scoped.isEmpty || !complete),
               scoped.allSatisfy({observed.missing(in:$0).isEmpty}) {return "missing_ranges_checked"}
        }
        if complete,savesDrained {return "range_replayed"}
        if now.timeIntervalSince(lastProgressAt)>=35 {return "no_forward_progress"}
        return nil
    }
}

public struct TransferCursorSnapshot:Codable,Sendable {
    public let observedAt:Date
    public let backfillActive:Bool
    public let backfill:ReplayCursor?
    public let liveThrough:UInt64?
    public let lastLiveAt:Date?
    public init(observedAt:Date,backfillActive:Bool,backfill:ReplayCursor?,liveThrough:UInt64?,lastLiveAt:Date?) {
        self.observedAt=observedAt;self.backfillActive=backfillActive;self.backfill=backfill
        self.liveThrough=liveThrough;self.lastLiveAt=lastLiveAt
    }
}
