import XCTest
@testable import CollectorCore

final class PageCoverageTests:XCTestCase {
    func testMergesDuplicateAndAdjacentRangesButPreservesHoles() {
        var coverage=PageCoverage(indices:[20,21,25,26,21])
        XCTAssertEqual(coverage.missing(in:18...28),[18...19,22...24,27...28])
        coverage.insert(22...24)
        XCTAssertEqual(coverage.ranges,[20...26])
        XCTAssertEqual(coverage.missing(in:21...24),[])
        XCTAssertEqual(coverage.missing(in:30...31),[30...31])
    }
    func testIntervalsAgreeWithAnIndependentPageSet() {
        var seed:UInt64=31
        for _ in 0..<30 {
            var coverage=PageCoverage(),known=Set<UInt64>()
            for _ in 0..<40 {
                seed=seed &* 1664525 &+ 1013904223
                let first=seed%100,last=min(99,first+seed%7)
                coverage.insert(first...last);known.formUnion(first...last)
            }
            let missing=Set(coverage.missing(in:0...99).flatMap{Array($0)})
            XCTAssertEqual(missing,Set(UInt64(0)...99).subtracting(known))
        }
        var edge=PageCoverage();edge.insert((UInt64.max-2)...UInt64.max)
        XCTAssertEqual(edge.missing(in:(UInt64.max-3)...UInt64.max),[(UInt64.max-3)...(UInt64.max-3)])
    }
    func testSparseSavedPagesProduceExactMissingCountAcrossRestart()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:1000)
        for index:UInt64 in 1010..<1090 {_=try await store.append(Data([1]),index:index,pendant:"example",stream:stream.id)}
        let before=try await store.missingPages(pendant:"example",stream:stream.id,oldest:1000,lastComplete:1099)
        XCTAssertEqual(before.saved,80);XCTAssertEqual(before.count,20);XCTAssertEqual(before.first,1000);XCTAssertEqual(before.leadingGap,10)
        let reopened=try PageStore(root:root)
        _=try await reopened.append(Data([2]),index:1000,pendant:"example",stream:stream.id)
        let after=try await reopened.missingPages(pendant:"example",stream:stream.id,oldest:1000,lastComplete:1099)
        XCTAssertEqual(after.count,19);XCTAssertEqual(after.first,1001)
        let progress=CollectionProgress(oldest:1000,newest:1100,free:nil,total:nil,savedThrough:1000,missingPages:after.count)
        XCTAssertEqual(progress.pagesToDownload,19)
    }
    func testLaterSavedRangeUploadsWhileTheMissingPrefixStillBlocksRelease()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:100)
        for index:UInt64 in 105...112 {_=try await store.append(Data([UInt8(index)]),index:index,pendant:"example",stream:stream.id)}
        let late=try await store.bundle(pendant:"example",stream:stream.id,minimumPages:8)
        XCTAssertEqual(late?.first,105);XCTAssertEqual(late?.last,112)
        let body=try JSONDecoder().decode(UploadBundle.self,from:Data(contentsOf:late!.file))
        XCTAssertEqual(body.firstPage,100)
        try await store.markUploaded(id:late!.id)
        let blocked=try await store.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:112)
        XCTAssertNil(blocked)
        let boundary=try await store.savedThrough(pendant:"example",stream:stream.id)
        XCTAssertNil(boundary)
        let reopened=try PageStore(root:root)
        for index:UInt64 in 100...104 {_=try await reopened.append(Data([UInt8(index)]),index:index,pendant:"example",stream:stream.id)}
        let head=try await reopened.bundle(pendant:"example",stream:stream.id)
        XCTAssertEqual(head?.first,100);XCTAssertEqual(head?.last,104)
        try await reopened.markUploaded(id:head!.id)
        let noReplay=try await reopened.bundle(pendant:"example",stream:stream.id)
        XCTAssertNil(noReplay)
        let acknowledged=try await reopened.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:112)
        XCTAssertEqual(acknowledged,112)
    }
    func testArchivedRecoveryCopiesAreNotNewGapUploads()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),old=try await store.prepare(pendant:"example",first:10)
        for index:UInt64 in 12...14 {_=try await store.append(Data([1]),index:index,pendant:"example",stream:old.id)}
        _=try await store.beginStream(pendant:"example",first:100)
        try await store.recoverBundles()
        let pending=try await store.pending()
        XCTAssertTrue(pending.isEmpty)
    }
    func testGapAndLateUploadSurviveRecoveryWithoutDuplicatingPackages()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:10)
        for index:UInt64 in [12,13,16,17] {_=try await store.append(Data([1]),index:index,pendant:"example",stream:stream.id)}
        try await store.recoverBundles()
        let first=try await store.pending()
        XCTAssertEqual(first.map{$0.first},[12,16])
        let restarted=try PageStore(root:root)
        try await restarted.recoverBundles()
        let second=try await restarted.pending()
        XCTAssertEqual(first.map(\.id),second.map(\.id))
        let missing=try await restarted.missingPages(pendant:"example",stream:stream.id,oldest:10,lastComplete:17)
        XCTAssertEqual(missing.count,4)
        let through=try await restarted.savedThrough(pendant:"example",stream:stream.id)
        XCTAssertNil(through)
    }
}
