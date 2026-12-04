import XCTest
@testable import CollectorCore

final class FeedbackTests:XCTestCase {
    func testRecordingLagMeasuresElapsedTimeRatherThanAddingAudio() {
        let now=Date(timeIntervalSince1970:100000),boundary=now.addingTimeInterval(-21600)
        let lag=CollectionFeedback.recordingLag(confirmedThrough:boundary,oldestPending:now.addingTimeInterval(-18000),now:now)
        XCTAssertEqual(lag?.seconds,21600)
        XCTAssertEqual(lag?.since,boundary)
        XCTAssertEqual(lag?.isPendingStart,false)
        // An older pending source must not disappear behind a later processed stream.
        let earlier=boundary.addingTimeInterval(-600)
        let repair=CollectionFeedback.recordingLag(confirmedThrough:boundary,oldestPending:earlier,now:now)
        XCTAssertEqual(repair?.since,earlier)
        XCTAssertEqual(repair?.isPendingStart,true)
        XCTAssertNil(CollectionFeedback.recordingLag(confirmedThrough:now.addingTimeInterval(1),oldestPending:nil,now:now))
        XCTAssertNil(CollectionFeedback.recordingLag(confirmedThrough:nil,oldestPending:nil,now:now))
        XCTAssertEqual(CollectionFeedback.recordingLag(confirmedThrough:nil,oldestPending:earlier,now:now)?.since,earlier)
    }
    func testFreshnessRejectsMissingAndFutureObservations() {
        let now=Date(timeIntervalSince1970:100)
        XCTAssertTrue(CollectionFeedback.stale(nil,now:now))
        XCTAssertTrue(CollectionFeedback.stale(now.addingTimeInterval(1),now:now))
        XCTAssertTrue(CollectionFeedback.stale(now.addingTimeInterval(-46),now:now))
        XCTAssertFalse(CollectionFeedback.stale(now.addingTimeInterval(-45),now:now))
    }
    func testConnectedDeviceBacklogIsNotDiscoveryOrCaughtUp() {
        XCTAssertEqual(CollectionFeedback.summary(connected:true,paused:false,saving:0,devicePages:9000,serverError:false,serverFresh:true),"Catching up from Pendant storage")
        XCTAssertEqual(CollectionFeedback.summary(connected:true,paused:false,saving:600,devicePages:9000,serverError:true,serverFresh:true),"Phone saving cannot keep up")
        XCTAssertEqual(CollectionFeedback.summary(connected:true,paused:false,saving:0,devicePages:0,serverError:true,serverFresh:false),"Checking server progress")
    }
    func testIntentionalServerPauseIsDistinctFromStaleErrorsAndMissingWorkers() {
        XCTAssertEqual(CollectionFeedback.summary(connected:true,paused:false,saving:0,devicePages:0,serverError:true,serverFresh:true,processingEnabled:false,workerAvailable:false),"Server transcription paused")
        XCTAssertEqual(CollectionFeedback.summary(connected:true,paused:false,saving:0,devicePages:0,serverError:true,serverFresh:true,processingEnabled:true,workerAvailable:false),"Server processor is not responding")
        XCTAssertEqual(CollectionFeedback.summary(connected:true,paused:false,saving:0,devicePages:0,serverError:true,serverFresh:false,processingEnabled:false,workerAvailable:false),"Checking server progress")
    }
    func testExportExcludesSourceIdentityAndPayloadAndKeepsBoundedTransitions()async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root)
        for index in 0..<140 {
            try await store.observeConnection(radio:"poweredOn",authorization:"allowed",collecting:true,connected:index%2==0,lastContact:Date())
        }
        try await store.observeUpload(cellular:false,httpStatus:200,stored:true,transport:"immediate",chunkID:"example-private-receipt")
        try Data("private audio".utf8).write(to:root.appendingPathComponent("source.bin"))
        try Data("private transcript".utf8).write(to:root.appendingPathComponent("activity-status.json"))
        try Data("{\"storage\":{\"oldest\":1,\"backendHost\":\"https://private.example.com\"}}".utf8).write(to:root.appendingPathComponent("device-state.json"))
        let data=try await store.diagnosticExport(),text=String(decoding:data,as:UTF8.self)
        XCTAssertFalse(text.contains("example-private-receipt"))
        XCTAssertFalse(text.contains("private.example.com"))
        XCTAssertFalse(text.contains("private audio"))
        XCTAssertFalse(text.contains("private transcript"))
        let object=try JSONSerialization.jsonObject(with:data) as! [String:Any]
        XCTAssertEqual((object["diagnostic-events"] as? [Any])?.count,128)
        XCTAssertEqual((object["transfer-events"] as? [Any])?.count,1)
        let reopened=try PageStore(root:root)
        try await reopened.observeConnection(radio:"poweredOn",authorization:"allowed",collecting:true,connected:false,lastContact:Date())
        let saved=try JSONSerialization.jsonObject(with:await reopened.diagnosticExport()) as! [String:Any]
        XCTAssertEqual((saved["diagnostic-events"] as? [Any])?.count,128)
    }
}
