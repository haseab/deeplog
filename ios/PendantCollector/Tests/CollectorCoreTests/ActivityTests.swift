import XCTest
@testable import CollectorCore

final class ActivityTests:XCTestCase {
    func testPendingDurationIncludesUnbundledAudioAndExcludesUploadedCopies()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:"example",first:1)
        let packet=Wire.bytes(2,Wire.int(5,1)+Wire.bytes(6,Wire.bytes(3,Wire.bytes(2,Wire.bytes(4,Data([0xb8,1]))))))
        _=try await store.append(packet,index:1,pendant:"example",stream:state.id)
        let before=try await store.pendingAudio()
        XCTAssertEqual(before.seconds!,0.02,accuracy:0.001)
        let bundle=try await store.bundle(pendant:"example",stream:state.id)!
        let bundled=try await store.pendingAudio()
        XCTAssertEqual(bundled.seconds!,0.02,accuracy:0.001)
        try await store.markUploaded(id:bundle.id)
        let reopened=try PageStore(root:root)
        let sent=try await reopened.pendingAudio()
        XCTAssertEqual(sent.seconds,0)
        XCTAssertFalse(sent.hasRecordings)
        let retained=try await reopened.localPageCount()
        XCTAssertEqual(retained,1)
        _=try await reopened.append(Data([1]),index:2,pendant:"example",stream:state.id)
        let unknown=try await reopened.pendingAudio()
        XCTAssertTrue(unknown.hasRecordings)
        XCTAssertNil(unknown.seconds)
    }
    func testConfirmedStatusSurvivesReopeningStore()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),data=Data("{\"confirmed\":15}".utf8)
        try await store.saveActivityStatus(data)
        let reopened=try PageStore(root:root),saved=try await reopened.activityStatus()
        XCTAssertEqual(saved,data)
    }
    func testAudioTimeDoesNotRoundIntoFalseMinuteOrShowSixtyMinutes() {
        XCTAssertEqual(AudioTime.text(0),"0s")
        XCTAssertEqual(AudioTime.text(0.02),"<1s")
        XCTAssertEqual(AudioTime.text(59.99),"59s")
        XCTAssertEqual(AudioTime.text(61),"1m 1s")
        XCTAssertEqual(AudioTime.text(3599.99),"59m 59s")
        XCTAssertEqual(AudioTime.text(3660),"1h 1m")
        XCTAssertEqual(AudioTime.text(.nan),"Unknown")
    }
    func testReceptionIndicatorExpiresAndRejectsFutureClockValues() {
        let now=Date()
        XCTAssertTrue(AudioTime.isReceiving(last:now.addingTimeInterval(-3),now:now))
        XCTAssertFalse(AudioTime.isReceiving(last:now.addingTimeInterval(-7),now:now))
        XCTAssertFalse(AudioTime.isReceiving(last:now.addingTimeInterval(1),now:now))
        XCTAssertFalse(AudioTime.isReceiving(last:nil,now:now))
    }
}

