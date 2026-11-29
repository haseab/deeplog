import XCTest
@testable import CollectorCore

final class ArchiveTests:XCTestCase {
    private func entry(_ id:String,_ offset:Double=0,capture:Bool=true)->ArchiveEntry {
        let base=Calendar.current.startOfDay(for:Date(timeIntervalSince1970:1767225600)).addingTimeInterval(36000)
        return ArchiveEntry(id:id,title:capture ? "Pendant recording":"Example meeting",
            start_time:base.addingTimeInterval(offset).ISO8601Format(),
            end_time:base.addingTimeInterval(offset+20).ISO8601Format(),
            source:capture ? "pendant":"limitless",is_starred:false,
            preview:"An invented example sentence. A second sentence for the preview.")
    }
    func testDatesAreParsedOnceAndOriginalCacheFormatRoundTrips()throws {
        XCTAssertNotNil(ArchiveDate.parse("2026-01-01T12:34:56.123456+00:00"))
        XCTAssertEqual(ArchiveDate.parse("2026-01-01T12:34:56Z"),ArchiveDate.parse("2026-01-01T12:34:56.000+00:00"))
        let original=entry("example")
        let data=try JSONEncoder().encode(original)
        let keys=try XCTUnwrap(JSONSerialization.jsonObject(with:data) as? [String:Any])
        XCTAssertNil(keys["start"]);XCTAssertNil(keys["end"])
        XCTAssertEqual(try JSONDecoder().decode(ArchiveEntry.self,from:data),original)
    }
    func testGroupingRespectsGapAndSourceBoundaries() {
        let groups=Conversation.group([entry("one",0),entry("two",60),entry("three",600),entry("meeting",650,capture:false)])
        XCTAssertEqual(groups.count,3)
        XCTAssertEqual(groups.last?.entries.count,2)
        XCTAssertEqual(groups.last?.title,"An invented example sentence.")
        XCTAssertEqual(groups.last?.preview,"A second sentence for the preview. An invented example sentence. A second sentence for the preview.")
    }
    func testLiveRefreshAndEarlierPaginationKeepConversationIdentity() {
        let original=Conversation.group([entry("one",0),entry("two",60)])
        let live=Conversation.group([entry("one",0),entry("two",60),entry("three",120)],previous:original)
        let older=Conversation.group([entry("zero",-60),entry("one",0),entry("two",60),entry("three",120)],previous:live)
        XCTAssertEqual(original[0].id,live[0].id)
        XCTAssertEqual(live[0].id,older[0].id)
        XCTAssertEqual(older[0].entries.count,4)
    }
    func testLargeConversationHasCachedBoundsAndBoundedPreview() {
        let entries=(0..<1000).map{entry("example-\($0)",Double($0)*10)}
        let groups=Conversation.group(entries)
        XCTAssertEqual(groups.count,1)
        XCTAssertEqual(groups[0].entries.count,1000)
        XCTAssertEqual(groups[0].start,entries.first!.start)
        XCTAssertEqual(groups[0].end,entries.last!.end)
        XCTAssertLessThanOrEqual(groups[0].preview.count,700)
        XCTAssertLessThanOrEqual(groups[0].title.count,82)
    }
}
