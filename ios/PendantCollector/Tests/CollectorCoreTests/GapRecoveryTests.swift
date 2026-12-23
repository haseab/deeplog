import XCTest
@testable import CollectorCore

final class GapRecoveryTests: XCTestCase {
    let now=Date(timeIntervalSince1970:1000)
    func configured() -> GapRecovery {
        var recovery=GapRecovery()
        recovery.observeGap(stream:"sample-stream",first:100,count:5,at:now)
        return recovery
    }
    func testCompletedReplayRequiresDrainAndKeepsObservedEvidence() {
        var recovery=configured();XCTAssertTrue(recovery.begin(goal:200,at:now))
        recovery.received(page:105,inserted:false);recovery.received(page:200,inserted:true)
        XCTAssertNil(recovery.stopReason(at:now,savesDrained:false))
        XCTAssertNil(recovery.stopReason(at:now,savesDrained:true))
        for page in 100...200 {recovery.received(page:UInt64(page),inserted:false,at:now)}
        XCTAssertEqual(recovery.stopReason(at:now,savesDrained:true),"range_replayed")
        recovery.finish(outcome:"range_replayed",at:now)
        XCTAssertEqual(recovery.last?.firstReceived,105)
        XCTAssertEqual(recovery.last?.missingRangeReceipts,5)
        XCTAssertEqual(recovery.last?.duplicates,102);XCTAssertEqual(recovery.last?.inserted,1)
    }
    func testTwoUnsuccessfulPassesBackOffAndLaterLivePagesCannotChangeGoal() {
        var recovery=configured()
        for _ in 0..<2 {
            XCTAssertTrue(recovery.begin(goal:200,at:now))
            recovery.received(page:300,inserted:true)
            XCTAssertEqual(recovery.active?.goal,200)
            recovery.finish(outcome:"range_replayed",at:now)
        }
        XCTAssertFalse(recovery.mayBegin(at:now.addingTimeInterval(59)))
        XCTAssertTrue(recovery.mayBegin(at:now.addingTimeInterval(60)))
        let later=now.addingTimeInterval(60)
        XCTAssertTrue(recovery.begin(goal:300,at:later));recovery.finish(outcome:"range_replayed",at:later)
        XCTAssertEqual(recovery.retryAt,later.addingTimeInterval(120))
    }
    func testPartialRecoveryResetsBackoffButUnchangedGapDoesNot() {
        var recovery=configured()
        for _ in 0..<2 {recovery.begin(goal:200,at:now);recovery.finish(outcome:"connection_interrupted",at:now)}
        recovery.observeGap(stream:"sample-stream",first:100,count:5,at:now)
        XCTAssertFalse(recovery.mayBegin(at:now))
        recovery.observeGap(stream:"sample-stream",first:101,count:4,at:now)
        XCTAssertTrue(recovery.mayBegin(at:now));XCTAssertEqual(recovery.unsuccessfulPasses,0)
    }
    func testStalledReplayIsBoundedWithoutCuttingOffHealthyLongReplay() {
        var recovery=configured();recovery.begin(goal:200,at:now)
        XCTAssertNil(recovery.stopReason(at:now.addingTimeInterval(34),savesDrained:true))
        XCTAssertEqual(recovery.stopReason(at:now.addingTimeInterval(35),savesDrained:false),"no_forward_progress")
        for page in 105...190 {
            let at=now.addingTimeInterval(Double(page-105)*34)
            recovery.received(page:UInt64(page),inserted:false,at:at)
            XCTAssertNil(recovery.stopReason(at:at.addingTimeInterval(33),savesDrained:true))
        }
        XCTAssertGreaterThan(recovery.active!.lastAdvancedAt!.timeIntervalSince(now),2700)
        let latest=recovery.active!.lastAdvancedAt!
        recovery.received(page:190,inserted:false,at:latest.addingTimeInterval(34))
        XCTAssertEqual(recovery.stopReason(at:latest.addingTimeInterval(35),savesDrained:true),"no_forward_progress")
    }
    func testEmptyDownstreamQueuesNeverImplyUpstreamAudioIsCaughtUp() {
        XCTAssertEqual(CollectionFeedback.idleQueueLabel(pendantPages:15000,pendantFresh:true),"Waiting for Pendant")
        XCTAssertEqual(CollectionFeedback.idleQueueLabel(pendantPages:15000,pendantFresh:true,phoneWaiting:true),"Waiting for Pendant")
        XCTAssertEqual(CollectionFeedback.idleQueueLabel(pendantPages:0,pendantFresh:true,phoneWaiting:true),"Waiting for upload")
        XCTAssertEqual(CollectionFeedback.idleQueueLabel(pendantPages:0,pendantFresh:true),"Queue empty")
        XCTAssertEqual(CollectionFeedback.idleQueueLabel(pendantPages:nil,pendantFresh:true),"Checking Pendant")
        XCTAssertEqual(CollectionFeedback.idleQueueLabel(pendantPages:0,pendantFresh:false),"Checking Pendant")
    }
    func testEvidenceAndBackoffSurviveRelaunchAndHistoryIsBounded() throws {
        var recovery=configured();var date=now
        for _ in 0..<12 {
            XCTAssertTrue(recovery.begin(goal:200,at:date))
            recovery.finish(outcome:"connection_interrupted",at:date)
            date=recovery.retryAt ?? date
        }
        XCTAssertEqual(recovery.history.count,8)
        XCTAssertLessThanOrEqual(recovery.retryAt!.timeIntervalSince(recovery.last!.endedAt!),300)
        var restored=try JSONDecoder().decode(GapRecovery.self,from:JSONEncoder().encode(recovery))
        XCTAssertEqual(restored,recovery)
        XCTAssertTrue(restored.begin(goal:200,at:date))
        restored.resumeAfterLaunch(at:date)
        XCTAssertNil(restored.active);XCTAssertTrue(restored.mayBegin(at:date))
        XCTAssertEqual(restored.last?.outcome,"app_interrupted")
    }
    func testNewStreamAndResolvedGapClearPriorRetry() {
        var recovery=configured()
        for _ in 0..<2 {recovery.begin(goal:200,at:now);recovery.finish(outcome:"time_limit",at:now)}
        recovery.observeGap(stream:"other-stream",first:10,count:2,at:now)
        XCTAssertTrue(recovery.mayBegin(at:now))
        recovery.begin(goal:20,at:now)
        recovery.observeGap(stream:"other-stream",first:nil,count:0,at:now)
        XCTAssertNil(recovery.active);XCTAssertFalse(recovery.begin(goal:20,at:now))
    }
    func testErrorEventsAreContentFreeAndBounded() {
        var recovery=configured();recovery.begin(goal:200,at:now)
        for _ in 0..<40 {recovery.rejected(page:101,reason:"firmware_read_error",firmwareCode:3)}
        recovery.rejected(page:102,reason:"malformed_page")
        recovery.rejected(page:103,reason:"save_error")
        XCTAssertEqual(recovery.active?.firmwareErrors,40)
        XCTAssertEqual(recovery.active?.rejected,1);XCTAssertEqual(recovery.active?.saveErrors,1)
        XCTAssertEqual(recovery.active?.errors.count,32)
    }
    func testUnreadableRepliesOutsideReplayAreStillRecorded() {
        var recovery=GapRecovery()
        recovery.rejected(page:10,reason:"firmware_read_error",firmwareCode:2,at:now)
        XCTAssertEqual(recovery.firmwareErrorCount,1)
        XCTAssertEqual(recovery.recentErrors.first?.observedAt,now)
        XCTAssertEqual(recovery.recentErrors.first?.page,10)
        XCTAssertNil(recovery.active)
    }
    func testWireClassifiesErrorsEvenWithoutBodyAndDoesNotConfuseStatus() {
        let error=Wire.bytes(2,Wire.int(5,101)+Wire.int(7,3))
        XCTAssertEqual(Wire.storageReceipt(error),.rejected(page:101,reason:"firmware_read_error",firmwareCode:3))
        let withBody=Wire.bytes(2,Wire.int(5,101)+Wire.int(7,3)+Wire.bytes(6,Data()))
        XCTAssertEqual(Wire.storageReceipt(withBody),Wire.storageReceipt(error))
        let malformed=Wire.bytes(2,Wire.int(5,101)+Wire.bytes(6,Data([0xff])))
        XCTAssertEqual(Wire.storageReceipt(malformed),.rejected(page:101,reason:"malformed_page",firmwareCode:nil))
        let good=Wire.bytes(2,Wire.int(5,101)+Wire.bytes(6,Wire.int(2,5)))
        XCTAssertEqual(Wire.storageReceipt(good),.page(101))
        XCTAssertNil(Wire.storageReceipt(Wire.bytes(5,Data())))
    }
    func testFailedPageCannotEnterInventoryOrAuthorizeAcknowledgement() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:100)
        let error=Wire.bytes(2,Wire.int(5,100)+Wire.int(7,3)+Wire.bytes(6,Data()))
        do {_=try await store.append(error,index:100,pendant:"example",stream:stream.id);XCTFail("Unreadable page stored")}
        catch CustodyError.invalidPage {}
        let missing=try await store.missingPages(pendant:"example",stream:stream.id,oldest:100,lastComplete:104)
        XCTAssertEqual(missing.count,5);XCTAssertEqual(missing.saved,0)
        let ack=try await store.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:200)
        XCTAssertNil(ack)
    }
    func testRecoveryPersistenceDoesNotOverwriteNewerEvidence() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root)
        var recovery=configured();let old=recovery
        recovery.begin(goal:200,at:now);recovery.rejected(page:100,reason:"firmware_read_error",firmwareCode:3)
        try await store.saveGapRecovery(recovery);try await store.saveGapRecovery(old)
        let reopened=try PageStore(root:root)
        XCTAssertEqual(reopened.initialGapRecovery,recovery)
    }
    func testExhaustedReplaysKeepLaterUploadedPagesAndCannotSkipGapForDeletion() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:100)
        let payload=Wire.bytes(2,Wire.int(5,105)+Wire.bytes(6,Wire.int(2,5)))
        _=try await store.append(payload,index:105,pendant:"example",stream:stream.id)
        let built=try await store.bundle(pendant:"example",stream:stream.id)
        let bundle=try XCTUnwrap(built)
        try await store.markUploaded(id:bundle.id)
        var recovery=configured()
        for _ in 0..<2 {recovery.begin(goal:105,at:now);recovery.received(page:105,inserted:false);recovery.finish(outcome:"range_replayed",at:now)}
        try await store.saveGapRecovery(recovery)
        let ack=try await store.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:105)
        XCTAssertNil(ack)
        do {try await store.confirmAcknowledgement(pendant:"example",stream:stream.id,through:105,verifiedThrough:105);XCTFail("Gap released")}
        catch CustodyError.checkpointBeyondLocalCopy {}
        let file=root.appendingPathComponent("example/"+stream.id+"/105.bin")
        XCTAssertEqual(try Data(contentsOf:file),payload)
        XCTAssertTrue(FileManager.default.fileExists(atPath:bundle.file.path))
    }
    func testAttemptedUnchangedGapBackoffPersistsAndLiveReceiptsDoNotResetIt() throws {
        var recovery=configured(),date=now
        for delay:TimeInterval in [300,900,3600,3600] {
            XCTAssertTrue(recovery.begin(goal:1000,at:date))
            recovery.received(page:2000,inserted:true,at:date)
            recovery.finish(outcome:"missing_ranges_checked",at:date)
            XCTAssertEqual(recovery.retryAt,date.addingTimeInterval(delay))
            recovery=try JSONDecoder().decode(GapRecovery.self,from:JSONEncoder().encode(recovery))
            recovery.observeGap(stream:"sample-stream",first:100,count:5,at:date)
            XCTAssertFalse(recovery.mayBegin(at:date.addingTimeInterval(delay-1)))
            date=date.addingTimeInterval(delay)
        }
        recovery.observeGap(stream:"sample-stream",first:101,count:4,at:date)
        XCTAssertTrue(recovery.mayBegin(at:date));XCTAssertEqual(recovery.unsuccessfulPasses,0)
    }

    func testCheckedGapDoesNotRestartAnOngoingDurableTransfer() {
        var recovery=configured()
        recovery.begin(goal:1000,at:now)
        recovery.finish(outcome:"missing_ranges_checked",at:now)
        let later=now.addingTimeInterval(3600)
        XCTAssertFalse(recovery.mayBegin(at:later,transferRunning:true))
        XCTAssertFalse(recovery.mayBegin(at:later,transferRunning:true,traversalIncomplete:true,hasAdditionalMissing:true))
        XCTAssertTrue(recovery.mayBegin(at:later,transferRunning:true,hasAdditionalMissing:true))
        XCTAssertTrue(recovery.mayBegin(at:later,transferRunning:false))
        recovery.observeGap(stream:"sample-stream",first:200,count:2,at:later)
        XCTAssertTrue(recovery.mayBegin(at:later,transferRunning:true))
    }

    func testNormalUnreceivedTailIsNotAReplayableHole() {
        var recovery=GapRecovery()
        recovery.observeGap(stream:"sample-stream",first:nil,count:0,at:now)
        XCTAssertFalse(recovery.mayBegin(at:now))
        XCTAssertFalse(recovery.mayBegin(at:now,transferRunning:true,hasAdditionalMissing:true))
        XCTAssertFalse(recovery.begin(goal:1000,at:now))
    }

}
