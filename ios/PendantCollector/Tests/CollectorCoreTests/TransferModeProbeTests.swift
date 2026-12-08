import XCTest
@testable import CollectorCore

final class TransferModeProbeTests:XCTestCase {
    func testUnsolicitedStatusCannotHideMissingWriteCharacteristic() {
        let now=Date();var health=TransportRecovery()
        health.enter(.services,at:now)
        health.receivedStatus(at:now.addingTimeInterval(1),transportReady:false)
        XCTAssertEqual(health.stage,.services)
        XCTAssertEqual(health.fault(at:now.addingTimeInterval(16)),.setupTimeout)
        health.enter(.notifications,at:now.addingTimeInterval(17))
        health.receivedStatus(at:now.addingTimeInterval(18),transportReady:true)
        XCTAssertEqual(health.stage,.ready);XCTAssertNil(health.fault(at:now.addingTimeInterval(40)))
    }
    func testPrivateRequestIsBoundedAndConsumedOnce() throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
        let file=root.appendingPathComponent("transfer-probe-request.json")
        let request:[String:Any]=["kind":"batch-live","expiresAtMs":Date().addingTimeInterval(120).timeIntervalSince1970*1000]
        try JSONSerialization.data(withJSONObject:request).write(to:file)
        XCTAssertTrue(try PageStore(root:root).transferProbeRequested)
        XCTAssertFalse(try PageStore(root:root).transferProbeRequested)
        try JSONSerialization.data(withJSONObject:["kind":"batch-live","expiresAtMs":0]).write(to:file)
        XCTAssertFalse(try PageStore(root:root).transferProbeRequested)
    }
    func testPhasesRequireWrittenRestorationBeforeCompletion() {
        let now=Date(timeIntervalSince1970:2000);var probe=TransferModeProbe()
        XCTAssertEqual(probe.desired(at:now),0)
        probe.written(mode:0,at:now)
        XCTAssertEqual(probe.desired(at:now.addingTimeInterval(29)),0)
        XCTAssertEqual(probe.desired(at:now.addingTimeInterval(30)),1)
        probe.written(mode:1,at:now.addingTimeInterval(31))
        XCTAssertEqual(probe.desired(at:now.addingTimeInterval(90)),2)
        probe.completeIfReady(at:now.addingTimeInterval(120));XCTAssertTrue(probe.running)
        probe.written(mode:2,at:now.addingTimeInterval(121));probe.completeIfReady(at:now.addingTimeInterval(121))
        XCTAssertFalse(probe.running);XCTAssertTrue(probe.restoredBatch)
    }
    func testBacklogAndRecentAudioAreMeasuredSeparately() {
        let now=Date(timeIntervalSince1970:2000);var probe=TransferModeProbe()
        probe.written(mode:0,at:now)
        probe.page(index:1,recordedMs:1000,audio:true,at:now)
        probe.written(mode:1,at:now.addingTimeInterval(30))
        probe.page(index:2,recordedMs:2020000,audio:true,at:now.addingTimeInterval(30))
        probe.page(index:3,recordedMs:2020000,audio:false,at:now.addingTimeInterval(30))
        XCTAssertEqual(probe.samples[0].recentAudioPages,0)
        XCTAssertEqual(probe.samples[1].recentAudioPages,1)
        XCTAssertEqual(probe.samples[1].pages,2)
    }
    func testWireCommandsSeparateLiveFlowAckFromFlashDeletion() {
        let dual=Wire.Command.downloadAndLive.packet(0)
        let envelope=Wire.fields(dual)!,request=Wire.fields(Wire.blob(4,envelope)!)!
        let flags=Wire.fields(Wire.blob(8,request)!)!
        XCTAssertEqual(Wire.value(1,flags),1);XCTAssertEqual(Wire.value(2,flags),1)
        let ack=Wire.Command.acknowledgeLive(5).packet(0)
        let ackRequest=Wire.fields(Wire.blob(4,Wire.fields(ack)!)!)!
        XCTAssertNotNil(Wire.blob(33,ackRequest));XCTAssertNil(Wire.blob(7,ackRequest))
    }
    func testLivePacketsAreDurableAndIndependentOfPageCustody() async throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer{try? FileManager.default.removeItem(at:root)}
        let store=try PageStore(root:root),run=UUID().uuidString
        let payload=Wire.bytes(9,Wire.bytes(1,Data([1,2,3]))+Wire.int(2,4))
        XCTAssertEqual(Wire.liveAudio(payload)?.sequence,4)
        try await store.saveLiveProbePacket(payload,run:run)
        XCTAssertEqual(try Data(contentsOf:root.appendingPathComponent("transfer-probe/"+run+"/0.bin")),payload)
        let count=try await store.localPageCount();XCTAssertEqual(count,0)
        XCTAssertNil(Wire.storageReceipt(payload))
    }
}
