import Foundation

/// One GATT write at a time. A repeated poll cannot hide an unanswered command.
public struct BluetoothCommandQueue: Sendable {
    public private(set) var active: Wire.Command?
    private var pending: [Wire.Command] = []
    private var deadline: Date?
    private var lastWrittenTransfer:Wire.Command?
    public init() {}
    public mutating func enqueue(_ command: Wire.Command,restartTransfer:Bool=false) {
        if command.isTransferMode {
            let preceding=pending.last(where:{$0.isTransferMode}) ?? active.flatMap{$0.isTransferMode ? $0:nil} ?? lastWrittenTransfer
            if preceding == command {
                guard restartTransfer,active != command,!pending.contains(command) else{return}
            }
        }else if active == command || pending.contains(command) {return}
        pending.append(command)
    }
    public mutating func next(at now: Date) -> Wire.Command? {
        guard active == nil, !pending.isEmpty else { return nil }
        active = pending.removeFirst()
        deadline = now.addingTimeInterval(12)
        return active
    }
    public mutating func completed() -> Wire.Command? {
        let command = active
        if let command,command.isTransferMode {lastWrittenTransfer=command}
        active = nil; deadline = nil
        return command
    }
    public func timedOut(at now: Date) -> Bool { deadline.map { now >= $0 } ?? false }
    public mutating func removePendingAcknowledgements() {
        pending.removeAll { if case .acknowledge = $0 { return true }; return false }
    }
    public mutating func reset() { self = Self() }
}

public enum TransportStage: Equatable, Sendable { case idle, connecting, services, characteristics, notifications, ready }
public enum TransportFault: String, Sendable { case setupTimeout, statusTimeout, recordingTransferStalled }

/// Deadlines are checked on every wake as well as while the app has runtime.
/// A pending CoreBluetooth connection deliberately has no app-level timeout.
public struct TransportRecovery: Sendable {
    public private(set) var stage: TransportStage = .idle
    public private(set) var retryAt: Date?
    private var deadline: Date?
    private var statusDeadline: Date?
    private var readDeadline: Date?
    private var readThrough: UInt64?
    private var replayGoal:UInt64?
    private var receivedThrough:UInt64?
    private var verifiedProgress:UInt64?
    private var failures = 0
    public init() {}
    public mutating func enter(_ stage: TransportStage, at now: Date) {
        self.stage = stage
        switch stage {
        case .services, .characteristics, .notifications: deadline = now.addingTimeInterval(15)
        default: deadline = nil
        }
    }
    public mutating func expectStatus(at now: Date) {
        if statusDeadline == nil { statusDeadline = now.addingTimeInterval(20) }
    }
    public mutating func receivedStatus(at now: Date,transportReady:Bool=true) {
        statusDeadline=nil
        guard transportReady else{return}
        stage = .ready; deadline = nil; statusDeadline = nil
        retryAt = nil; failures = 0
    }
    public mutating func observeRead(lastComplete: UInt64?, savedThrough: UInt64?, verifiedPage:UInt64?=nil, progress:UInt64?=nil, at now: Date) {
        guard let goal = lastComplete, savedThrough.map({ $0 < goal }) ?? true else {
            readDeadline = nil; readThrough = savedThrough; replayGoal=nil;receivedThrough=nil;verifiedProgress=nil;return
        }
        // Replaying thousands of retained duplicates is useful progress even
        // before the first missing page advances contiguous phone custody.
        // Freeze the replay goal so new live pages cannot hide an earlier hole.
        if replayGoal==nil || savedThrough.map({$0 >= (replayGoal ?? goal)})==true {replayGoal=goal}
        let cursor=progress==nil ? verifiedPage.map{min($0,replayGoal ?? goal)}:nil
        let advanced=cursor.map{next in receivedThrough.map{next>$0} ?? true} ?? false
        let countedAdvance=progress.map{next in verifiedProgress.map{next>$0} ?? (next>0)} ?? false
        if readDeadline == nil || advanced || countedAdvance || savedThrough.map({ next in readThrough.map { next > $0 } ?? true }) == true {
            readDeadline = now.addingTimeInterval(35)
        }
        if let cursor {receivedThrough=max(receivedThrough ?? cursor,cursor)}
        readThrough = savedThrough
        if let progress {verifiedProgress=progress}
    }
    public func fault(at now: Date) -> TransportFault? {
        if deadline.map({ now >= $0 }) == true { return .setupTimeout }
        if statusDeadline.map({ now >= $0 }) == true { return .statusTimeout }
        if readDeadline.map({ now >= $0 }) == true { return .recordingTransferStalled }
        return nil
    }
    @discardableResult public mutating func failed(at now: Date) -> Date {
        failures = min(failures + 1, 6)
        let delay = min(30, pow(2, Double(failures - 1)))
        resetLink()
        retryAt = now.addingTimeInterval(delay)
        return retryAt!
    }
    public mutating func reconnectOpportunity(requested:Date,now:Date,inBackground:Bool)->Date {
        if inBackground {retryAt=nil;return now}
        return max(now,requested)
    }
    public mutating func resetLink() {
        stage = .idle; deadline = nil; statusDeadline = nil; readDeadline = nil; readThrough = nil;replayGoal=nil;receivedThrough=nil;verifiedProgress=nil
    }
    public mutating func reset() { self = Self() }
}

