import XCTest
@testable import CollectorCore

final class TransferActivityTests:XCTestCase {
    func testNewAndRepeatedReceiptsHaveSeparateCountsAndTimes() {
        let start=Date(timeIntervalSince1970:6000)
        var history=TransferActivity(now:start)
        history.record(inserted:true,at:start)
        history.record(inserted:false,at:start.addingTimeInterval(20))
        history.record(inserted:false,at:start.addingTimeInterval(60))
        let buckets=history.buckets(now:start.addingTimeInterval(60))
        XCTAssertEqual(buckets.count,60)
        XCTAssertEqual(buckets.suffix(2).map(\.saved),[1,0])
        XCTAssertEqual(buckets.suffix(2).map(\.replayed),[1,1])
        XCTAssertEqual(history.lastSavedAt,start)
        XCTAssertEqual(history.lastReceivedAt,start.addingTimeInterval(60))
        XCTAssertEqual(history.revision,3)
    }
    func testIdleBinsAndUntrackedTimeAreNotInventedHistory() {
        let start=Date(timeIntervalSince1970:6030)
        let history=TransferActivity(now:start),buckets=history.buckets(now:start.addingTimeInterval(90))
        XCTAssertTrue(buckets.allSatisfy{$0.total==0})
        XCTAssertFalse(history.isTracked(buckets[buckets.count-4]))
        XCTAssertTrue(history.isTracked(buckets[buckets.count-3]))
        XCTAssertTrue(history.isTracked(buckets.last!))
    }
    func testRetainsOnlySixtyMinutesAndExpiresWithoutNewReceipts() {
        let start=Date(timeIntervalSince1970:6000)
        var history=TransferActivity(now:start)
        for i in 0..<120 {history.record(inserted:i%2==0,at:start.addingTimeInterval(Double(i)*60))}
        XCTAssertTrue(history.valid)
        XCTAssertEqual(history.buckets(now:start.addingTimeInterval(119*60)).reduce(0){$0+$1.total},60)
        XCTAssertEqual(history.buckets(now:start.addingTimeInterval(180*60)).reduce(0){$0+$1.total},0)
    }
    func testBackwardsClockRestartsObservationInsteadOfShowingFutureActivity() {
        let start=Date(timeIntervalSince1970:6000)
        var history=TransferActivity(now:start)
        history.record(inserted:true,at:start)
        history.record(inserted:false,at:start.addingTimeInterval(-120))
        XCTAssertEqual(history.startedAt,start.addingTimeInterval(-120))
        XCTAssertNil(history.lastSavedAt)
        XCTAssertEqual(history.buckets(now:start.addingTimeInterval(-120)).reduce(0){$0+$1.total},1)
        XCTAssertEqual(history.revision,2)
    }
    func testHistorySurvivesRestartAndOlderSnapshotCannotReplaceNewer()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),start=Date(timeIntervalSince1970:6000)
        var history=TransferActivity(now:start)
        history.record(inserted:true,at:start)
        let earlier=history
        history.record(inserted:false,at:start.addingTimeInterval(20))
        try await store.saveTransferActivity(history)
        try await store.saveTransferActivity(earlier)
        let reopened=try PageStore(root:root)
        XCTAssertEqual(reopened.initialTransferActivity,history)
        let data=try Data(contentsOf:root.appendingPathComponent("transfer-history.json"))
        XCTAssertFalse(String(decoding:data,as:UTF8.self).contains("pendantId"))
    }
    func testHistoryWriteFailureDoesNotAffectTheAudioQueue()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:"example",first:1)
        try FileManager.default.createDirectory(at:root.appendingPathComponent("transfer-history.json"),withIntermediateDirectories:true)
        var history=TransferActivity();history.record(inserted:true)
        do {try await store.saveTransferActivity(history);XCTFail("Expected unavailable diagnostic history storage")}
        catch {}
        let inserted=try await store.append(Data([1]),index:1,pendant:"example",stream:state.id)
        XCTAssertTrue(inserted)
        let count=try await store.localPageCount()
        XCTAssertEqual(count,1)
    }
    func testCorruptHistoryDoesNotPreventOpeningAudioStore()throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
        try Data("invalid".utf8).write(to:root.appendingPathComponent("transfer-history.json"))
        let store=try PageStore(root:root)
        XCTAssertEqual(store.initialTransferActivity.revision,0)
    }
}
