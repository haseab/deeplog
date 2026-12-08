import Foundation

/// Receipt freshness must never be used as proof of complete recording coverage.
public enum CollectionFeedback {
    public static func idleQueueLabel(pendantPages:UInt64?,pendantFresh:Bool,phoneWaiting:Bool=false)->String {
        guard pendantFresh,let pendantPages else{return "Checking Pendant"}
        if pendantPages>0{return "Waiting for Pendant"}
        if phoneWaiting{return "Waiting for upload"}
        return "Queue empty"
    }
    public static func stale(_ observedAt:Date?,now:Date,after:TimeInterval=45)->Bool {
        guard let observedAt else{return true}
        let age=now.timeIntervalSince(observedAt)
        return age<0 || age>after
    }
    public static func recordingLag(confirmedThrough:Date?,oldestPending:Date?,now:Date)->RecordingLag? {
        let boundary=confirmedThrough.flatMap{$0<=now ? $0:nil}
        let pending=oldestPending.flatMap{$0<=now ? $0:nil}
        if let pending,boundary.map({pending<$0}) ?? true {
            return RecordingLag(since:pending,seconds:now.timeIntervalSince(pending),isPendingStart:true)
        }
        guard let boundary else{return nil}
        return RecordingLag(since:boundary,seconds:now.timeIntervalSince(boundary),isPendingStart:false)
    }
    public static func processingProblem(_ code:String)->String {
        switch code {
        case "database_unavailable":return "The server database is unavailable. Processing will retry; uploaded source audio is retained."
        case "provider_request_failed":return "Speech recognition could not complete. The server will retry saved audio."
        default:return "Server processing encountered an error. Saved source audio remains available for recovery."
        }
    }
    public static func summary(connected:Bool,paused:Bool,saving:Int,devicePages:UInt64?,serverError:Bool,serverFresh:Bool,processingEnabled:Bool?=nil,workerAvailable:Bool?=nil)->String {
        if paused{return "Collection paused by you"}
        if serverFresh && processingEnabled==false{return "Server transcription paused"}
        if serverFresh && workerAvailable==false{return "Server processor is not responding"}
        if saving>512{return "Phone saving cannot keep up"}
        if serverFresh && serverError{return "Server processing needs attention"}
        if !connected{return "Waiting for Bluetooth connection"}
        if saving>0{return "Saving recordings on this phone"}
        if let devicePages,devicePages>0{return "Catching up from Pendant storage"}
        if devicePages==nil{return "Checking retained recordings"}
        if !serverFresh{return "Checking server progress"}
        return "Connected · checking recording continuity"
    }
}

public struct DiagnosticEvent:Codable,Equatable,Sendable {
    public let at:String
    public let radio:String
    public let connected:Bool
    public let collecting:Bool
    public let diagnostics:CollectionDiagnostics?
}

public struct RecordingLag:Equatable,Sendable {
    public let since:Date
    public let seconds:TimeInterval
    public let isPendingStart:Bool
}
