import XCTest
@testable import CollectorCore

final class RecoveryCounterTests:XCTestCase {
    private func raw(_ index:UInt64)->Data {
        Wire.bytes(2,Wire.int(5,index)+Wire.bytes(6,Wire.bytes(3,Wire.bytes(2,Wire.bytes(4,Data([0xb8,1]))))))
    }
    func testRecoveryCopiesCountOnceBeforeAndAfterUploadAndAcknowledgement()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),old=try await store.prepare(pendant:"example",first:1)
        for index:UInt64 in [5,6] {_=try await store.append(raw(index),index:index,pendant:"example",stream:old.id)}
        let next=try await store.prepare(pendant:"example",first:5)
        XCTAssertNotEqual(old.id,next.id)
        let copied=try await store.pendingAudio()
        XCTAssertEqual(copied.seconds!,0.04,accuracy:0.001)
        let bundle=try await store.bundle(pendant:"example",stream:next.id)!
        let packaged=try await store.pendingAudio()
        XCTAssertEqual(packaged.seconds!,0.04,accuracy:0.001)
        try await store.markUploaded(id:bundle.id)
        let uploaded=try await store.pendingAudio()
        XCTAssertEqual(uploaded.seconds,0);XCTAssertFalse(uploaded.hasRecordings)
        try await store.confirmAcknowledgement(pendant:"example",stream:next.id,through:6,verifiedThrough:6)
        let acknowledged=try await store.pendingAudio()
        XCTAssertEqual(acknowledged.seconds,0);XCTAssertFalse(acknowledged.hasRecordings)
        XCTAssertEqual(try Data(contentsOf:root.appendingPathComponent("example/"+old.id+"/5.bin")),raw(5))
    }
    func testUnverifiedMissingRecoveryCopyStillCountsOriginalAudio()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),old=try await store.prepare(pendant:"example",first:1)
        _=try await store.append(raw(5),index:5,pendant:"example",stream:old.id)
        let next=try await store.prepare(pendant:"example",first:5)
        try FileManager.default.removeItem(at:root.appendingPathComponent("example/"+next.id+"/5.bin"))
        let pending=try await store.pendingAudio()
        XCTAssertEqual(pending.seconds!,0.02,accuracy:0.001)
        XCTAssertTrue(pending.hasRecordings)
    }
}
