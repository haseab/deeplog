import XCTest
@testable import CollectorCore

final class CleanupEnergyTests:XCTestCase {
    private func history(_ count:Int,root:URL)throws->CollectorStream {
        let id=UUID().uuidString.lowercased(),folder=root.appendingPathComponent("example").appendingPathComponent(id)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
        let chunks=(0..<count).map { index in
            PendingUpload(id:UUID().uuidString.lowercased(),file:folder.appendingPathComponent("unused.upload.json"),
                pendant:"example",stream:id,first:UInt64(index),last:UInt64(index),durationSeconds:1,uploaded:true)
        }
        let stream=CollectorStream(pendant:"example",id:id,first:0,acknowledged:UInt64(count-1),chunks:chunks,precedingGap:nil)
        try JSONEncoder().encode(stream).write(to:folder.appendingPathComponent("stream.json"))
        try JSONEncoder().encode(["example":id]).write(to:root.appendingPathComponent("active.json"))
        return stream
    }
    func testAcknowledgementDoesNotDeleteThousandsOfAlreadyRemovedFiles()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let stream=try history(2000,root:root),store=try PageStore(root:root)
        let folder=root.appendingPathComponent("example").appendingPathComponent(stream.id)
        for index:UInt64 in [2000,2001] {_=try await store.append(Data([1]),index:index,pendant:"example",stream:stream.id)}
        let ready=try await store.bundle(pendant:"example",stream:stream.id)
        try await store.markUploaded(id:ready!.id)
        _=try await store.append(Data([2]),index:2002,pendant:"example",stream:stream.id)
        let future=try await store.bundle(pendant:"example",stream:stream.id)
        let unrelated=folder.appendingPathComponent(UUID().uuidString.lowercased()+".upload.json")
        try Data("unlisted artifact".utf8).write(to:unrelated)
        try await store.confirmAcknowledgement(pendant:"example",stream:stream.id,through:2001,verifiedThrough:2001)
        let first=await store.ioStatistics
        XCTAssertEqual(first.cleanupDeletionAttempts,3)
        XCTAssertTrue(FileManager.default.fileExists(atPath:future!.file.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath:folder.appendingPathComponent("2002.bin").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath:unrelated.path))
        let state=try JSONDecoder().decode(CollectorStream.self,from:Data(contentsOf:folder.appendingPathComponent("stream.json")))
        XCTAssertEqual(state.chunks.count,2002);XCTAssertEqual(state.acknowledged,2001)
        try await store.markUploaded(id:future!.id)
        try await store.confirmAcknowledgement(pendant:"example",stream:stream.id,through:2002,verifiedThrough:2002)
        let second=await store.ioStatistics;XCTAssertEqual(second.cleanupDeletionAttempts,5)
        XCTAssertTrue(FileManager.default.fileExists(atPath:unrelated.path))
    }
    func testPreviouslyConfirmedFilesStillPresentAreRetried()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let stream=try history(20,root:root),store=try PageStore(root:root)
        let folder=root.appendingPathComponent("example").appendingPathComponent(stream.id)
        let oldRaw=folder.appendingPathComponent("0.bin")
        let oldUpload=folder.appendingPathComponent(stream.chunks[0].id+".upload.json")
        try Data([1]).write(to:oldRaw);try Data([2]).write(to:oldUpload)
        _=try await store.append(Data([3]),index:20,pendant:"example",stream:stream.id)
        let current=try await store.bundle(pendant:"example",stream:stream.id)
        try await store.markUploaded(id:current!.id)
        try await store.confirmAcknowledgement(pendant:"example",stream:stream.id,through:20,verifiedThrough:20)
        let stats=await store.ioStatistics;XCTAssertEqual(stats.cleanupDeletionAttempts,4)
        XCTAssertFalse(FileManager.default.fileExists(atPath:oldRaw.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath:oldUpload.path))
    }
    func testUnconfirmedRecordingCannotTriggerCleanup()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let stream=try history(20,root:root),store=try PageStore(root:root)
        _=try await store.append(Data([3]),index:20,pendant:"example",stream:stream.id)
        let current=try await store.bundle(pendant:"example",stream:stream.id)
        do {
            try await store.confirmAcknowledgement(pendant:"example",stream:stream.id,through:20,verifiedThrough:20)
            XCTFail("An unconfirmed upload authorized cleanup")
        }catch{}
        let stats=await store.ioStatistics;XCTAssertEqual(stats.cleanupDeletionAttempts,0)
        XCTAssertTrue(FileManager.default.fileExists(atPath:current!.file.path))
    }
}
