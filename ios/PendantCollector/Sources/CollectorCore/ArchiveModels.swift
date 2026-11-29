import Foundation

public enum ArchiveDate {
    private static let precise=Date.ISO8601FormatStyle(includingFractionalSeconds:true)
    private static let plain=Date.ISO8601FormatStyle()
    public static func parse(_ value:String?)->Date? {
        guard let value else{return nil}
        return (try? precise.parse(value)) ?? (try? plain.parse(value))
    }
}
public struct ArchiveEntry:Codable,Hashable,Identifiable,Sendable {
    public let id:String
    public let title:String?
    public let start_time:String
    public let end_time:String?
    public let source:String?
    public let is_starred:Bool?
    public let preview:String?
    public let start:Date
    public let end:Date
    public var isCapture:Bool {source=="pendant" || id.hasPrefix("capture:")}
    private enum CodingKeys:String,CodingKey {case id,title,start_time,end_time,source,is_starred,preview}
    public init(id:String,title:String?,start_time:String,end_time:String?,source:String?,is_starred:Bool?,preview:String?) {
        self.id=id;self.title=title;self.start_time=start_time;self.end_time=end_time
        self.source=source;self.is_starred=is_starred;self.preview=preview
        start=ArchiveDate.parse(start_time) ?? .distantPast
        end=max(start,ArchiveDate.parse(end_time) ?? start)
    }
    public init(from decoder:Decoder)throws {
        let c=try decoder.container(keyedBy:CodingKeys.self)
        self.init(id:try c.decode(String.self,forKey:.id),title:try c.decodeIfPresent(String.self,forKey:.title),
            start_time:try c.decode(String.self,forKey:.start_time),end_time:try c.decodeIfPresent(String.self,forKey:.end_time),
            source:try c.decodeIfPresent(String.self,forKey:.source),is_starred:try c.decodeIfPresent(Bool.self,forKey:.is_starred),
            preview:try c.decodeIfPresent(String.self,forKey:.preview))
    }
}
public struct ArchiveSegment:Codable,Identifiable,Sendable {
    public let lifelog_id:String?
    public let node_path:String
    public let ordinal:Int
    public let type:String
    public let content:String?
    public let speaker_name:String?
    public let start_time:String?
    public var id:String {node_path}
}
public struct Conversation:Identifiable,Equatable,Sendable {
    public let id:String
    public let entries:[ArchiveEntry]
    public let start:Date
    public let end:Date
    public let title:String
    public let preview:String
    public let isStarred:Bool
    public var isCapture:Bool {entries.first?.isCapture==true}
    private struct Group {
        var entries:[ArchiveEntry]
        var start:Date
        var end:Date
    }
    public static func group(_ entries:[ArchiveEntry],previous:[Conversation]=[])->[Conversation] {
        var groups=[Group]()
        let calendar=Calendar.current
        for entry in entries.sorted(by:{$0.start==$1.start ? $0.id>$1.id:$0.start>$1.start}) {
            if let index=groups.indices.last,entry.isCapture,groups[index].entries[0].isCapture,
               calendar.isDate(entry.start,inSameDayAs:groups[index].start),
               groups[index].start.timeIntervalSince(entry.end)<=180 {
                groups[index].entries.append(entry)
                groups[index].start=min(groups[index].start,entry.start)
                groups[index].end=max(groups[index].end,entry.end)
            }else{groups.append(Group(entries:[entry],start:entry.start,end:entry.end))}
        }
        var identities=[String:String]()
        for conversation in previous {for entry in conversation.entries {identities[entry.id]=conversation.id}}
        var used=Set<String>()
        return groups.map { group in
            let suggested=group.entries.compactMap{identities[$0.id]}.first(where:{!used.contains($0)})
            var id=suggested ?? group.entries[0].id
            while used.contains(id){id += ":split"}
            used.insert(id)
            let raw=group.entries.reversed().compactMap(\.preview).filter{!$0.isEmpty}.prefix(8).joined(separator:" ")
            let cleaned=raw.split(whereSeparator:\.isNewline).map { line in
                line.trimmingCharacters(in:CharacterSet(charactersIn:"#> -*"))
            }.joined(separator:" ").replacingOccurrences(of:"**",with:"").trimmingCharacters(in:.whitespacesAndNewlines)
            let custom=group.entries.first?.title?.trimmingCharacters(in:.whitespacesAndNewlines)
            let generic=custom==nil || custom!.isEmpty || ["Pendant recording","Recording","Untitled"].contains(custom!)
            let title:String,preview:String
            if generic && !cleaned.isEmpty {
                let sentence=cleaned.firstIndex(where:{".!?\n".contains($0)}).map{String(cleaned[...$0])} ?? cleaned
                title=String(sentence.prefix(82))
                preview=cleaned.hasPrefix(title) ? String(cleaned.dropFirst(title.count)).trimmingCharacters(in:.whitespacesAndNewlines):cleaned
            }else{title=custom ?? "Conversation";preview=cleaned}
            return Conversation(id:id,entries:group.entries,start:group.start,end:group.end,
                title:title.isEmpty ? "Conversation":title,preview:String(preview.prefix(700)),
                isStarred:group.entries.contains{$0.is_starred==true})
        }
    }
}
