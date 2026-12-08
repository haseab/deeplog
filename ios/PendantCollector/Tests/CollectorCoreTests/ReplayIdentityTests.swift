import XCTest
@testable import CollectorCore

final class ReplayIdentityTests:XCTestCase {
    private func page(sequence:UInt64,run:UInt64=1,session:UInt64=1,body:Data?=nil,error:UInt64=0)->Data {
        let recording=body ?? (Wire.int(1,1_767_225_600_000)+Wire.bytes(3,Wire.bytes(2,Wire.bytes(4,Data([0xb8,1,2])))))
        let storage=Wire.int(1,sequence%3)+Wire.int(2,session)+Wire.int(3,run)+Wire.int(4,sequence)+Wire.int(5,1)+Wire.bytes(6,recording)+Wire.int(7,error)
        return Wire.int(3,sequence)+Wire.bytes(2,storage)
    }
    func testNormalCollectionNeverSelectsUnpersistedRealTimeReplies() {
        XCTAssertEqual(Wire.Command.downloadAndLive.forCollection(),.download)
        XCTAssertEqual(Wire.Command.liveOnly.forCollection(),.download)
        XCTAssertEqual(Wire.Command.downloadAndLive.forCollection(probeActive:true),.downloadAndLive)
        XCTAssertEqual(Wire.Command.recordOnly.forCollection(),.recordOnly)
        XCTAssertEqual(Wire.Command.acknowledge(7).forCollection(),.acknowledge(7))
        XCTAssertEqual(Wire.Command.download.forCollection().packet(0),Wire.Command.download.packet(0))
    }
    func testReplayIgnoresTransferCountersButKeepsExactRecordingIdentity() {
        let original=page(sequence:1)
        XCTAssertTrue(Wire.sameStoragePage(original,page(sequence:99)))
        XCTAssertFalse(Wire.sameStoragePage(original,page(sequence:99,run:2)))
        XCTAssertFalse(Wire.sameStoragePage(original,page(sequence:99,session:2)))
        XCTAssertFalse(Wire.sameStoragePage(original,page(sequence:99,body:Wire.int(1,1_767_225_600_001))))
        XCTAssertFalse(Wire.sameStoragePage(original,page(sequence:99,error:1)))
    }
    func testRepeatedTransferSurvivesRestartAndRetainsOriginalFile()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:1)
        let original=page(sequence:1)
        let inserted=try await store.append(original,index:1,pendant:"example",stream:stream.id)
        XCTAssertTrue(inserted)
        let reopened=try PageStore(root:root)
        let replayed=try await reopened.append(page(sequence:99),index:1,pendant:"example",stream:stream.id)
        XCTAssertFalse(replayed)
        let file=root.appendingPathComponent("example").appendingPathComponent(stream.id).appendingPathComponent("1.bin")
        XCTAssertEqual(try Data(contentsOf:file),original)
        do{_=try await reopened.append(page(sequence:100,run:2),index:1,pendant:"example",stream:stream.id);XCTFail("Changed recording accepted")}catch{}
        let pending=try await reopened.bundle(pendant:"example",stream:stream.id)
        XCTAssertNotNil(pending)
        let released=try await reopened.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:1)
        XCTAssertNil(released)
    }
}
