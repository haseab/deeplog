import XCTest
@testable import CollectorCore

final class RecoveryTests:XCTestCase {
    func testBluetoothInterruptionAndStorageFaultDoNotBecomeManualPause() {
        let now=Date()
        var control=CollectionControl()
        XCTAssertFalse(control.mayTransfer(at:now,bluetoothOn:false))
        XCTAssertTrue(control.mayTransfer(at:now,bluetoothOn:true))
        control.storageFailure(at:now)
        XCTAssertTrue(control.wantsCollection)
        XCTAssertFalse(control.pausedByUser)
        XCTAssertFalse(control.mayTransfer(at:now.addingTimeInterval(29)))
        XCTAssertTrue(control.mayTransfer(at:now.addingTimeInterval(31)))
        control.pause()
        XCTAssertFalse(control.mayTransfer(at:now.addingTimeInterval(100),bluetoothOn:true))
        control.start()
        XCTAssertTrue(control.mayTransfer(at:now.addingTimeInterval(101),bluetoothOn:true))
    }
    func testRetransmittedEnvelopeDoesNotConflictWithIdenticalFlashBytes()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:"example",first:1)
        let content=Wire.int(5,1)+Wire.bytes(6,Data([8,1]))
        let first=Wire.int(1,10)+Wire.bytes(2,content)
        let second=Wire.int(1,20)+Wire.bytes(2,content)
        _=try await store.append(first,index:1,pendant:"example",stream:state.id)
        let inserted=try await store.append(second,index:1,pendant:"example",stream:state.id)
        XCTAssertFalse(inserted)
        let file=root.appendingPathComponent("example/"+state.id+"/1.bin")
        XCTAssertEqual(try Data(contentsOf:file),first)
        let changed=Wire.int(1,30)+Wire.bytes(2,Wire.int(5,1)+Wire.bytes(6,Data([8,2])))
        do{_ = try await store.append(changed,index:1,pendant:"example",stream:state.id);XCTFail("Changed source was accepted")}
        catch CustodyError.conflictingPage{}
        XCTAssertEqual(try Data(contentsOf:file),first)
    }
    func testMissingUploadPackageRebuildsFromRetainedSourceWithoutLosingIdentity()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:"example",first:1)
        let raw=Data([1,2,3])
        _=try await store.append(raw,index:1,pendant:"example",stream:state.id)
        let bundle=try await store.bundle(pendant:"example",stream:state.id)!
        try FileManager.default.removeItem(at:bundle.file)
        try await store.recoverBundles()
        let pending=try await store.pending()
        XCTAssertEqual(pending.count,1);XCTAssertEqual(pending[0].id,bundle.id)
        let rebuilt=try JSONDecoder().decode(UploadBundle.self,from:Data(contentsOf:bundle.file))
        XCTAssertEqual(rebuilt.pages,[raw.base64EncodedString()])
        let retained=try await store.localPageCount();XCTAssertEqual(retained,1)
    }
    func testMissingSourceRemainsAnExplicitRecoveryFailure()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:"example",first:1)
        _=try await store.append(Data([1]),index:1,pendant:"example",stream:state.id)
        let bundle=try await store.bundle(pendant:"example",stream:state.id)!
        try FileManager.default.removeItem(at:bundle.file)
        try FileManager.default.removeItem(at:root.appendingPathComponent("example/"+state.id+"/1.bin"))
        do{try await store.recoverBundles();XCTFail("Missing source was fabricated")}
        catch CustodyError.missingPage{}
        let pending=try await store.pending();XCTAssertEqual(pending.count,1)
        XCTAssertFalse(pending[0].uploaded)
    }
}
