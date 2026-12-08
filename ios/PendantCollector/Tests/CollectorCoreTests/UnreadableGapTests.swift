import XCTest
@testable import CollectorCore

final class UnreadableGapTests:XCTestCase {
    let pendant="11111111-1111-4111-8111-111111111111"
    let stream="22222222-2222-4222-8222-222222222222"
    let now=Date(timeIntervalSince1970:1000)
    func evidence(first:UInt64=10,count:UInt64=3,stream:String?=nil)->UnreadableGap {
        var value=UnreadableGap();value.configure(pendant:pendant,stream:stream ?? self.stream,first:first,count:count);return value
    }
    func fail(_ value:inout UnreadableGap,pass:String,connection:String) {
        guard let bounds=value.bounds else{return}
        for page in bounds {value.rejected(page:page,reason:"firmware_read_error",code:1,pass:pass,connection:connection)}
    }
    func testEveryPageMustFailAcrossThreePassesAndAReconnect() {
        var value=evidence()
        for pass in ["a","b","c"] {fail(&value,pass:pass,connection:"one")}
        XCTAssertFalse(value.eligible);XCTAssertTrue(value.needsReconnect(connection:"one"))
        XCTAssertFalse(value.needsReconnect(connection:"two"))
        value.rejected(page:10,reason:"firmware_read_error",code:2,pass:"d",connection:"two")
        XCTAssertFalse(value.eligible)
        fail(&value,pass:"d",connection:"two");XCTAssertTrue(value.eligible)
    }
    func testDuplicateErrorsTimeoutsMalformedPagesAndUnknownCodesDoNotQualify() {
        var value=evidence()
        for _ in 0..<10 {fail(&value,pass:"a",connection:"one")}
        XCTAssertEqual(value.completePasses.count,1)
        for reason in ["save_error","malformed_page","timeout","disconnected"] {
            for page:UInt64 in 10...12 {value.rejected(page:page,reason:reason,code:1,pass:reason,connection:"two")}
        }
        value.rejected(page:11,reason:"firmware_read_error",code:99,pass:"unknown",connection:"two")
        value.rejected(page:nil,reason:"firmware_read_error",code:1,pass:"unknown",connection:"two")
        XCTAssertEqual(value.completePasses.count,1);XCTAssertFalse(value.eligible)
    }
    func testStrictPageLimitAndScopeChanges() {
        var allowed=evidence(count:499)
        for (pass,connection) in [("a","one"),("b","one"),("c","two")] {fail(&allowed,pass:pass,connection:connection)}
        XCTAssertTrue(allowed.eligible)
        XCTAssertNil(evidence(count:500).bounds);XCTAssertNil(evidence(count:0).bounds)
        XCTAssertNil(evidence(first:UInt64.max,count:3).bounds)
        allowed.configure(pendant:pendant,stream:stream,first:10,count:498)
        XCTAssertFalse(allowed.eligible);XCTAssertTrue(allowed.passes.isEmpty)
        fail(&allowed,pass:"a",connection:"one")
        allowed.configure(pendant:pendant,stream:"33333333-3333-4333-8333-333333333333",first:10,count:498)
        XCTAssertTrue(allowed.passes.isEmpty)
    }
    func testEvidenceSurvivesRestartAndDoesNotBecomeSavedCoverage() throws {
        var value=evidence()
        for (pass,connection) in [("a","one"),("b","one"),("c","two")] {fail(&value,pass:pass,connection:connection)}
        let restored=try JSONDecoder().decode(UnreadableGap.self,from:JSONEncoder().encode(value))
        XCTAssertEqual(value,restored);XCTAssertTrue(restored.eligible)
    }
    func testAuthorizationRequiresUploadedReadableBoundaryAndHonorsToggle()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:pendant,first:10)
        var value=evidence(stream:state.id)
        for (pass,connection) in [("a","one"),("b","one"),("c","two")] {fail(&value,pass:pass,connection:connection)}
        _=try await store.appendForCollection(Data([13]),index:13,pendant:pendant,stream:state.id)
        _=try await store.bundle(pendant:pendant,stream:state.id,minimumPages:1)
        let before=try await store.authorizeAutomaticDiscard(value,pendant:pendant,stream:state.id,oldest:10,lastComplete:13,at:now)
        XCTAssertFalse(before)
        let pending=try await store.pending();try await store.markUploaded(id:XCTUnwrap(pending.first).id)
        let tail=try await store.authorizeAutomaticDiscard(value,pendant:pendant,stream:state.id,oldest:10,lastComplete:12,at:now)
        XCTAssertFalse(tail)
        let authorized=try await store.authorizeAutomaticDiscard(value,pendant:pendant,stream:state.id,oldest:10,lastComplete:13,at:now)
        XCTAssertTrue(authorized)
        let disabled=try await store.manualCleanupStep(pendant:pendant,stream:state.id,oldest:10,automaticEnabled:false,at:now)
        XCTAssertNil(disabled)
        let enabled=try await store.manualCleanupStep(pendant:pendant,stream:state.id,oldest:10,automaticEnabled:true,at:now)
        XCTAssertEqual(enabled,.delete(10))
        let retained=try await store.prepare(pendant:pendant,first:10)
        XCTAssertNil(retained.acknowledged);XCTAssertEqual(retained.first,10)
        XCTAssertTrue(FileManager.default.fileExists(atPath:root.appendingPathComponent(pendant+"/"+state.id+"/13.bin").path))
        let ledger=try JSONDecoder().decode([AutomaticDiscardRecord].self,from:Data(contentsOf:root.appendingPathComponent("automatic-discard-log.json")))
        XCTAssertEqual(ledger.count,1);XCTAssertTrue(ledger[0].evidence.eligible)
        try await store.saveUnreadableGap(value)
        let reopened=try PageStore(root:root);XCTAssertEqual(reopened.initialUnreadableGap,value)
    }
    func testGapAfterConfirmedSavedPrefixCanBeAuthorizedWithoutChangingCustody()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:pendant,first:1)
        for page:UInt64 in [1,2,3,7] {_=try await store.appendForCollection(Data([UInt8(page)]),index:page,pendant:pendant,stream:state.id)}
        while try await store.bundle(pendant:pendant,stream:state.id,minimumPages:1) != nil {}
        for chunk in try await store.pending() {try await store.markUploaded(id:chunk.id)}
        try await store.confirmAcknowledgement(pendant:pendant,stream:state.id,through:3,verifiedThrough:3)
        var value=evidence(first:4,stream:state.id)
        for (pass,connection) in [("a","one"),("b","one"),("c","two")] {fail(&value,pass:pass,connection:connection)}
        let authorized=try await store.authorizeAutomaticDiscard(value,pendant:pendant,stream:state.id,oldest:4,lastComplete:7,at:now)
        XCTAssertTrue(authorized)
        let command=try await store.manualCleanupStep(pendant:pendant,stream:state.id,oldest:4,automaticEnabled:true,at:now)
        XCTAssertEqual(command,.delete(4))
        let retained=try await store.prepare(pendant:pendant,first:4)
        XCTAssertEqual(retained.acknowledged,3)
    }
    func testActivationRequiresExactAuthorizedLimitAndConsumesTheRequest()throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
        defer{try? FileManager.default.removeItem(at:root)}
        let file=root.appendingPathComponent("auto-discard-policy-request.json")
        func write(limit:Int)throws {
            let value:[String:Any]=["kind":"unreadable-gaps","limit":limit,"expiresAtMs":Date().addingTimeInterval(60).timeIntervalSince1970*1000]
            try JSONSerialization.data(withJSONObject:value).write(to:file)
        }
        try write(limit:500);let denied=try PageStore(root:root);XCTAssertFalse(denied.autoDiscardRequested)
        try write(limit:499);let allowed=try PageStore(root:root);XCTAssertTrue(allowed.autoDiscardRequested)
        XCTAssertFalse(FileManager.default.fileExists(atPath:file.path))
        let reopened=try PageStore(root:root);XCTAssertFalse(reopened.autoDiscardRequested)
    }
    func testRecentlyRecoveredPageAndWrongStreamPreventAuthorization()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),state=try await store.prepare(pendant:pendant,first:10)
        var value=evidence(stream:state.id)
        for (pass,connection) in [("a","one"),("b","one"),("c","two")] {fail(&value,pass:pass,connection:connection)}
        _=try await store.appendForCollection(Data([11]),index:11,pendant:pendant,stream:state.id)
        _=try await store.appendForCollection(Data([13]),index:13,pendant:pendant,stream:state.id)
        while try await store.bundle(pendant:pendant,stream:state.id,minimumPages:1) != nil {}
        for chunk in try await store.pending() {try await store.markUploaded(id:chunk.id)}
        let changed=try await store.authorizeAutomaticDiscard(value,pendant:pendant,stream:state.id,oldest:10,lastComplete:13,at:now)
        XCTAssertFalse(changed)
        let wrong=try await store.authorizeAutomaticDiscard(value,pendant:pendant,stream:stream,oldest:10,lastComplete:13,at:now)
        XCTAssertFalse(wrong)
    }
}
