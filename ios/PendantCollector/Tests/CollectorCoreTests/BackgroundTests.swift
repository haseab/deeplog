import XCTest
@testable import CollectorCore

final class BackgroundTests: XCTestCase {
    func testOpenPageIsNotCountedAsACompletedBacklogPage() {
        let progress = CollectionProgress(oldest: 100, newest: 196, free: 904, total: 1000, savedThrough: 149)
        XCTAssertEqual(progress.retainedPages, 96)
        XCTAssertEqual(progress.lastCompletePage, 195)
        XCTAssertEqual(progress.pagesToDownload, 46)
        let empty = CollectionProgress(oldest: 196, newest: 196, free: 1000, total: 1000, savedThrough: 195)
        XCTAssertEqual(empty.pagesToDownload, 0)
        XCTAssertNil(empty.lastCompletePage)
    }
    func testFullDeviceAndUnknownStatusRemainTruthful() {
        let full = CollectionProgress(oldest: 0, newest: 95232, free: 0, total: 95232, savedThrough: nil)
        XCTAssertEqual(full.retainedPages, 95232)
        XCTAssertEqual(full.pagesToDownload, 95232)
        let unknown = CollectionProgress(oldest: 0, newest: nil, free: nil, total: nil, savedThrough: nil)
        XCTAssertNil(unknown.pagesToDownload)
        XCTAssertNil(unknown.retainedPages)
    }
    func testUploadPolicyAllowsCellularAndCanWaitForUnmeteredWiFi() {
        let base = URL(string: "https://example.com")!
        let mobile = UploadPolicy.request(base: base, token: "test-token", cellular: true)
        XCTAssertTrue(mobile.allowsCellularAccess)
        XCTAssertTrue(mobile.allowsExpensiveNetworkAccess)
        let wifi = UploadPolicy.request(base: base, token: "test-token", cellular: false)
        XCTAssertFalse(wifi.allowsCellularAccess)
        XCTAssertFalse(wifi.allowsExpensiveNetworkAccess)
        XCTAssertFalse(wifi.allowsConstrainedNetworkAccess)
        XCTAssertEqual(mobile.httpMethod, "POST")
    }
    func testRetrySurvivesEncodingAndDoesNotBecomeAnImmediateLoop() throws {
        let now = Date(timeIntervalSince1970: 1000)
        let retry = UploadRetry(attempts: 1, now: now)
        XCTAssertFalse(retry.isDue(at: now.addingTimeInterval(4)))
        XCTAssertTrue(retry.isDue(at: now.addingTimeInterval(5)))
        let restored = try JSONDecoder().decode(UploadRetry.self, from: JSONEncoder().encode(retry))
        XCTAssertEqual(restored, retry)
        let limited = UploadRetry(attempts: 20, now: now, retryAfter: 3600)
        XCTAssertEqual(limited.after.timeIntervalSince(now), 3600)
    }
    func testInterruptedHandoffRecoversEveryStreamWithoutReleasingPages() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let first = try PageStore(root: dir), old = try await first.prepare(pendant: "example", first: 10)
        for i: UInt64 in 10..<215 { _ = try await first.append(Data([UInt8(i % 255)]), index: i, pendant: "example", stream: old.id) }
        let fresh = try await first.beginStream(pendant: "example", first: 500)
        _ = try await first.append(Data([9]), index: 500, pendant: "example", stream: fresh.id)
        let reopened = try PageStore(root: dir)
        try await reopened.recoverBundles()
        let pending = try await reopened.pending()
        XCTAssertEqual(pending.filter { $0.stream == old.id }.map { Int($0.last - $0.first + 1) }.reduce(0, +), 205)
        XCTAssertEqual(pending.filter { $0.stream == fresh.id }.count, 1)
        XCTAssertTrue(pending.allSatisfy { !$0.uploaded })
        let through = try await reopened.savedThrough(pendant: "example", stream: old.id)
        XCTAssertEqual(through, 214)
        let ack = try await reopened.maximumAcknowledgement(pendant: "example", stream: old.id, transcribed: 214)
        XCTAssertNil(ack)
        try await reopened.recoverBundles()
        let again = try await reopened.pending()
        XCTAssertEqual(again.count, pending.count)
    }
    func testAudioDurationUsesPacketTimeAndRejectsUnknownEncoding() {
        let sound=Wire.bytes(4,Data([0xb8,1,2]))+Wire.bytes(5,Data([0xb0,3,4]))
        let page=Wire.bytes(2,Wire.int(5,10)+Wire.bytes(6,Wire.bytes(3,Wire.bytes(2,sound))))
        XCTAssertEqual(Wire.audioDuration(page),0.03)
        let encrypted=Wire.bytes(2,Wire.int(5,11)+Wire.bytes(6,Wire.bytes(3,Wire.bytes(2,Wire.bytes(13,Data([1,2]))))))
        XCTAssertNil(Wire.audioDuration(encrypted))
    }
    func testTwoTransportCompletionsPreserveCustodyAndOneAcknowledgement()async throws {
        let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:dir)}
        let store=try PageStore(root:dir),state=try await store.prepare(pendant:"example",first:1)
        _=try await store.append(Data([1]),index:1,pendant:"example",stream:state.id)
        let upload=try await store.bundle(pendant:"example",stream:state.id)!
        try await store.markUploaded(id:upload.id)
        let reopened=try PageStore(root:dir)
        try await reopened.markUploaded(id:upload.id)
        let pending=try await reopened.pending()
        XCTAssertTrue(pending.isEmpty)
        let count=try await reopened.localPageCount()
        XCTAssertEqual(count,1)
        let before=try await reopened.maximumAcknowledgement(pendant:"example",stream:state.id,transcribed:0)
        XCTAssertNil(before)
        let safe=try await reopened.maximumAcknowledgement(pendant:"example",stream:state.id,transcribed:1)
        XCTAssertEqual(safe,1)
    }
    func testBatteryNotificationsAndInvalidPercent() {
        let good = Wire.bytes(7, Wire.int(1, 1) + Wire.int(5, 58))
        guard case .battery(let battery) = Wire.Reply(good) else { return XCTFail("Battery not decoded") }
        XCTAssertEqual(battery.percent, 58)
        XCTAssertTrue(battery.charging)
        XCTAssertNil(Wire.Reply(Wire.bytes(7, Wire.int(5, 101))))
    }
}
