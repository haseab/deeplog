import Foundation

/// A bounded, expiring maintenance authorization, supplied privately on-device.
/// This never advances a durability or transcription checkpoint.
public struct ManualCleanup:Codable,Sendable {
    public let id:String
    public let pendant:String
    public let stream:String
    public let first:UInt64
    public let last:UInt64
    public let expiresAtMs:Double
    public var automatic:Bool?=nil
    public var lastCommand:UInt64?=nil
    public var commandAt:Date?=nil
    public var attempts:Int=0
    public var observedOldest:UInt64?=nil
    public var outcome:String?=nil
    public var completedAt:Date?=nil

    public enum Step:Equatable,Sendable {case delete(UInt64),waiting,finished,failed}
    public var valid:Bool {
        UUID(uuidString:id) != nil && UUID(uuidString:pendant) != nil && UUID(uuidString:stream) != nil &&
        first<=last && last<UInt32.max && last-first<499 && expiresAtMs.isFinite
    }
    public mutating func step(oldest:UInt64,at now:Date,savedAuthorizedPages:Bool)->Step {
        if outcome != nil {return outcome=="complete" ? .finished:.failed}
        func failed(_ reason:String)->Step {outcome=reason;completedAt=now;return .failed}
        guard valid,expiresAtMs>now.timeIntervalSince1970*1000,
              expiresAtMs<=now.addingTimeInterval(1800).timeIntervalSince1970*1000 else{return failed("invalid_or_expired")}
        guard !savedAuthorizedPages else{return failed("authorized_page_now_saved")}
        guard oldest>=first,oldest<=last+1,
              observedOldest.map({oldest >= $0}) ?? true else{return failed("unexpected_oldest")}
        if let previous=lastCommand {
            guard oldest<=previous+1 else{return failed("unexpected_release_range")}
        }else if oldest != first {return failed("initial_oldest_changed")}
        observedOldest=oldest
        if oldest==last+1 {outcome="complete";completedAt=now;return .finished}
        if lastCommand==oldest {
            if let commandAt,now.timeIntervalSince(commandAt)<3 {return .waiting}
            guard attempts<3 else{return failed("release_not_confirmed")}
            attempts+=1
        }else{attempts=1}
        lastCommand=oldest;commandAt=now
        return .delete(oldest)
    }
}
