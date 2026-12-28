import XCTest
@testable import CollectorCore

final class TransportRecoveryTests: XCTestCase {
 func testVerifiedDuplicateReplayCanOutlastTheStallWindow() {
  var recovery=TransportRecovery();let start=Date(timeIntervalSince1970:1000)
  recovery.observeRead(lastComplete:6000,savedThrough:4000,at:start)
  for step in 1...20 {
   let instant=start.addingTimeInterval(Double(step)*20)
   recovery.observeRead(lastComplete:6000,savedThrough:4000,verifiedPage:UInt64(step*100),at:instant)
   XCTAssertNil(recovery.fault(at:instant))
  }
  let stopped=start.addingTimeInterval(436)
  recovery.observeRead(lastComplete:6000,savedThrough:4000,verifiedPage:2000,at:stopped)
  XCTAssertEqual(recovery.fault(at:stopped),.recordingTransferStalled)
 }
 func testLivePagesCannotMaskAHoleAfterReplayReachesItsGoal() {
  var recovery=TransportRecovery();let start=Date(timeIntervalSince1970:1000)
  recovery.observeRead(lastComplete:100,savedThrough:50,at:start)
  recovery.observeRead(lastComplete:100,savedThrough:50,verifiedPage:100,at:start.addingTimeInterval(20))
  recovery.observeRead(lastComplete:200,savedThrough:50,verifiedPage:150,at:start.addingTimeInterval(40))
  XCTAssertEqual(recovery.fault(at:start.addingTimeInterval(56)),.recordingTransferStalled)
  recovery.resetLink()
  recovery.observeRead(lastComplete:200,savedThrough:50,verifiedPage:51,at:start.addingTimeInterval(60))
  XCTAssertNil(recovery.fault(at:start.addingTimeInterval(80)))
 }
    private let now=Date(timeIntervalSince1970:1000)
    func testGATTCommandsSerializeAndRepeatedPollsDoNotExtendTheWriteDeadline() {
        var queue=BluetoothCommandQueue()
        queue.enqueue(.syncClock(1000));queue.enqueue(.status);queue.enqueue(.status)
        XCTAssertEqual(queue.next(at:now),.syncClock(1000))
        XCTAssertNil(queue.next(at:now.addingTimeInterval(1)))
        queue.enqueue(.syncClock(1000))
        XCTAssertTrue(queue.timedOut(at:now.addingTimeInterval(13)))
        XCTAssertEqual(queue.completed(),.syncClock(1000))
        XCTAssertEqual(queue.next(at:now.addingTimeInterval(13)),.status)
        XCTAssertEqual(queue.completed(),.status)
        XCTAssertNil(queue.next(at:now.addingTimeInterval(14)))
    }
    func testResetDiscardsStaleCommandsAndCounterVerificationDropsQueuedAcknowledgements() {
        var queue=BluetoothCommandQueue()
        queue.enqueue(.status);queue.enqueue(.acknowledge(20));queue.enqueue(.info)
        XCTAssertEqual(queue.next(at:now),.status)
        queue.removePendingAcknowledgements()
        _=queue.completed()
        XCTAssertEqual(queue.next(at:now),.info)
        queue.reset()
        XCTAssertNil(queue.active);XCTAssertNil(queue.next(at:now))
    }
    func testSetupFailureHasADeadlineButAnOutOfRangeConnectRemainsPending() {
        var health=TransportRecovery()
        health.enter(.connecting,at:now)
        XCTAssertNil(health.fault(at:now.addingTimeInterval(86400)))
        health.enter(.notifications,at:now)
        XCTAssertNil(health.fault(at:now.addingTimeInterval(14)))
        XCTAssertEqual(health.fault(at:now.addingTimeInterval(16)),.setupTimeout)
    }
    func testRepeatedStatusPollsCannotHideAnUnansweredProtocolRequest() {
        var health=TransportRecovery()
        health.enter(.ready,at:now)
        health.expectStatus(at:now)
        health.expectStatus(at:now.addingTimeInterval(15))
        XCTAssertEqual(health.fault(at:now.addingTimeInterval(21)),.statusTimeout)
        health.receivedStatus(at:now.addingTimeInterval(22))
        XCTAssertNil(health.fault(at:now.addingTimeInterval(40)))
    }
    func testIncomingStatusAndGrowingBacklogDoNotHideAMissingRecordingRange() {
        var health=TransportRecovery()
        health.observeRead(lastComplete:20,savedThrough:10,at:now)
        health.receivedStatus(at:now.addingTimeInterval(10))
        health.observeRead(lastComplete:40,savedThrough:10,at:now.addingTimeInterval(20))
        XCTAssertEqual(health.fault(at:now.addingTimeInterval(36)),.recordingTransferStalled)
        health.observeRead(lastComplete:40,savedThrough:11,at:now.addingTimeInterval(37))
        XCTAssertNil(health.fault(at:now.addingTimeInterval(60)))
    }
    func testQuietAudioAfterCatchUpIsNotAConnectionFailure() {
        var health=TransportRecovery()
        health.observeRead(lastComplete:10,savedThrough:10,at:now)
        XCTAssertNil(health.fault(at:now.addingTimeInterval(3600)))
        health.observeRead(lastComplete:nil,savedThrough:10,at:now)
        XCTAssertNil(health.fault(at:now.addingTimeInterval(7200)))
    }
    func testRecoveryBackoffIsBoundedAndAHealthyStatusClearsIt() {
        var health=TransportRecovery()
        let delays=(0..<10).map{_ in health.failed(at:now).timeIntervalSince(now)}
        XCTAssertEqual(Array(delays.prefix(4)),[1,2,4,8])
        XCTAssertTrue(delays.allSatisfy{$0<=30})
        health.receivedStatus(at:now)
        XCTAssertNil(health.retryAt)
        XCTAssertEqual(health.failed(at:now).timeIntervalSince(now),1)
    }
    func testBoundedReleaseKeepsTheVerifiedLimitOnlyOnThisLink() {
        var ack=AcknowledgementRecovery()
        XCTAssertEqual(ack.beginBatch(oldest:100,verified:500,at:now),195)
        XCTAssertNil(ack.beginBatch(oldest:196,verified:500,at:now))
        XCTAssertNil(ack.provedThrough(oldest:196))
        ack.writeSucceeded(at:now)
        XCTAssertEqual(ack.provedThrough(oldest:196),195)
        XCTAssertEqual(ack.verifiedThrough,500)
        ack.confirmed()
        XCTAssertEqual(ack.beginBatch(oldest:480,verified:500,at:now),500)
        ack.resetLink()
        XCTAssertNil(ack.verifiedThrough)
        XCTAssertNil(ack.through)
        XCTAssertEqual(ack.beginBatch(oldest:510,verified:500,at:now),500)
        ack.failed(at:now)
        XCTAssertNil(ack.verifiedThrough)
    }
    func testFailedAcknowledgementReleasesItsLatchForRetry() {
        var ack=AcknowledgementRecovery()
        ack.begin(through:50,at:now)
        XCTAssertFalse(ack.mayBegin(at:now))
        XCTAssertNil(ack.provedThrough(oldest:51))
        ack.failed(at:now)
        XCTAssertNil(ack.through)
        XCTAssertFalse(ack.mayBegin(at:now.addingTimeInterval(2)))
        XCTAssertTrue(ack.mayBegin(at:now.addingTimeInterval(3)))
    }
    func testGATTWriteAloneCannotConfirmDeviceStorageReleaseAndMissingProofTimesOut() {
        var ack=AcknowledgementRecovery()
        ack.begin(through:50,at:now)
        XCTAssertNil(ack.provedThrough(oldest:51))
        ack.writeSucceeded(at:now)
        XCTAssertNil(ack.provedThrough(oldest:0))
        XCTAssertEqual(ack.provedThrough(oldest:21),20)
        XCTAssertTrue(ack.expire(at:now.addingTimeInterval(26)))
        XCTAssertNil(ack.through)
        XCTAssertTrue(ack.mayBegin(at:now.addingTimeInterval(30)))
    }
    func testCloudSignOutDoesNotDisableAnAlreadyPairedCollector() {
        var control=CollectionControl()
        XCTAssertTrue(control.mayConnect(knownDevice:true,signedIn:false))
        XCTAssertFalse(control.mayConnect(knownDevice:false,signedIn:false))
        XCTAssertTrue(control.mayConnect(knownDevice:false,signedIn:true))
        control.pause()
        XCTAssertFalse(control.mayConnect(knownDevice:true,signedIn:true))
    }
    func testCounterRestartRequiresRepeatedEvidenceAndRejectsOneStaleObservation() {
        var counters=DeviceCounterRecovery()
        XCTAssertEqual(counters.observe(oldest:0,newest:2,savedBoundary:100,at:now),.confirm)
        XCTAssertEqual(counters.observe(oldest:90,newest:110,savedBoundary:100,at:now.addingTimeInterval(1)),.unchanged)
        XCTAssertEqual(counters.observe(oldest:0,newest:3,savedBoundary:100,at:now.addingTimeInterval(2)),.confirm)
        XCTAssertEqual(counters.observe(oldest:0,newest:4,savedBoundary:100,at:now.addingTimeInterval(3)),.confirm)
        XCTAssertEqual(counters.observe(oldest:0,newest:5,savedBoundary:100,at:now.addingTimeInterval(4)),.restarted)
        XCTAssertEqual(counters.observe(oldest:0,newest:nil,savedBoundary:100,at:now.addingTimeInterval(5)),.unchanged)
    }
    func testDroppedRangeCanBeRereadWithoutAcknowledgingAcrossTheHole() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"test-device",first:100)
        _=try await store.append(Data([1]),index:100,pendant:stream.pendant,stream:stream.id)
        _=try await store.append(Data([3]),index:102,pendant:stream.pendant,stream:stream.id)
        let maybePrefix=try await store.bundle(pendant:stream.pendant,stream:stream.id)
        let prefix=try XCTUnwrap(maybePrefix)
        try await store.markUploaded(id:prefix.id)
        let before=try await store.maximumAcknowledgement(pendant:stream.pendant,stream:stream.id,transcribed:102)
        XCTAssertEqual(before,100)
        let through=try await store.savedThrough(pendant:stream.pendant,stream:stream.id)
        var health=TransportRecovery()
        health.observeRead(lastComplete:102,savedThrough:through,at:now)
        XCTAssertEqual(health.fault(at:now.addingTimeInterval(36)),.recordingTransferStalled)
        // Replaying the retained source after reconnect fills the missing range.
        _=try await store.append(Data([2]),index:101,pendant:stream.pendant,stream:stream.id)
        try await store.recoverBundles()
        for upload in try await store.pending(){try await store.markUploaded(id:upload.id)}
        let after=try await store.maximumAcknowledgement(pendant:stream.pendant,stream:stream.id,transcribed:102)
        XCTAssertEqual(after,102)
    }
    func testDeviceResetCreatesANewEpochAndPreservesEveryUnuploadedOldCopy() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),old=try await store.prepare(pendant:"test-device",first:100)
        _=try await store.append(Data([8]),index:100,pendant:old.pendant,stream:old.id)
        let oldUpload=try await store.bundle(pendant:old.pendant,stream:old.id)
        let boundary=try await store.counterBoundary(pendant:old.pendant)
        XCTAssertEqual(boundary,100)
        let fresh=try await store.beginResetStream(pendant:old.pendant,first:0,newest:2)
        XCTAssertNotEqual(fresh.id,old.id);XCTAssertEqual(fresh.resetFrom,old.id)
        let inserted=try await store.append(Data([9]),index:0,pendant:fresh.pendant,stream:fresh.id)
        XCTAssertTrue(inserted)
        try await store.recoverBundles()
        let reopened=try PageStore(root:root)
        let pending=try await reopened.pending()
        XCTAssertTrue(pending.contains{$0.id==oldUpload?.id})
        XCTAssertTrue(pending.contains{$0.stream==fresh.id})
        XCTAssertEqual(try Data(contentsOf:root.appendingPathComponent("test-device/\(old.id)/100.bin")),Data([8]))
    }
    func testAcknowledgementCloudReportSurvivesRestartAndCannotAdvancePastDeviceProof() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"test-device",first:10)
        _=try await store.append(Data([1]),index:10,pendant:stream.pendant,stream:stream.id)
        let maybe=try await store.bundle(pendant:stream.pendant,stream:stream.id)
        let upload=try XCTUnwrap(maybe)
        try await store.markUploaded(id:upload.id)
        try await store.confirmAcknowledgement(pendant:stream.pendant,stream:stream.id,through:10,verifiedThrough:10)
        let reopened=try PageStore(root:root),pending=try await reopened.pendingAcknowledgements()
        XCTAssertEqual(pending.map(\.through),[10])
        do{
            try await reopened.markAcknowledgementReported(pendant:stream.pendant,stream:stream.id,through:11)
            XCTFail("An unconfirmed device acknowledgement was reported")
        }catch CustodyError.checkpointBeyondLocalCopy{}
        try await reopened.markAcknowledgementReported(pendant:stream.pendant,stream:stream.id,through:10)
        let empty=try await reopened.pendingAcknowledgements()
        XCTAssertTrue(empty.isEmpty)
    }
    func testAStaleCloudResponseCannotAuthorizeReleaseInAnotherEpochOrBeforeFreshDeviceStatus() {
        let request=AcknowledgementContext(transport:2,stream:"first-stream")
        XCTAssertTrue(request.permits(currentTransport:2,currentStream:"first-stream",storageGeneration:2,verifyingCounters:false,newest:21,through:20))
        XCTAssertFalse(request.permits(currentTransport:3,currentStream:"first-stream",storageGeneration:3,verifyingCounters:false,newest:21,through:20))
        XCTAssertFalse(request.permits(currentTransport:2,currentStream:"new-stream",storageGeneration:2,verifyingCounters:false,newest:21,through:20))
        XCTAssertFalse(request.permits(currentTransport:2,currentStream:"first-stream",storageGeneration:nil,verifyingCounters:false,newest:21,through:20))
        XCTAssertFalse(request.permits(currentTransport:2,currentStream:"first-stream",storageGeneration:2,verifyingCounters:true,newest:21,through:20))
        XCTAssertFalse(request.permits(currentTransport:2,currentStream:"first-stream",storageGeneration:2,verifyingCounters:false,newest:20,through:20))
    }
    func testConfirmedOldestRegressionDetectsResetAfterTheNewCounterCatchesUp() {
        var counters=DeviceCounterRecovery()
        XCTAssertEqual(counters.observe(oldest:0,newest:200,savedBoundary:100,first:0,acknowledged:100,at:now),.confirm)
        XCTAssertEqual(counters.observe(oldest:0,newest:201,savedBoundary:100,first:0,acknowledged:100,at:now.addingTimeInterval(2)),.restarted)
        XCTAssertEqual(counters.observe(oldest:101,newest:202,savedBoundary:100,first:0,acknowledged:100,at:now.addingTimeInterval(3)),.unchanged)
    }
    func testResetAfterAcknowledgementCannotTreatNewLowCountersAsOldDuplicates() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),old=try await store.prepare(pendant:"test-device",first:100)
        _=try await store.append(Data([1]),index:100,pendant:old.pendant,stream:old.id)
        let maybe=try await store.bundle(pendant:old.pendant,stream:old.id),upload=try XCTUnwrap(maybe)
        try await store.markUploaded(id:upload.id)
        try await store.confirmAcknowledgement(pendant:old.pendant,stream:old.id,through:100,verifiedThrough:100)
        let reopened=try PageStore(root:root),evidence=try await reopened.counterEvidence(pendant:old.pendant)
        XCTAssertEqual(evidence?.acknowledged,100)
        let fresh=try await reopened.beginResetStream(pendant:old.pendant,first:0,newest:200)
        let inserted=try await reopened.append(Data([2]),index:0,pendant:fresh.pendant,stream:fresh.id)
        XCTAssertTrue(inserted)
        let freshUpload=try await reopened.bundle(pendant:fresh.pendant,stream:fresh.id)
        XCTAssertEqual(freshUpload?.first,0)
        let pending=try await reopened.pendingAcknowledgements()
        XCTAssertEqual(pending.map(\.through),[100])
    }

    func testBackgroundRetryRegistersThePendingConnectBeforeRuntimeCanExpire() {
        let delayed=now.addingTimeInterval(30)
        var health=TransportRecovery()
        _=health.failed(at:now)
        XCTAssertEqual(health.reconnectOpportunity(requested:delayed,now:now,inBackground:false),delayed)
        XCTAssertNotNil(health.retryAt)
        XCTAssertEqual(health.reconnectOpportunity(requested:delayed,now:now,inBackground:true),now)
        // Consume the delay so discovery with no peripheral cannot reschedule itself.
        XCTAssertNil(health.retryAt)
        XCTAssertEqual(health.failed(at:now).timeIntervalSince(now),2)
        XCTAssertEqual(health.reconnectOpportunity(requested:now.addingTimeInterval(-10),now:now,inBackground:false),now)
    }

    func testOlderAsyncStatusCannotRevalidateAfterANewerObservationArrives() {
        var observations=StorageObservationGate()
        let older=observations.begin()
        XCTAssertTrue(observations.accept(older))
        XCTAssertTrue(observations.validated)
        let newer=observations.begin()
        XCTAssertFalse(observations.validated)
        XCTAssertFalse(observations.accept(older))
        XCTAssertTrue(observations.accept(newer))
        XCTAssertTrue(observations.validated)
        observations.reset()
        XCTAssertFalse(observations.validated)
    }

    func testNormalizedInitialOriginDoesNotCreateRepeatedFalseResetEpochs() {
        var counters=DeviceCounterRecovery()
        XCTAssertEqual(counters.observe(oldest:0,newest:100,savedBoundary:99,first:1,acknowledged:nil,at:now),.unchanged)
        XCTAssertEqual(counters.observe(oldest:0,newest:101,savedBoundary:100,first:1,acknowledged:nil,at:now.addingTimeInterval(3)),.unchanged)
        // After a real device-confirmed ACK, the same oldest regression is evidence.
        XCTAssertEqual(counters.observe(oldest:0,newest:101,savedBoundary:100,first:1,acknowledged:99,at:now.addingTimeInterval(4)),.confirm)
        XCTAssertEqual(counters.observe(oldest:0,newest:102,savedBoundary:101,first:1,acknowledged:99,at:now.addingTimeInterval(6)),.restarted)
    }

}

