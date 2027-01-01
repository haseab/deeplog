import XCTest
@testable import CollectorCore

final class WatchRecoveryTests: XCTestCase {
    func testBoundedRecoveryAndNewIncident() {
        var gate = WatchRecovery()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        func check(_ elapsed: Double, progress: Date? = nil) -> Bool {
            gate.begin("import", at: start.addingTimeInterval(elapsed), lastAudio: progress,
                       lastUpload: nil, missing: 10, pending: 0)
        }
        XCTAssertTrue(check(0))
        XCTAssertFalse(check(299))
        XCTAssertTrue(check(300))
        XCTAssertTrue(check(600))
        XCTAssertFalse(check(900))
        XCTAssertFalse(check(1800,progress:start.addingTimeInterval(900)))
        XCTAssertTrue(check(3600,progress:start.addingTimeInterval(900)))
    }

    func testNeverRetryWithoutBacklogOrAfterProgress() {
        var gate = WatchRecovery()
        let now = Date()
        func check(_ reason: String, _ missing: UInt64?, _ count: Int, _ last: Date? = nil) -> Bool {
            gate.begin(reason, at:now, lastAudio:nil, lastUpload:last, missing:missing, pending:count)
        }
        XCTAssertFalse(check("unknown",8,1))
        XCTAssertFalse(check("upload",nil,1))
        XCTAssertFalse(check("upload",0,1))
        XCTAssertFalse(check("upload",8,0))
        XCTAssertFalse(check("upload",8,1,now))
        XCTAssertTrue(check("upload",8,1,now.addingTimeInterval(-3601)))
    }
}
