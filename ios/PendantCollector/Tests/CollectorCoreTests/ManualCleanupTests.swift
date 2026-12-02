import XCTest
@testable import CollectorCore

final class ManualCleanupTests:XCTestCase {
    let now=Date(timeIntervalSince1970:1000)
    func request()->ManualCleanup {
        ManualCleanup(id:"11111111-1111-4111-8111-111111111111",pendant:"22222222-2222-4222-8222-222222222222",stream:"33333333-3333-4333-8333-333333333333",first:10,last:12,expiresAtMs:1100000)
    }
    func testOnlyApprovedPagesAndConfirmedOldestAdvance() {
        var value=request()
        XCTAssertEqual(value.step(oldest:10,at:now,savedAuthorizedPages:false),.delete(10))
        XCTAssertEqual(value.step(oldest:10,at:now.addingTimeInterval(1),savedAuthorizedPages:false),.waiting)
        XCTAssertEqual(value.step(oldest:11,at:now.addingTimeInterval(2),savedAuthorizedPages:false),.delete(11))
        XCTAssertEqual(value.step(oldest:12,at:now.addingTimeInterval(3),savedAuthorizedPages:false),.delete(12))
        XCTAssertEqual(value.step(oldest:13,at:now.addingTimeInterval(4),savedAuthorizedPages:false),.finished)
        XCTAssertEqual(value.outcome,"complete")
        XCTAssertEqual(value.step(oldest:14,at:now.addingTimeInterval(5),savedAuthorizedPages:false),.finished)
    }
    func testSavedPagesExpiryAndUnexpectedReleaseStopCleanup() {
        var saved=request();XCTAssertEqual(saved.step(oldest:10,at:now,savedAuthorizedPages:true),.failed)
        var expired=request();XCTAssertEqual(expired.step(oldest:10,at:now.addingTimeInterval(101),savedAuthorizedPages:false),.failed)
        var jump=request();XCTAssertEqual(jump.step(oldest:10,at:now,savedAuthorizedPages:false),.delete(10))
        XCTAssertEqual(jump.step(oldest:12,at:now.addingTimeInterval(1),savedAuthorizedPages:false),.failed)
        var changed=request();XCTAssertEqual(changed.step(oldest:11,at:now,savedAuthorizedPages:false),.failed)
    }
    func testRetriesAreBoundedAndNeverEscalateThePage() {
        var value=request()
        for offset in [0,3,6] {XCTAssertEqual(value.step(oldest:10,at:now.addingTimeInterval(Double(offset)),savedAuthorizedPages:false),.delete(10))}
        XCTAssertEqual(value.step(oldest:10,at:now.addingTimeInterval(9),savedAuthorizedPages:false),.failed)
    }
    func testAuditSurvivesRestartAndDoesNotAdvanceCustody()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let pendant=request().pendant,store=try PageStore(root:root)
        let state=try await store.prepare(pendant:pendant,first:10)
        let value=ManualCleanup(id:request().id,pendant:pendant,stream:state.id,first:10,last:12,expiresAtMs:1100000)
        try JSONEncoder().encode(value).write(to:root.appendingPathComponent("manual-cleanup-request.json"))
        let step=try await store.manualCleanupStep(pendant:pendant,stream:state.id,oldest:10,at:now)
        XCTAssertEqual(step,.delete(10))
        let reopened=try PageStore(root:root)
        let wait=try await reopened.manualCleanupStep(pendant:pendant,stream:state.id,oldest:10,at:now.addingTimeInterval(1))
        XCTAssertEqual(wait,.waiting)
        let retained=try await reopened.prepare(pendant:pendant,first:10)
        XCTAssertNil(retained.acknowledged);XCTAssertEqual(retained.first,10)
        let unrelated=try await reopened.manualCleanupStep(pendant:pendant,stream:request().stream,oldest:10,at:now)
        XCTAssertNil(unrelated)
    }
}
