import XCTest
@testable import CollectorCore

/// Opt-in disk benchmark. Uses invented pages, no device or provider requests.
final class TransferLoadTests:XCTestCase {
 func testBatchAndQueueMatrix()async throws {
  try XCTSkipUnless(ProcessInfo.processInfo.environment["PENDANT_TRANSFER_BENCHMARK"]=="1")
  for trial in 0..<3 {
   let policies=trial%2==0 ? [(8,1),(32,1),(96,1),(8,16),(32,16),(96,16)] : [(96,16),(32,16),(8,16),(96,1),(32,1),(8,1)]
   for (batch,width) in policies {try await run(trial:trial,batch:batch,width:width)}
  }
 }
 private func run(trial:Int,batch:Int,width:Int)async throws {
  let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:root)}
  let stream=UUID().uuidString.lowercased(),folder=root.appendingPathComponent("example").appendingPathComponent(stream)
  try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
  let history=(1...4000).map{ i in PendingUpload(id:UUID().uuidString.lowercased(),file:folder.appendingPathComponent("unused.upload.json"),pendant:"example",stream:stream,first:UInt64(i),last:UInt64(i),durationSeconds:1,uploaded:true)}
  try JSONEncoder().encode(CollectorStream(pendant:"example",id:stream,first:1,acknowledged:nil,chunks:history,precedingGap:nil)).write(to:folder.appendingPathComponent("stream.json"))
  try JSONEncoder().encode(["example":stream]).write(to:root.appendingPathComponent("active.json"))
  for i:UInt64 in 3001...4000 {try Self.page(i).write(to:folder.appendingPathComponent(String(i)+".bin"))}
  let store=try PageStore(root:root),count=384,start=Date()
  var samples=[Double](),services=[Double](),firstHandoff:Double?
  for offset in stride(from:0,to:count,by:width) {
   let results=try await withThrowingTaskGroup(of:(Double,Double,Bool).self,returning:[(Double,Double,Bool)].self) { group in
    for i in offset..<min(count,offset+width) {
     group.addTask {
      let page=UInt64(4001+i),payload=Self.page(page),entered=Date()
      let result=try await store.appendForCollection(payload,index:page,pendant:"example",stream:stream,minimumPages:batch)
      return (Date().timeIntervalSince(entered)*1000,result.serviceMilliseconds,result.bundled)
     }
    }
    // Exercise the same housekeeping that runs during Bluetooth collection.
    if offset%16==0 {
     group.addTask {
      _=try await store.pendingAudio();_=try await store.localPageCount()
      return (0,0,false)
     }
    }
    var result=[(Double,Double,Bool)]();for try await item in group {result.append(item)};return result
   }
   for (total,service,bundled) in results where total>0 {
    samples.append(total);services.append(service)
    if bundled,firstHandoff==nil {firstHandoff=Date().timeIntervalSince(start)}
   }
  }
  while try await store.bundle(pendant:"example",stream:stream) != nil {}
  let elapsed=Date().timeIntervalSince(start),pending=try await store.pending()
  XCTAssertEqual(pending.reduce(0){$0+Int($1.last-$1.first+1)},count)
  for i in 0..<count {
   let page=UInt64(4001+i)
   XCTAssertEqual(try Data(contentsOf:folder.appendingPathComponent(String(page)+".bin")),Self.page(page))
  }
  let reopened=try PageStore(root:root),boundary=try await reopened.savedThrough(pendant:"example",stream:stream)
  XCTAssertEqual(boundary,UInt64(4000+count))
  func percentile(_ values:[Double],_ p:Double)->Double {let a=values.sorted();return a[min(a.count-1,Int(Double(a.count-1)*p))]}
  let result:[String:Any]=["trial":trial,"batchPages":batch,"queueWidth":width,"verifiedPages":count,"bundles":pending.count,"seconds":elapsed,"pagesPerSecond":Double(count)/elapsed,"p50HandlingMs":percentile(samples,0.5),"p95HandlingMs":percentile(samples,0.95),"p95StoreMs":percentile(services,0.95),"firstHandoffSeconds":firstHandoff ?? elapsed]
  print("PENDANT_BENCH "+String(decoding:try JSONSerialization.data(withJSONObject:result,options:.sortedKeys),as:UTF8.self))
 }
 private static func page(_ index:UInt64)->Data {
  let audio=Wire.bytes(3,Wire.bytes(2,Wire.bytes(4,Data([0xb8,1]))))
  let body=(0..<160).reduce(Data()){data,_ in data+audio}
  return Wire.bytes(2,Wire.int(5,index)+Wire.bytes(6,body))
 }
}