/// A GATT write is not proof that the device released storage.
public struct AcknowledgementRecovery: Sendable {
    public private(set) var through: UInt64?
    public private(set) var verifiedThrough:UInt64?
    public private(set) var written = false
    private var deadline: Date?
    private var retryAt: Date?
    private var failures = 0
    public init() {}
    public func mayBegin(at now: Date) -> Bool { through == nil && (retryAt.map { now >= $0 } ?? true) }
    public mutating func begin(through: UInt64, at now: Date) {
        self.through = through; written = false; deadline = now.addingTimeInterval(15)
    }
    // Keep each erase small enough for Bluetooth status and recording to continue.
    // Only a fresh device observation can authorize sending the following batch.
    public mutating func beginBatch(oldest:UInt64,verified:UInt64,at now:Date)->UInt64? {
        guard mayBegin(at:now),oldest<=UInt32.max,verified<UInt32.max else{return nil}
        let target=min(verified,oldest+95)
        begin(through:target,at:now)
        verifiedThrough=verified
        return target
    }
    public mutating func writeSucceeded(at now: Date) {
        guard through != nil else { return }
        written = true; deadline = now.addingTimeInterval(25)
    }
    public func provedThrough(oldest: UInt64) -> UInt64? {
        guard written, let through, oldest > 0 else { return nil }
        return min(through, oldest - 1)
    }
    public mutating func failed(at now: Date) {
        through = nil; verifiedThrough=nil; written = false; deadline = nil
        failures = min(failures + 1, 4)
        retryAt = now.addingTimeInterval(min(30, 3 * pow(2, Double(failures - 1))))
    }
    @discardableResult public mutating func expire(at now: Date) -> Bool {
        guard deadline.map({ now >= $0 }) == true else { return false }
        failed(at: now); return true
    }
    public mutating func confirmed() { self = Self() }
    public mutating func resetLink() { through = nil; verifiedThrough=nil; written = false; deadline = nil }
}

/// Require repeated storage observations before accepting a counter restart.
/// A single late page or stale status must not create a recording epoch.
public struct DeviceCounterRecovery: Sendable {
    public enum Decision: Equatable, Sendable { case unchanged, confirm, restarted }
    private var firstObservation: Date?
    public init() {}
    public mutating func observe(oldest: UInt64, newest: UInt64?, savedBoundary: UInt64?,
                                 first: UInt64? = nil, acknowledged: UInt64? = nil, at now: Date) -> Decision {
        guard let newest, newest >= oldest else { firstObservation=nil; return .unchanged }
        let movedBack = savedBoundary.map{newest<$0} ?? false
        // Initial-origin recovery normalizes a provisional zero to page one.
        // Until the first ACK, firmware may still report oldest == zero.
        let provisionalZero = first==1 && oldest==0 && acknowledged==nil
        let originMovedBack = (first.map{oldest<$0} ?? false) && !provisionalZero
        // A confirmed ACK already proved oldest > acknowledged. Its regression
        // identifies a reset even when the new newest has caught up with history.
        let releaseMovedBack = acknowledged.map{oldest<=$0} ?? false
        guard movedBack || originMovedBack || releaseMovedBack else {
            firstObservation = nil; return .unchanged
        }
        guard let first = firstObservation else {
            firstObservation = now; return .confirm
        }
        guard now.timeIntervalSince(first) >= 2 else { return .confirm }
        firstObservation = nil
        return .restarted
    }
    public mutating func reset() { firstObservation = nil }
}



/// A cloud response may authorize release only in the connection and recording
/// epoch that requested it, after fresh device storage has been verified.
public struct AcknowledgementContext: Sendable {
    public let transport: UInt64
    public let stream: String
    public init(transport:UInt64,stream:String){self.transport=transport;self.stream=stream}
    public func permits(currentTransport:UInt64,currentStream:String?,storageGeneration:UInt64?,
                        verifyingCounters:Bool,newest:UInt64?,through:UInt64)->Bool {
        transport==currentTransport && stream==currentStream && storageGeneration==transport &&
        !verifyingCounters && newest.map{through<$0} == true
    }
}



/// An older async storage read must never revalidate an obsolete observation.
public struct StorageObservationGate: Sendable {
    private var latest:UInt64=0
    private var accepted:UInt64?
    public init() {}
    public var validated:Bool {accepted==latest}
    public mutating func begin()->UInt64 {latest &+= 1;accepted=nil;return latest}
    public func isCurrent(_ observation:UInt64)->Bool {observation==latest}
    @discardableResult public mutating func accept(_ observation:UInt64)->Bool {
        guard isCurrent(observation) else{return false}
        accepted=observation;return true
    }
    public mutating func reset(){self=Self()}
}


extension Wire.Command {
    var isTransferMode:Bool {
        switch self {case .download,.downloadAndLive,.liveOnly,.recordOnly:return true;default:return false}
    }
}
