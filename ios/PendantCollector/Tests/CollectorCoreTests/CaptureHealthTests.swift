import XCTest
@testable import CollectorCore

final class CaptureHealthTests:XCTestCase {
    let base=Date(timeIntervalSince1970:1_700_000_000)
    func page(_ records:[Data],uptime:UInt64=10000)->Data {
        let body=Wire.int(1,UInt64(base.timeIntervalSince1970*1000))+Wire.int(2,uptime)+records.reduce(Data()){$0+Wire.bytes(3,$1)}
        return Wire.bytes(2,Wire.int(5,100)+Wire.bytes(6,body))
    }
    func log(_ text:String,offset:UInt64=0)->Data {Wire.int(1,offset)+Wire.bytes(10,Wire.bytes(1,Data(text.utf8)))}
    func audio(offset:UInt64=0)->Data {Wire.int(1,offset)+Wire.bytes(2,Wire.bytes(4,Data([0xb8,0])))}
    func testFirmwareFailureRemainsUntilNewerSavedAudio() throws {
        var h=CaptureHealth()
        h.observe(Wire.captureEvidence(page([audio(),log("<err> audio: Audio processing failed: -99",offset:100)])),pendant:"sample",now:base.addingTimeInterval(2))
        XCTAssertTrue(h.needsAttention)
        h.observe(CaptureEvidence(audioAt:base),pendant:"sample",now:base.addingTimeInterval(2))
        XCTAssertTrue(h.needsAttention)
        h=try JSONDecoder().decode(CaptureHealth.self,from:JSONEncoder().encode(h))
        XCTAssertTrue(h.needsAttention)
        h.observe(CaptureEvidence(audioAt:base.addingTimeInterval(6)),pendant:"sample",now:base.addingTimeInterval(7))
        XCTAssertFalse(h.needsAttention)
        h.observe(CaptureEvidence(faultAt:base,faultCode:"audio_processing_failed"),pendant:"sample",now:base.addingTimeInterval(2))
        XCTAssertFalse(h.needsAttention,"Old replay cannot overwrite newer recovery")
    }
    func testQuietAndStopMarkersNeitherFailNorConfirmAudio() {
        let quiet=Wire.captureEvidence(page([Wire.bytes(2,Wire.int(9,1)),log("<inf> audio: quiet")]))
        XCTAssertNil(quiet.audioAt);XCTAssertNil(quiet.faultAt)
    }
    func testLogBootTimeOrdersQueuedFaultBeforeLaterAudio() {
        let evidence=Wire.captureEvidence(page([audio(offset:6000),log("[00:00:09.500,000] <err> pdm_mic: Failed to allocate buffer: -99",offset:2000)]))
        XCTAssertEqual(evidence.faultAt,base.addingTimeInterval(-0.5))
        var h=CaptureHealth();h.observe(evidence,pendant:"sample",now:base.addingTimeInterval(7))
        XCTAssertFalse(h.needsAttention)
    }
    func testBufferedFramesDoNotPrematurelyClearAFailure() {
        var h=CaptureHealth();h.observe(CaptureEvidence(audioAt:base.addingTimeInterval(0.1),faultAt:base,faultCode:"audio_processing_failed"),pendant:"sample",now:base.addingTimeInterval(1))
        XCTAssertTrue(h.needsAttention)
    }
    func testNegativeRecordOffsetsRemainValidRecordingEvidence() {
        let record=Wire.int(1,UInt64(bitPattern:Int64(-100)))+Wire.bytes(2,Wire.bytes(4,Data([0xb8,0])))
        XCTAssertEqual(Wire.captureEvidence(page([record])).audioAt,base.addingTimeInterval(-0.1))
    }
    func testFutureEvidenceCannotClearAnExistingFailure() {
        var h=CaptureHealth();h.observe(CaptureEvidence(faultAt:base,faultCode:"audio_processing_failed"),pendant:"sample",now:base)
        h.observe(CaptureEvidence(audioAt:base.addingTimeInterval(100)),pendant:"sample",now:base)
        XCTAssertTrue(h.needsAttention)
    }
    func testHistoricalReceiptDoesNotMakeCaptureFreshOrSendAnAlert() {
        var h=CaptureHealth();h.observe(CaptureEvidence(audioAt:base,faultAt:base.addingTimeInterval(1),faultCode:"microphone_buffer_failed"),pendant:"sample",now:base.addingTimeInterval(86400))
        XCTAssertTrue(h.needsAttention)
        XCTAssertTrue(CollectionFeedback.stale(h.audioAt,now:base.addingTimeInterval(86400),after:120))
        XCTAssertFalse(h.shouldAlert(now:base.addingTimeInterval(86400),lastAlertedAt:nil))
        XCTAssertTrue(h.shouldAlert(now:base.addingTimeInterval(2),lastAlertedAt:nil))
        XCTAssertFalse(h.shouldAlert(now:base.addingTimeInterval(2),lastAlertedAt:h.faultAt))
    }
    func testUnrelatedAndMalformedPagesDoNotInventCaptureEvidence() {
        XCTAssertEqual(Wire.captureEvidence(Data([255])),CaptureEvidence())
        XCTAssertEqual(Wire.captureEvidence(page([log("<err> transfer: failed to allocate buffer")])),CaptureEvidence())
    }
    func testStopThenResumeSurvivesAnOutstandingDownloadWrite() {
        var q=BluetoothCommandQueue();q.enqueue(.download)
        XCTAssertEqual(q.next(at:base),.download)
        q.enqueue(.recordOnly);q.enqueue(.download)
        _=q.completed()
        XCTAssertEqual(q.next(at:base),.recordOnly);_=q.completed()
        XCTAssertEqual(q.next(at:base),.download)
    }
    func testRedundantModeCommandsDoNotResetHealthyTransfersButIntentionalReplayDoes() {
        var q=BluetoothCommandQueue();q.enqueue(.download)
        XCTAssertEqual(q.next(at:base),.download);_=q.completed()
        q.enqueue(.status);XCTAssertEqual(q.next(at:base),.status);_=q.completed()
        q.enqueue(.download);XCTAssertNil(q.next(at:base))
        q.enqueue(.download,restartTransfer:true);XCTAssertEqual(q.next(at:base),.download);_=q.completed()
        q.enqueue(.recordOnly);q.enqueue(.download)
        XCTAssertEqual(q.next(at:base),.recordOnly);_=q.completed()
        XCTAssertEqual(q.next(at:base),.download);_=q.completed()
        q.reset();q.enqueue(.download);XCTAssertEqual(q.next(at:base),.download)
    }
}
