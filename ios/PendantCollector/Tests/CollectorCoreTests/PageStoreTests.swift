import XCTest
@testable import CollectorCore

final class PageStoreTests:XCTestCase {
 func testRestartPreservesPagesAndRejectsConflicts()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let first=try PageStore(root:dir),stream=try await first.prepare(pendant:"example",first:0)
  _=try await first.append(Data([1,2,3]),index:0,pendant:"example",stream:stream.id)
  let reopened=try PageStore(root:dir),same=try await reopened.prepare(pendant:"example",first:0)
  XCTAssertEqual(same.id,stream.id)
  do{_=try await reopened.append(Data([9]),index:0,pendant:"example",stream:stream.id);XCTFail("Conflict accepted")}catch{}
  let batch=try await reopened.bundle(pendant:"example",stream:stream.id)
  XCTAssertEqual(batch?.first,0);XCTAssertEqual(batch?.last,0)
  let before=try await reopened.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:0)
  XCTAssertNil(before)
  try await reopened.markUploaded(id:batch!.id)
  let safe=try await reopened.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:0)
  XCTAssertEqual(safe,0)
  try await reopened.confirmAcknowledgement(pendant:"example",stream:stream.id,through:0,verifiedThrough:0)
  XCTAssertFalse(FileManager.default.fileExists(atPath:dir.appendingPathComponent("example").appendingPathComponent(stream.id).appendingPathComponent("0.bin").path))
 }
 func testGapAndUncommittedTranscriptNeverAdvance()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),stream=try await store.prepare(pendant:"example",first:10)
  _=try await store.append(Data([1]),index:11,pendant:"example",stream:stream.id)
  let gap=try await store.bundle(pendant:"example",stream:stream.id);XCTAssertNil(gap)
  _=try await store.append(Data([2]),index:10,pendant:"example",stream:stream.id)
  let batch=try await store.bundle(pendant:"example",stream:stream.id)
  try await store.markUploaded(id:batch!.id)
  let missing=try await store.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:10)
  XCTAssertNil(missing)
  let safe=try await store.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:11)
  XCTAssertEqual(safe,11)
 }

 func testPartialAcknowledgementAndMinimumBatchSurviveRestart()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),stream=try await store.prepare(pendant:"example",first:5)
  for index:UInt64 in 5...7 {_=try await store.append(Data([UInt8(index)]),index:index,pendant:"example",stream:stream.id)}
  let small=try await store.bundle(pendant:"example",stream:stream.id,minimumPages:96)
  XCTAssertNil(small)
  let batch=try await store.bundle(pendant:"example",stream:stream.id)
  try await store.markUploaded(id:batch!.id)
  try await store.confirmAcknowledgement(pendant:"example",stream:stream.id,through:6,verifiedThrough:7)
  let reopened=try PageStore(root:dir)
  let count=try await reopened.localPageCount();XCTAssertEqual(count,1)
  let safe=try await reopened.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:7);XCTAssertEqual(safe,7)
  try await reopened.confirmAcknowledgement(pendant:"example",stream:stream.id,through:7,verifiedThrough:7)
  let remaining=try await reopened.localPageCount();XCTAssertEqual(remaining,0)
 }
 func testCorruptStateDoesNotStartAnUnrelatedStream()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),stream=try await store.prepare(pendant:"example",first:5)
  let file=dir.appendingPathComponent("example").appendingPathComponent(stream.id).appendingPathComponent("stream.json")
  try Data("corrupt".utf8).write(to:file)
  let reopened=try PageStore(root:dir)
  do{_=try await reopened.prepare(pendant:"example",first:7);XCTFail("Corrupt state accepted")}catch{}
 }

 func testReleasedPrefixStartsAnAuditedStreamAndRetainsOriginalPages()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),old=try await store.prepare(pendant:"example",first:10)
  for i:UInt64 in 10...11 {_=try await store.append(Data([UInt8(i)]),index:i,pendant:"example",stream:old.id)}
  let initial=try await store.bundle(pendant:"example",stream:old.id)
  try await store.markUploaded(id:initial!.id)
  try await store.confirmAcknowledgement(pendant:"example",stream:old.id,through:11,verifiedThrough:11)
  for i:UInt64 in 15...16 {_=try await store.append(Data([UInt8(i)]),index:i,pendant:"example",stream:old.id)}
  let next=try await store.prepare(pendant:"example",first:15)
  XCTAssertNotEqual(next.id,old.id);XCTAssertEqual(next.first,15)
  XCTAssertEqual(next.precedingGap?.previousStreamId,old.id)
  XCTAssertEqual(next.precedingGap?.firstMissingPage,12);XCTAssertEqual(next.precedingGap?.lastMissingPage,14)
  let original=dir.appendingPathComponent("example").appendingPathComponent(old.id)
  XCTAssertEqual(try Data(contentsOf:original.appendingPathComponent("15.bin")),Data([15]))
  let reopened=try PageStore(root:dir),same=try await reopened.prepare(pendant:"example",first:15)
  XCTAssertEqual(same.id,next.id)
  let batch=try await reopened.bundle(pendant:"example",stream:next.id)
  XCTAssertEqual(batch?.first,15);XCTAssertEqual(batch?.last,16)
  let body=try JSONDecoder().decode(UploadBundle.self,from:Data(contentsOf:batch!.file))
  XCTAssertEqual(body.precedingGap,next.precedingGap)
  let before=try await reopened.maximumAcknowledgement(pendant:"example",stream:next.id,transcribed:16)
  XCTAssertNil(before)
  try await reopened.markUploaded(id:batch!.id)
  try await reopened.confirmAcknowledgement(pendant:"example",stream:next.id,through:16,verifiedThrough:16)
  let prior=try JSONDecoder().decode(CollectorStream.self,from:Data(contentsOf:original.appendingPathComponent("stream.json")))
  XCTAssertEqual(prior.acknowledged,11)
  XCTAssertTrue(FileManager.default.fileExists(atPath:original.appendingPathComponent("15.bin").path))
 }
 func testReleasedDevicePagesDoNotCreateAGapWhenLocalCopiesExist()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),old=try await store.prepare(pendant:"example",first:10)
  for i:UInt64 in 10...14 {_=try await store.append(Data([UInt8(i)]),index:i,pendant:"example",stream:old.id)}
  let same=try await store.prepare(pendant:"example",first:13)
  XCTAssertEqual(same.id,old.id);XCTAssertNil(same.precedingGap)
  let batch=try await store.bundle(pendant:"example",stream:old.id)
  XCTAssertEqual(batch?.first,10);XCTAssertEqual(batch?.last,14)
  XCTAssertFalse(FileManager.default.fileExists(atPath:dir.appendingPathComponent("gaps.json").path))
 }
 func testPendingUploadsAndActiveSavesDelayStreamRotation()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),old=try await store.prepare(pendant:"example",first:20)
  _=try await store.append(Data([20]),index:20,pendant:"example",stream:old.id)
  let batch=try await store.bundle(pendant:"example",stream:old.id)
  _=try await store.append(Data([25]),index:25,pendant:"example",stream:old.id)
  let pending=try await store.prepare(pendant:"example",first:25)
  XCTAssertEqual(pending.id,old.id)
  try await store.markUploaded(id:batch!.id)
  let deferred=try await store.prepare(pendant:"example",first:25,allowGapRecovery:false)
  XCTAssertEqual(deferred.id,old.id)
  let next=try await store.prepare(pendant:"example",first:25)
  XCTAssertNotEqual(next.id,old.id)
  XCTAssertEqual(next.precedingGap?.firstMissingPage,21)
  XCTAssertEqual(next.precedingGap?.lastMissingPage,24)
 }
 func testRelocatedContainerPreservesPendingUploadAndSafeCleanup()async throws {
  let base=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:base)}
  let old=base.appendingPathComponent("before"),new=base.appendingPathComponent("after")
  let store=try PageStore(root:old),stream=try await store.prepare(pendant:"example",first:0)
  _=try await store.append(Data([1,2,3]),index:0,pendant:"example",stream:stream.id)
  let batch=try await store.bundle(pendant:"example",stream:stream.id)
  try FileManager.default.moveItem(at:old,to:new)
  let reopened=try PageStore(root:new),pending=try await reopened.pending()
  XCTAssertEqual(pending.count,1);XCTAssertEqual(pending[0].id,batch?.id)
  XCTAssertTrue(pending[0].file.path.hasPrefix(new.path+"/"))
  let body=try JSONDecoder().decode(UploadBundle.self,from:Data(contentsOf:pending[0].file))
  XCTAssertEqual(body.pages,[Data([1,2,3]).base64EncodedString()])
  try await reopened.markUploaded(id:pending[0].id)
  try await reopened.confirmAcknowledgement(pendant:"example",stream:stream.id,through:0,verifiedThrough:0)
  XCTAssertFalse(FileManager.default.fileExists(atPath:pending[0].file.path))
  XCTAssertFalse(FileManager.default.fileExists(atPath:old.path))
 }
 func testInterruptedGapTransitionReusesItsDurableIdentity()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),old=try await store.prepare(pendant:"example",first:30)
  _=try await store.append(Data([35]),index:35,pendant:"example",stream:old.id)
  let active=dir.appendingPathComponent("active.json"),backup=dir.appendingPathComponent("active.backup")
  try FileManager.default.moveItem(at:active,to:backup)
  try FileManager.default.createDirectory(at:active,withIntermediateDirectories:false)
  do{_=try await store.prepare(pendant:"example",first:35);XCTFail("A failed active-map write was accepted")}catch{}
  let first=try JSONDecoder().decode([SavedCollectionGap].self,from:Data(contentsOf:dir.appendingPathComponent("gaps.json")))
  XCTAssertEqual(first.count,1)
  try FileManager.default.removeItem(at:active)
  try FileManager.default.moveItem(at:backup,to:active)
  let reopened=try PageStore(root:dir),next=try await reopened.prepare(pendant:"example",first:35)
  XCTAssertEqual(next.id,first[0].streamId)
  let after=try JSONDecoder().decode([SavedCollectionGap].self,from:Data(contentsOf:dir.appendingPathComponent("gaps.json")))
  XCTAssertEqual(after.count,1)
  XCTAssertEqual(try Data(contentsOf:dir.appendingPathComponent("example").appendingPathComponent(old.id).appendingPathComponent("35.bin")),Data([35]))
 }


 func testDeviceStatusKeepsUnknownStateAndOmitsPrivateNetworkDetails()throws {
  let storage=Wire.bytes(5,Wire.int(1,10)+Wire.int(2,20))
  let status=storage+Wire.bytes(7,Wire.int(1,2))+Wire.bytes(1,Wire.int(1,1)+Wire.bytes(2,Data("example-network".utf8))) +
    Wire.bytes(2,Wire.bytes(1,Data("https://collector.example.com/ingest".utf8)))
  guard case .storage(let state)=Wire.Reply(Wire.bytes(5,status)) else{return XCTFail("Status not decoded")}
  XCTAssertEqual(state.recordingState,2);XCTAssertEqual(state.wifiConnected,true)
  XCTAssertEqual(state.backendHost,"collector.example.com");XCTAssertEqual(state.backendConfigured,true)
  let metadata=String(decoding:try JSONEncoder().encode(state),as:UTF8.self)
  XCTAssertFalse(metadata.contains("example-network"));XCTAssertFalse(metadata.contains("/ingest"))
  guard case .storage(let partial)=Wire.Reply(Wire.bytes(5,storage)) else{return XCTFail("Partial status not decoded")}
  XCTAssertNil(partial.wifiConnected);XCTAssertNil(partial.recordingState);XCTAssertNil(partial.backendConfigured)
 }


 func testFreshPairingKeepsPriorUploadsWhenPageNumbersRestart()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),old=try await store.prepare(pendant:"example",first:0)
  _=try await store.append(Data([1]),index:0,pendant:"example",stream:old.id)
  let previous=try await store.bundle(pendant:"example",stream:old.id)
  let fresh=try await store.beginStream(pendant:"example",first:0)
  XCTAssertNotEqual(fresh.id,old.id);XCTAssertNil(fresh.precedingGap)
  _=try await store.append(Data([2]),index:0,pendant:"example",stream:fresh.id)
  let current=try await store.bundle(pendant:"example",stream:fresh.id)
  let pending=try await store.pending()
  XCTAssertEqual(Set(pending.map(\.id)),Set([previous!.id,current!.id]))
  try await store.markUploaded(id:previous!.id)
  let afterOld=try await store.pending();XCTAssertEqual(afterOld.map(\.id),[current!.id])
  let unverified=try await store.maximumAcknowledgement(pendant:"example",stream:fresh.id,transcribed:0)
  XCTAssertNil(unverified)
  try await store.markUploaded(id:current!.id)
  try await store.confirmAcknowledgement(pendant:"example",stream:fresh.id,through:0,verifiedThrough:0)
  let original=dir.appendingPathComponent("example").appendingPathComponent(old.id).appendingPathComponent("0.bin")
  XCTAssertEqual(try Data(contentsOf:original),Data([1]))
  let reopened=try PageStore(root:dir),same=try await reopened.prepare(pendant:"example",first:1)
  XCTAssertEqual(same.id,fresh.id)
 }

 func testFreshZeroBoundaryResolvesAfterACompleteOneBasedRead()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),state=try await store.beginStream(pendant:"example",first:0)
  for i:UInt64 in 1...3 {_=try await store.append(Data([UInt8(i)]),index:i,pendant:"example",stream:state.id)}
  let before=try await store.bundle(pendant:"example",stream:state.id);XCTAssertNil(before)
  let resolved=try await store.resolveInitialOrigin(pendant:"example",stream:state.id,readThrough:3)
  XCTAssertEqual(resolved.first,1);XCTAssertEqual(resolved.id,state.id)
  let folder=dir.appendingPathComponent("example").appendingPathComponent(state.id)
  let observation=try JSONSerialization.jsonObject(with:Data(contentsOf:folder.appendingPathComponent("initial-origin.json"))) as! [String:Any]
  XCTAssertEqual((observation["previous"] as? [String:Any])?["first"] as? Int,0)
  XCTAssertTrue(FileManager.default.fileExists(atPath:folder.appendingPathComponent("1.bin").path))
  let batch=try await store.bundle(pendant:"example",stream:state.id)
  XCTAssertEqual(batch?.first,1);XCTAssertEqual(batch?.last,3)
  let unsafe=try await store.maximumAcknowledgement(pendant:"example",stream:state.id,transcribed:3);XCTAssertNil(unsafe)
  try await store.markUploaded(id:batch!.id)
  let safe=try await store.maximumAcknowledgement(pendant:"example",stream:state.id,transcribed:3);XCTAssertEqual(safe,3)
  let reopened=try PageStore(root:dir),same=try await reopened.prepare(pendant:"example",first:0)
  XCTAssertEqual(same.first,1)
 }
 func testZeroBoundaryIsRetainedWhenPageZeroActuallyExists()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),state=try await store.beginStream(pendant:"example",first:0)
  for i:UInt64 in 0...2 {_=try await store.append(Data([UInt8(i)]),index:i,pendant:"example",stream:state.id)}
  let same=try await store.resolveInitialOrigin(pendant:"example",stream:state.id,readThrough:2)
  XCTAssertEqual(same.first,0)
  let batch=try await store.bundle(pendant:"example",stream:state.id);XCTAssertEqual(batch?.first,0)
 }
 func testIncompleteInitialReadDoesNotChangeTheOrigin()async throws {
  let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:dir)}
  let store=try PageStore(root:dir),state=try await store.beginStream(pendant:"example",first:0)
  for i:UInt64 in [1,3] {_=try await store.append(Data([UInt8(i)]),index:i,pendant:"example",stream:state.id)}
  let same=try await store.resolveInitialOrigin(pendant:"example",stream:state.id,readThrough:3)
  XCTAssertEqual(same.first,0)
  let beyond=try await store.resolveInitialOrigin(pendant:"example",stream:state.id,readThrough:5)
  XCTAssertEqual(beyond.first,0)
  let batch=try await store.bundle(pendant:"example",stream:state.id);XCTAssertNil(batch)
 }

}
