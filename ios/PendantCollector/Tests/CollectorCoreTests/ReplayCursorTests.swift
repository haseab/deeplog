import XCTest
@testable import CollectorCore

final class ReplayCursorTests:XCTestCase {
    let now=Date(timeIntervalSince1970:1000)
    func testUnusedZeroStillRequiresDurableOriginValidation() throws {
        var cursor=try XCTUnwrap(ReplayCursor(first:0,goal:3,at:now))
        cursor.receive(1,at:now);cursor.receive(3,at:now);cursor.receive(100,at:now)
        XCTAssertFalse(cursor.completedAfterProvisionalZero)
        cursor.receive(2,at:now)
        XCTAssertTrue(cursor.completedAfterProvisionalZero);XCTAssertFalse(cursor.complete)
    }
    func testLivePagesCannotCompleteOrKeepBackfillAlive() throws {
        var cursor=try XCTUnwrap(ReplayCursor(first:100,goal:199,at:now))
        cursor.receive(199,at:now)
        for offset in 1...40 {cursor.receive(UInt64(200+offset),at:now.addingTimeInterval(Double(offset)))}
        XCTAssertFalse(cursor.complete);XCTAssertEqual(cursor.observedCount,1)
        XCTAssertEqual(cursor.liveThrough,240);XCTAssertEqual(cursor.nextPage,100)
        XCTAssertEqual(cursor.stopReason(at:now.addingTimeInterval(35),savesDrained:true),"no_forward_progress")
    }
    func testInterleavedAndOutOfOrderReplayMustCoverEveryPage() throws {
        var cursor=try XCTUnwrap(ReplayCursor(first:100,goal:104,at:now))
        for page in [104,300,102,104,100,301,103] {cursor.receive(UInt64(page),at:now)}
        XCTAssertEqual(cursor.observedCount,4);XCTAssertFalse(cursor.complete)
        XCTAssertEqual(cursor.nextPage,101)
        cursor.receive(101,at:now)
        XCTAssertTrue(cursor.complete)
        XCTAssertNil(cursor.stopReason(at:now,savesDrained:false))
        XCTAssertEqual(cursor.stopReason(at:now,savesDrained:true),"range_replayed")
    }
    func testVerifiedDuplicatePagesAdvanceTraversalOnlyOnce() throws {
        var cursor=try XCTUnwrap(ReplayCursor(first:1,goal:3,at:now))
        XCTAssertTrue(cursor.receive(1,at:now.addingTimeInterval(20)))
        XCTAssertFalse(cursor.receive(1,at:now.addingTimeInterval(40)))
        XCTAssertEqual(cursor.lastProgressAt,now.addingTimeInterval(20))
        XCTAssertTrue(cursor.receive(3,at:now.addingTimeInterval(50)))
        XCTAssertEqual(cursor.nextPage,2)
        XCTAssertNil(cursor.stopReason(at:now.addingTimeInterval(80),savesDrained:true))
    }
    func testLiveOnlyWireDoesNotDisableRecordingOrDeleteStorage() throws {
        let envelope=try XCTUnwrap(Wire.fields(Wire.Command.liveOnly.packet(0)))
        let request=try XCTUnwrap(Wire.blob(4,envelope).flatMap(Wire.fields))
        let flags=try XCTUnwrap(Wire.blob(8,request).flatMap(Wire.fields))
        XCTAssertEqual(Wire.value(1,flags),0);XCTAssertEqual(Wire.value(2,flags),1)
        XCTAssertNil(Wire.blob(7,request));XCTAssertNil(Wire.blob(18,request))
    }
    func testErrorObservationsCannotAuthorizeSourceDeletion() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:100)
        var recovery=GapRecovery();recovery.observeGap(stream:stream.id,first:100,count:1,at:now)
        recovery.begin(goal:101,from:100,at:now)
        recovery.rejected(page:100,reason:"firmware_read_error",firmwareCode:1,at:now)
        let page=Wire.bytes(2,Wire.int(5,101)+Wire.bytes(6,Wire.int(2,1)))
        _=try await store.append(page,index:101,pendant:"example",stream:stream.id)
        recovery.received(page:101,inserted:true,at:now)
        XCTAssertEqual(recovery.stopReason(at:now,savesDrained:true),"range_replayed")
        let ack=try await store.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:101)
        XCTAssertNil(ack)
        let missing=try await store.missingPages(pendant:"example",stream:stream.id,oldest:100,lastComplete:101)
        XCTAssertEqual(missing.count,1)
    }
    func testWatchdogCountsCoverageInsteadOfLargestPageId() {
        var health=TransportRecovery();health.enter(.ready,at:now)
        health.observeRead(lastComplete:200,savedThrough:nil,progress:0,at:now)
        health.observeRead(lastComplete:200,savedThrough:nil,verifiedPage:10000,progress:0,at:now.addingTimeInterval(20))
        XCTAssertEqual(health.fault(at:now.addingTimeInterval(36)),.recordingTransferStalled)
        health.observeRead(lastComplete:200,savedThrough:nil,progress:1,at:now.addingTimeInterval(37))
        XCTAssertNil(health.fault(at:now.addingTimeInterval(60)))
        health.observeRead(lastComplete:nil,savedThrough:nil,at:now.addingTimeInterval(61))
        XCTAssertNil(health.fault(at:now.addingTimeInterval(1000))) // live-only has no batch timeout
    }
    func testCoverageRoundTripsAndRejectsInvalidDeviceBounds() throws {
        XCTAssertNil(ReplayCursor(first:2,goal:1,at:now))
        XCTAssertNil(ReplayCursor(first:0,goal:UInt64(UInt32.max),at:now))
        var cursor=try XCTUnwrap(ReplayCursor(first:100,goal:104,at:now))
        cursor.receive(102,at:now);cursor.receive(1000,at:now)
        XCTAssertEqual(try JSONDecoder().decode(ReplayCursor.self,from:JSONEncoder().encode(cursor)),cursor)
    }
}
