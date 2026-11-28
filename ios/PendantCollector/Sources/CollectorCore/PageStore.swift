import Foundation
#if canImport(Darwin)
import Darwin
#endif

public struct UploadBundle: Codable, Sendable {
    public let pendantId: String
    public let streamId: String
    public let firstPage: UInt64
    public let pages: [String]
}
public struct PendingUpload: Codable, Sendable {
    public let id: String
    public let file: URL
    public let pendant: String
    public let stream: String
    public let first: UInt64
    public let last: UInt64
    public var uploaded: Bool
}
public struct CollectorStream: Codable, Sendable {
    public let pendant: String
    public let id: String
    public let first: UInt64
    public var acknowledged: UInt64?
    public var chunks: [PendingUpload]
}
public enum CustodyError: Error {
    case conflictingPage, missingPage, checkpointBeyondLocalCopy, unknownStream
}

public actor PageStore {
    private let root: URL
    private var active: [String:String]
    public init(root: URL) throws {
        self.root = root
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = root.appendingPathComponent("active.json")
        self.active = FileManager.default.fileExists(atPath:file.path) ? try JSONDecoder().decode([String:String].self, from:Data(contentsOf:file)) : [:]
    }
    private func directory(_ pendant: String, _ stream: String) -> URL {
        root.appendingPathComponent(pendant, isDirectory:true).appendingPathComponent(stream, isDirectory:true)
    }
    private func save<T:Encodable>(_ value:T, to file:URL) throws {
        try FileManager.default.createDirectory(at:file.deletingLastPathComponent(), withIntermediateDirectories:true)
        let data=try JSONEncoder().encode(value);try durable(data,to:file)
    }
    private func durable(_ bytes:Data,to file:URL) throws {
        #if os(iOS)
        try bytes.write(to:file, options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
        #else
        try bytes.write(to:file, options:.atomic)
        #endif
        let handle=try FileHandle(forWritingTo:file);try handle.synchronize();try handle.close()
        #if canImport(Darwin)
        let fd=open(file.deletingLastPathComponent().path,O_RDONLY)
        if fd>=0 { defer {close(fd)};if fsync(fd) != 0 {throw CocoaError(.fileWriteUnknown)} }
        #endif
    }
    private func read(_ pendant:String,_ stream:String) throws -> CollectorStream {
        try JSONDecoder().decode(CollectorStream.self,from:Data(contentsOf:directory(pendant,stream).appendingPathComponent("stream.json")))
    }
    private func write(_ stream:CollectorStream) throws {
        try save(stream,to:directory(stream.pendant,stream.id).appendingPathComponent("stream.json"))
    }
    public func prepare(pendant:String,first:UInt64) throws -> CollectorStream {
        if let id=active[pendant] {return try read(pendant,id)}
        let stream=CollectorStream(pendant:pendant,id:UUID().uuidString.lowercased(),first:first,acknowledged:nil,chunks:[])
        try write(stream)
        active[pendant]=stream.id;try save(active,to:root.appendingPathComponent("active.json"))
        return stream
    }
    public func append(_ payload:Data,index:UInt64,pendant:String,stream:String) throws -> Bool {
        let state=try read(pendant,stream)
        if let ack=state.acknowledged,index<=ack {return false}
        guard index>=state.first else {throw CustodyError.conflictingPage}
        let file=directory(pendant,stream).appendingPathComponent(String(index)+".bin")
        if FileManager.default.fileExists(atPath:file.path) {
            guard try Data(contentsOf:file)==payload else {throw CustodyError.conflictingPage}
            return false
        }
        try durable(payload,to:file)
        return true
    }
    public func bundle(pendant:String,stream:String,minimumPages:Int=1) throws -> PendingUpload? {
        var state=try read(pendant,stream)
        let start=state.chunks.map(\.last).max().map{$0+1} ?? state.first
        let folder=directory(pendant,stream)
        var pages=[String]();var last=start
        for index in start..<(start+96) {
            let file=folder.appendingPathComponent(String(index)+".bin")
            guard FileManager.default.fileExists(atPath:file.path) else {break}
            let encoded=try Data(contentsOf:file).base64EncodedString()
            // Leave room for JSON metadata under the server's 2 MB object limit.
            if !pages.isEmpty && pages.reduce(0,{$0+$1.utf8.count})+encoded.utf8.count>1_900_000 {break}
            pages.append(encoded);last=index
        }
        guard !pages.isEmpty,(pages.count>=minimumPages || pages.reduce(0,{$0+$1.utf8.count})>1_800_000) else {return nil}
        let id=UUID().uuidString.lowercased(),file=folder.appendingPathComponent(id+".upload.json")
        try save(UploadBundle(pendantId:pendant,streamId:stream,firstPage:state.first,pages:pages),to:file)
        let upload=PendingUpload(id:id,file:file,pendant:pendant,stream:stream,first:start,last:last,uploaded:false)
        state.chunks.append(upload);try write(state)
        return upload
    }
    public func localPageCount() throws -> Int {
        var count=0
        for (pendant,id) in active {count += try FileManager.default.contentsOfDirectory(at:directory(pendant,id),includingPropertiesForKeys:nil).filter{$0.pathExtension=="bin"}.count}
        return count
    }
    public func pending() throws -> [PendingUpload] {
        var uploads=[PendingUpload]()
        for (pendant,id) in active {
            uploads += try read(pendant,id).chunks.filter{!$0.uploaded}
        }
        return uploads.sorted{$0.first<$1.first}
    }
    public func markUploaded(id:String) throws {
        for (pendant,stream) in active {
            var state=try read(pendant,stream)
            if let index=state.chunks.firstIndex(where:{$0.id==id}) {
                state.chunks[index].uploaded=true;try write(state);return
            }
        }
        throw CustodyError.unknownStream
    }
    public func maximumAcknowledgement(pendant:String,stream:String,transcribed:UInt64) throws -> UInt64? {
        let state=try read(pendant,stream)
        var next=state.acknowledged.map{$0+1} ?? state.first
        for chunk in state.chunks.sorted(by:{$0.first<$1.first}) {
            if chunk.last<next {continue}
            guard chunk.first<=next,chunk.uploaded,chunk.last<=transcribed else {break}
            next=chunk.last+1
        }
        guard next>state.first else {return nil}
        if let ack=state.acknowledged,next-1<=ack {return nil}
        return next-1
    }
    public func confirmAcknowledgement(pendant:String,stream:String,through:UInt64,verifiedThrough:UInt64) throws {
        var state=try read(pendant,stream)
        guard let safe=try maximumAcknowledgement(pendant:pendant,stream:stream,transcribed:verifiedThrough),through<=verifiedThrough,safe>=through else {
            if let ack=state.acknowledged,through<=ack {return}
            throw CustodyError.checkpointBeyondLocalCopy
        }
        let start=state.acknowledged.map{$0+1} ?? state.first
        state.acknowledged=through;try write(state)
        if through>=start {for index in start...through {try? FileManager.default.removeItem(at:directory(pendant,stream).appendingPathComponent(String(index)+".bin"))}}
        for chunk in state.chunks where chunk.last<=through {try? FileManager.default.removeItem(at:chunk.file)}
    }
}
