import XCTest
@testable import CollectorCore

final class ConcurrentTransferTests:XCTestCase {
 func testInterleavedOutOfOrderFragmentsPreserveEveryPage()throws {
  for fragmentBytes in [96,244,512,1024] {
   for width in [1,4,16] {
    var receiver=Wire.Reassembler(),received=[UInt64:Data]()
    let bodies=(0..<width).map{Data(repeating:UInt8($0+1),count:4096)}
    let fragments=(4096+fragmentBytes-1)/fragmentBytes
    // BLE may interleave notifications. Repeated partial fragments must not
    // duplicate a page; completing a page must reproduce its exact bytes.
    for fragment in (0..<fragments).reversed() {
     for id in 0..<width {
      let from=fragment*fragmentBytes,to=min(4096,from+fragmentBytes)
      let packet=Wire.int(1,UInt64(id))+Wire.int(2,UInt64(fragment))+Wire.int(3,UInt64(fragments))+Wire.bytes(4,bodies[id].subdata(in:from..<to))
      if fragment>0 {XCTAssertNil(receiver.accept(packet))}
      if let page=receiver.accept(packet) {XCTAssertNil(received[UInt64(id)]);received[UInt64(id)]=page}
     }
    }
    XCTAssertEqual(received.count,width)
    for id in 0..<width {XCTAssertEqual(received[UInt64(id)],bodies[id])}
   }
  }
 }
 func testConcurrentSaveAndUploadConfirmationPreserveCustody()async throws {
  let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:root)}
  let store=try PageStore(root:root),stream=try await store.prepare(pendant:"example",first:1)
  try await withThrowingTaskGroup(of:Void.self) { group in
   for lane in 0..<8 {
    group.addTask {
     for number in 0..<48 {
      let index=UInt64(number*8+lane+1)
      _=try await store.appendForCollection(Data([UInt8(index%255)]),index:index,pendant:"example",stream:stream.id,minimumPages:8)
      for upload in try await store.pending() {try await store.markUploaded(id:upload.id)}
     }
    }
   }
   try await group.waitForAll()
  }
  while let upload=try await store.bundle(pendant:"example",stream:stream.id) {try await store.markUploaded(id:upload.id)}
  let reopened=try PageStore(root:root),pending=try await reopened.pending()
  XCTAssertTrue(pending.isEmpty)
  let boundary=try await reopened.savedThrough(pendant:"example",stream:stream.id);XCTAssertEqual(boundary,384)
  // Uploaded alone is insufficient. Only the supplied transcript prefix may
  // become a release boundary while later saved pages remain retained.
  let safe=try await reopened.maximumAcknowledgement(pendant:"example",stream:stream.id,transcribed:192)
  XCTAssertNotNil(safe);XCTAssertLessThanOrEqual(safe!,192)
  for i in 1...384 {
   let file=root.appendingPathComponent("example").appendingPathComponent(stream.id).appendingPathComponent(String(i)+".bin")
   XCTAssertEqual(try Data(contentsOf:file),Data([UInt8(i%255)]))
  }
 }
}
