import XCTest
@testable import CollectorCore

final class ResetPrefixTests:XCTestCase {
    func testRepairRequiresIdenticalOverlapAndFreshConfirmation() async throws {
        for conflict in [true,false] {
            let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer{try? FileManager.default.removeItem(at:root)}
            let store=try PageStore(root:root)
            let old=try await store.beginStream(pendant:"example",first:1)
            func page(_ n:UInt64,_ extra:UInt64=0)->Data {
                Wire.bytes(2,Wire.int(5,n)+Wire.bytes(6,Wire.int(1,1_800_000_000_000+n+extra)))
            }
            for n:UInt64 in 1...521 {_=try await store.append(page(n),index:n,pendant:"example",stream:old.id)}
            try await store.recoverBundles()
            for item in try await store.pending(){try await store.markUploaded(id:item.id)}
            _=try await store.beginResetStream(pendant:"example",first:1,newest:519)
            let current=try await store.beginResetStream(pendant:"example",first:1,newest:518)
            for n:UInt64 in 506...521 {
                _=try await store.append(page(n,conflict && n==521 ? 1:0),index:n,pendant:"example",stream:current.id)
            }
            let count=try await store.restoreResetPrefix(pendant:"example",stream:current.id,oldest:1,lastComplete:521)
            XCTAssertEqual(count,conflict ? 0:505)
            let ack=try await store.maximumAcknowledgement(pendant:"example",stream:current.id,transcribed:521)
            XCTAssertNil(ack)
            if !conflict {
                for item in try await store.pending(){try await store.markUploaded(id:item.id)}
                let reopened=try PageStore(root:root)
                let confirmed=try await reopened.maximumAcknowledgement(pendant:"example",stream:current.id,transcribed:521)
                XCTAssertEqual(confirmed,521)
            }
        }
    }
    func testRollbackIntoReleasedBundleAfterRestart() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root)
        let old=try await store.beginStream(pendant:"example",first:1)
        func page(_ n:UInt64)->Data {
            Wire.bytes(2,Wire.int(5,n)+Wire.bytes(6,Wire.int(1,1_800_000_000_000+n)))
        }
        for n:UInt64 in 1...220 {_=try await store.append(page(n),index:n,pendant:"example",stream:old.id)}
        try await store.recoverBundles()
        for item in try await store.pending(){try await store.markUploaded(id:item.id)}
        // A blocked import path must not prevent retention of new releases.
        try Data().write(to:root.appendingPathComponent("ReleaseCache"))
        try await store.confirmAcknowledgement(pendant:"example",stream:old.id,through:199,verifiedThrough:220)
        let current=try await store.beginResetStream(pendant:"example",first:10,newest:221)
        for n:UInt64 in 190...220 {_=try await store.append(page(n),index:n,pendant:"example",stream:current.id)}
        let reopened=try PageStore(root:root)
        let count=try await reopened.restoreResetPrefix(pendant:"example",stream:current.id,oldest:10,lastComplete:220)
        XCTAssertEqual(count,180)
        let safe=try await reopened.maximumAcknowledgement(pendant:"example",stream:current.id,transcribed:220)
        XCTAssertNil(safe)
    }
    func testWarningBeforeFullAndWhenReplaying() {
        var watch=StorageWatch()
        let start=Date()
        func check(_ newest:UInt64,_ count:Int,_ seconds:Double)->String? {
            watch.warning(stream:"example",newest:newest,used:newest,total:100,duplicates:count,now:start.addingTimeInterval(seconds))
        }
        XCTAssertNil(check(10,0,0))
        XCTAssertNotNil(check(10,600,601))
        XCTAssertNil(check(11,601,602))
        XCTAssertNotNil(check(90,602,603))
        XCTAssertNotNil(check(100,603,604))
    }
}
