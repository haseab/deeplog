import Foundation

public struct TransferMinute:Codable,Equatable,Sendable,Identifiable {
    public let id:Int64
    public var saved:Int
    public var replayed:Int
    public var total:Int {saved+replayed}
    public var date:Date {Date(timeIntervalSince1970:Double(id)*60)}
}

/// Counts successful page-store receipts, never raw notifications or queued saves.
/// Replay is transport activity, not additional audio or newly durable coverage.
public struct TransferActivity:Codable,Equatable,Sendable {
    public private(set) var startedAt:Date
    public private(set) var lastReceivedAt:Date?
    public private(set) var lastSavedAt:Date?
    public private(set) var revision:UInt64=0
    private var minutes:[TransferMinute]=[]
    public init(now:Date=Date()){startedAt=now}
    private static func minute(_ at:Date)->Int64 {Int64(floor(at.timeIntervalSince1970/60))}
    public mutating func record(inserted:Bool,at:Date=Date()) {
        // A backwards clock change starts a new observation period.
        if let lastReceivedAt,at<lastReceivedAt {
            minutes=[];startedAt=at;self.lastReceivedAt=nil;lastSavedAt=nil
        }
        let minute=Self.minute(at)
        minutes.removeAll{$0.id<minute-59 || $0.id>minute}
        if let index=minutes.firstIndex(where:{$0.id==minute}) {
            if inserted {minutes[index].saved+=1}else{minutes[index].replayed+=1}
        }else{minutes.append(TransferMinute(id:minute,saved:inserted ? 1:0,replayed:inserted ? 0:1))}
        lastReceivedAt=at
        if inserted {lastSavedAt=at}
        revision+=1
    }
    public func buckets(now:Date=Date())->[TransferMinute] {
        let end=Self.minute(now),byMinute=Dictionary(minutes.map{($0.id,$0)},uniquingKeysWith:{$1})
        return ((end-59)...end).map{byMinute[$0] ?? TransferMinute(id:$0,saved:0,replayed:0)}
    }
    public func isTracked(_ bucket:TransferMinute)->Bool {bucket.date.addingTimeInterval(60)>startedAt}
    public var valid:Bool {
        minutes.count<=60 && Set(minutes.map(\.id)).count==minutes.count && minutes.allSatisfy{$0.saved>=0 && $0.replayed>=0}
    }
}
