import XCTest
@testable import CollectorCore

final class PendantAlertTests: XCTestCase {
    let start = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ seconds: Double) -> Date { start.addingTimeInterval(seconds) }

    func testStorageThresholdsAndEscalation() throws {
        XCTAssertNil(PendantAlert.storageLevel(used: 0, total: 0))
        XCTAssertNil(PendantAlert.storageLevel(used: nil, total: 100))
        XCTAssertEqual([89, 90, 97, 98, 99, 100].map { PendantAlert.storageLevel(used: UInt64($0), total: 100) }, [0,1,1,2,2,3])
        var watch = StorageWatch()
        XCTAssertTrue(watch.warning(stream:"example", newest:98, used:98, total:100, duplicates:0, now:start)?.contains("98%") == true)
    }

    func testIncidentHistorySurvivesRelaunchUntilResolved() throws {
        var history = AlertIncidents()
        history.mark(.storage, level: 1)
        let data = try JSONEncoder().encode(history)
        history = try JSONDecoder().decode(AlertIncidents.self, from: data)
        XCTAssertFalse(history.shouldSend(.storage, level: 1))
        XCTAssertTrue(history.shouldSend(.battery, level: 1))
        XCTAssertTrue(history.shouldSend(.storage, level: 2))
        history.mark(.storage, level: 2)
        XCTAssertFalse(history.shouldSend(.storage, level: 1))
        history.mark(.storage, level: 0)
        XCTAssertTrue(history.shouldSend(.storage, level: 1))
    }

    func testLowBatteryRequiresEvidence() {
        func level(_ percent: UInt64, _ state: UInt64) -> Int? {
            PendantAlertPolicy.batteryLevel(.init(percent: percent, state: state))
        }
        XCTAssertEqual(level(21,2),0)
        XCTAssertEqual(level(20,2),1)
        XCTAssertEqual(level(6,2),1)
        XCTAssertEqual(level(5,2),2)
        XCTAssertEqual(level(5,1),0)
        XCTAssertNil(level(5,0))
    }

    func testImportRequiresBacklogAndRecordingAndResetsWithAudio() {
        var p = PendantAlertPolicy()
        func check(_ seconds: Double, _ missing: UInt64?, _ state: UInt64, _ progress: Date? = nil) -> Int? {
            p.observe(missing: missing, recording: state, lastImport: progress, queueFresh: true, now: at(seconds)).importLevel
        }
        XCTAssertEqual(check(0, 0, 1), 0)
        XCTAssertEqual(check(120, 5, 1), 0)
        XCTAssertEqual(check(1919, 6, 1), 0)
        XCTAssertEqual(check(1920, 6, 1), 1)
        XCTAssertEqual(check(1930, 6, 1, at(1929)), 0)
        XCTAssertNil(check(4000, 6, 2))
        XCTAssertNil(check(4001, nil, 1))
        XCTAssertEqual(check(4002, 0, 1), 0)
        XCTAssertEqual(check(5000, 2, 2), 0)
        XCTAssertEqual(check(9000, 2, 1), 0)
    }

    func testUploadRequiresBothQueuesAndFreshEvidence() throws {
        var p = PendantAlertPolicy()
        func check(_ seconds: Double, _ missing: UInt64?, fresh: Bool = true) -> Int? {
            p.observe(missing: missing, recording: 2, lastImport: nil, queueFresh: fresh, now: at(seconds)).uploadLevel
        }
        XCTAssertEqual(check(0, 100), 0)
        p.queue(waiting: true, lastUpload: nil, now: start)
        XCTAssertEqual(check(3599, 2), 0)
        p = try JSONDecoder().decode(PendantAlertPolicy.self, from: JSONEncoder().encode(p))
        XCTAssertEqual(check(3600, 0), 0)
        XCTAssertNil(check(3601, nil))
        XCTAssertNil(check(3602, 1, fresh: false))
        XCTAssertEqual(check(3603, 1), 1)
        p.queue(waiting: true, lastUpload: at(3604), now: at(3605))
        XCTAssertEqual(check(3605, 2), 0)
        p.queue(waiting: false, lastUpload: nil, now: at(3610))
        XCTAssertEqual(check(8000, 2), 0)
    }

    func testStoppedRequiresPriorActivityAndRepeatedExplicitStatus() {
        var p = PendantAlertPolicy()
        func stopped(_ t: Double, _ state: UInt64?) -> Bool? {
            p.observe(missing: 0, recording: state, lastImport: nil, queueFresh: true, now: at(t)).stopped
        }
        XCTAssertNil(stopped(0, 0))
        XCTAssertEqual(stopped(1, 1), false)
        XCTAssertEqual(stopped(10, 0), false)
        XCTAssertEqual(stopped(129, 0), false)
        XCTAssertEqual(stopped(130, 0), true)
        XCTAssertEqual(stopped(131, 2), false)
        XCTAssertNil(stopped(140, nil))
        XCTAssertNil(stopped(500, 0))
    }
}
