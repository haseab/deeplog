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
}
