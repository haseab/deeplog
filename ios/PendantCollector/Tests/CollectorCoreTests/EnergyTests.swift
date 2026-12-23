import XCTest
@testable import CollectorCore

final class EnergyTests:XCTestCase {
    private let epoch=Date(timeIntervalSince1970:1_000)
    func testFrequentBluetoothEventsDoNotCreateFrequentCloudRequests() {
        var gate=CloudRequestGate(),status=0,checkpoint=0
        for second in 0..<3600 {
            let now=epoch.addingTimeInterval(Double(second))
            if gate.begin(.status,at:now,inBackground:true,hasWork:true) {status+=1;gate.completed(.status,success:true)}
            if gate.begin(.checkpoint,at:now,inBackground:true,hasWork:true) {checkpoint+=1;gate.completed(.checkpoint,success:true)}
        }
        XCTAssertEqual(status,60);XCTAssertEqual(checkpoint,60)
    }
    func testIdleBackgroundTrafficIsLowerThanActiveAndForeground() {
        var idle=CloudRequestGate(),foreground=CloudRequestGate(),idleCount=0,foregroundCount=0
        for second in 0..<3600 {
            let now=epoch.addingTimeInterval(Double(second))
            if idle.begin(.status,at:now,inBackground:true,hasWork:false) {idleCount+=1}
            if foreground.begin(.status,at:now,inBackground:false,hasWork:true) {foregroundCount+=1}
        }
        XCTAssertEqual(idleCount,12);XCTAssertEqual(foregroundCount,240)
    }
    func testFailedRequestsBackOffInsteadOfRetryingOnEveryCallback() {
        var gate=CloudRequestGate()
        for offset in [0.0,30,90,210] {
            XCTAssertTrue(gate.begin(.checkpoint,at:epoch.addingTimeInterval(offset),inBackground:false,hasWork:true))
            gate.completed(.checkpoint,success:false)
            XCTAssertFalse(gate.begin(.checkpoint,at:epoch.addingTimeInterval(offset+15),inBackground:false,hasWork:true))
        }
        XCTAssertFalse(gate.begin(.checkpoint,at:epoch.addingTimeInterval(449),inBackground:false,hasWork:true))
        XCTAssertTrue(gate.begin(.checkpoint,at:epoch.addingTimeInterval(450),inBackground:false,hasWork:true))
        gate.completed(.checkpoint,success:true)
        XCTAssertTrue(gate.begin(.checkpoint,at:epoch.addingTimeInterval(465),inBackground:false,hasWork:true))
    }
    func testReservationPrecedesNetworkCompletionAndExplicitRefreshWorks() {
        var gate=CloudRequestGate()
        XCTAssertTrue(gate.begin(.status,at:epoch,inBackground:true,hasWork:true))
        XCTAssertFalse(gate.begin(.status,at:epoch.addingTimeInterval(1),inBackground:true,hasWork:true))
        XCTAssertTrue(gate.begin(.checkpoint,at:epoch,inBackground:true,hasWork:true))
        gate.requestRefresh()
        XCTAssertTrue(gate.begin(.status,at:epoch.addingTimeInterval(1),inBackground:false,hasWork:true))
    }
    func testAFileNeverUsesTwoTransportsIncludingAfterAppStateChanges() {
        for background in [true,false] {
            XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:background,hasBackground:true,hasImmediate:false,immediateCount:0),.none)
            XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:background,hasBackground:false,hasImmediate:true,immediateCount:1),.none)
        }
        XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:true,hasBackground:false,hasImmediate:false,immediateCount:0),.background)
        XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:false,hasBackground:false,hasImmediate:false,immediateCount:0),.immediate)
        XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:false,hasBackground:false,hasImmediate:false,immediateCount:2),.none)
    }
    func testThermalPressurePreventsNewTransfersDuringAnAsyncStateChange() {
        for background in [false,true] {
            XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:background,hasBackground:false,hasImmediate:false,immediateCount:0,thermalLimited:true),.none)
        }
    }
    func testBluetoothRuntimeDoesNotWaitForTheSystemQueueUnlessFallbackIsNeeded() {
        XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:false,hasBackground:false,hasImmediate:false,immediateCount:0),.immediate)
        XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:true,hasBackground:false,hasImmediate:false,immediateCount:0),.background)
    }
    func testQueuedUploadHandoffWaitsForCancellationCompletion() {
        XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:false,hasBackground:false,hasImmediate:false,immediateCount:0,handoffPending:true),.none)
        XCTAssertEqual(CollectorEnergy.transport(backgroundFallback:false,hasBackground:false,hasImmediate:false,immediateCount:0,handoffPending:false),.immediate)
    }
    private func audio(_ index:UInt64)->Data {
        let frame=Data([0xb8]+Array(repeating:UInt8(0),count:19))
        let record=Wire.bytes(2,Wire.bytes(4,frame))
        let body=Wire.int(1,1000)+Wire.bytes(3,record)
        return Wire.bytes(2,Wire.int(5,index)+Wire.bytes(6,body))
    }
    func testRepeatedQueueReadsReuseIndexesAndKeepCustodyAcrossUploadAndRestart()async throws {
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:folder)}
        let store=try PageStore(root:folder),stream=try await store.prepare(pendant:"example",first:1)
        for index:UInt64 in 1...3 {_=try await store.append(audio(index),index:index,pendant:"example",stream:stream.id)}
        let first=try await store.pendingAudio();XCTAssertEqual(first.seconds ?? -1,0.06,accuracy:0.00001)
        let initialCount=try await store.localPageCount();XCTAssertEqual(initialCount,3)
        let baseline=await store.ioStatistics
        for _ in 0..<50 {
            let waiting=try await store.pendingAudio();XCTAssertEqual(waiting.seconds,first.seconds)
            let count=try await store.localPageCount();XCTAssertEqual(count,3)
            let through=try await store.savedThrough(pendant:"example",stream:stream.id);XCTAssertEqual(through,3)
            _=try await store.pending()
        }
        let repeated=await store.ioStatistics;XCTAssertEqual(repeated,baseline)
        _=try await store.append(audio(4),index:4,pendant:"example",stream:stream.id)
        let added=try await store.pendingAudio();XCTAssertEqual(added.seconds ?? -1,0.08,accuracy:0.00001)
        let afterAppend=await store.ioStatistics
        XCTAssertEqual(afterAppend.directoryScans,baseline.directoryScans)
        XCTAssertEqual(afterAppend.unbundledAudioReads,baseline.unbundledAudioReads+1)
        let batch=try await store.bundle(pendant:"example",stream:stream.id)
        let bundled=try await store.pendingAudio();XCTAssertEqual(bundled.seconds,added.seconds)
        try await store.markUploaded(id:batch!.id)
        let uploaded=try await store.pendingAudio();XCTAssertEqual(uploaded.seconds,0);XCTAssertFalse(uploaded.hasRecordings)
        let rawBeforeAck=try await store.localPageCount();XCTAssertEqual(rawBeforeAck,4)
        try await store.confirmAcknowledgement(pendant:"example",stream:stream.id,through:4,verifiedThrough:4)
        let rawAfterAck=try await store.localPageCount();XCTAssertEqual(rawAfterAck,0)
        let reopened=try PageStore(root:folder),recovered=try await reopened.pendingAudio()
        XCTAssertFalse(recovered.hasRecordings);XCTAssertEqual(recovered.seconds,0)
    }
    func testCachedDiscoveryIncludesNewStreamsAndUnknownDurationsRemainUnknown()async throws {
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:folder)}
        let store=try PageStore(root:folder),old=try await store.prepare(pendant:"example",first:1)
        _=try await store.pending()
        _=try await store.append(Data([1]),index:1,pendant:"example",stream:old.id)
        let unknown=try await store.pendingAudio();XCTAssertTrue(unknown.hasRecordings);XCTAssertNil(unknown.seconds)
        _=try await store.bundle(pendant:"example",stream:old.id)
        let fresh=try await store.beginStream(pendant:"example",first:100)
        _=try await store.append(audio(100),index:100,pendant:"example",stream:fresh.id)
        _=try await store.bundle(pendant:"example",stream:fresh.id)
        let pending=try await store.pending();XCTAssertEqual(Set(pending.map(\.stream)),Set([old.id,fresh.id]))
    }
    func testIntervalCoverageNeverBridgesAnUnrecordedHole()async throws {
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:folder)}
        let store=try PageStore(root:folder),stream=try await store.prepare(pendant:"example",first:10)
        for index:UInt64 in [10,12,13] {_=try await store.append(audio(index),index:index,pendant:"example",stream:stream.id)}
        let before=try await store.savedThrough(pendant:"example",stream:stream.id);XCTAssertEqual(before,10)
        _=try await store.bundle(pendant:"example",stream:stream.id)
        _=try await store.bundle(pendant:"example",stream:stream.id)
        let stillMissing=try await store.savedThrough(pendant:"example",stream:stream.id);XCTAssertEqual(stillMissing,10)
        _=try await store.append(audio(11),index:11,pendant:"example",stream:stream.id)
        let complete=try await store.savedThrough(pendant:"example",stream:stream.id);XCTAssertEqual(complete,13)
        let safe=try await store.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:13);XCTAssertNil(safe)
    }
    func testBackgroundDrainCallbacksPublishNothingAndForegroundGetsFreshSnapshot() {
        var gate=CollectorFeedbackGate(),publications=0
        for event in 0..<10_000 {
            if gate.permits(at:epoch.addingTimeInterval(Double(event)/20),inBackground:true,force:true) {publications+=1}
        }
        XCTAssertEqual(publications,0)
        let opened=epoch.addingTimeInterval(500)
        XCTAssertTrue(gate.permits(at:opened,inBackground:false,force:true))
        for event in 1..<20 {XCTAssertFalse(gate.permits(at:opened.addingTimeInterval(Double(event)/20),inBackground:false))}
        XCTAssertTrue(gate.permits(at:opened.addingTimeInterval(1),inBackground:false))
        XCTAssertFalse(gate.permits(at:opened.addingTimeInterval(2),inBackground:true))
    }

}
