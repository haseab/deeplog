import Foundation

/// A temporary transfer fault must never become an intentional user pause.
public struct CollectionControl:Equatable,Sendable {
    public private(set) var pausedByUser:Bool
    public private(set) var retryAfter:Date?
    public init(pausedByUser:Bool=false){self.pausedByUser=pausedByUser}
    public var wantsCollection:Bool {!pausedByUser}
    public func mayTransfer(at now:Date,bluetoothOn:Bool=true)->Bool {
        bluetoothOn && wantsCollection && (retryAfter.map{now >= $0} ?? true)
    }
    public func mayConnect(knownDevice:Bool,signedIn:Bool)->Bool { wantsCollection && (knownDevice || signedIn) }
    public mutating func start(){pausedByUser=false;retryAfter=nil}
    public mutating func pause(){pausedByUser=true;retryAfter=nil}
    public mutating func storageFailure(at now:Date){retryAfter=now.addingTimeInterval(30)}
    public mutating func clearRetry(){retryAfter=nil}
}
public struct CollectionDiagnostics:Codable,Equatable,Sendable {
    public let manuallyPaused:Bool
    public let transferActive:Bool
    public let pendingUploads:Int
    public let pendingAudioSeconds:Double?
    public let activeUploads:Int
    public let scheduledUploads:Int
    public let nextUploadRetryAt:String?
    public let collectionRetryAt:String?
    public let uploadProblem:String?
    public let issue:String
    public let saveFailure:String?
    public var captureFaultCode:String?=nil
    public var captureFaultAt:String?=nil
    public var latestCapturedAudioAt:String?=nil
    public var savingPages:Int?=nil
    public var peakSavingPages:Int?=nil
    public var lastPageSaveMilliseconds:Double?=nil
    public var lastPageStoreMilliseconds:Double?=nil
    public var lastPageQueueMilliseconds:Double?=nil
    public var duplicatePages:Int?=nil
    public var uploadHandoffs:Int?=nil
    public var missingPages:UInt64?=nil
    public var firstMissingPage:UInt64?=nil
    public var firstMissingRangePages:UInt64?=nil
    public var automaticDiscardLimit:UInt64?=nil
    public var unreadableCompletePasses:Int?=nil
    public var unreadableReconnectSeen:Bool?=nil
}
