import Foundation
import SwiftUI
import CryptoKit

struct ServerProgress: Codable {
    let queued: Int
    let processing: Int
    let retry: Int
    let failed: Int
    let complete: Int
    let needsReview: Int
    let lastCompletedAt: String?
    let oldestPendingAt: String?
    let processingEnabled: Bool?
    let workerAvailable: Bool?
    let workerSeenAt: String?
    let observedAt: String?
    let activity: ConfirmedActivity?
    let pendingSeconds: Double?
    let diagnostics: ServerDiagnostics?
    var pending: Int { queued + processing + retry + failed }
}

struct ServerDiagnostics:Codable {
    let observedAt:String?
    let oldestUnprocessedAudioAt:String?
    let latestUploadedAudioAt:String?
    let latestProcessedAudioAt:String?
    let errorCode:String?
    let retryAt:String?
    let attempts:Int?
    let processedAudioSecondsLast15Minutes:Double?
    let lastWindowCompletedAt:String?
    let pipeline:TranscriptionPipelineDiagnostics?
}

struct TranscriptionPipelineDiagnostics:Codable {
    let concurrency:Int?
    let downloadMs:Double?
    let validationMs:Double?
    let decodeMs:Double?
    let providerMs:Double?
    let providerRequests:Int?
    let decodeCacheHit:Int?
    let recognitionCacheHits:Int?
}

enum ArchiveTime {
    static func date(_ value: String?) -> Date? {
        ArchiveDate.parse(value)
    }
    static func iso(_ value: Date) -> String { ISO8601DateFormatter().string(from: value) }
    static func bounds(_ day: Date) -> [URLQueryItem] {
        let start = Calendar.current.startOfDay(for: day)
        let end = Calendar.current.date(byAdding: .day, value: 1, to: start)!
        return [URLQueryItem(name: "from", value: iso(start)), URLQueryItem(name: "to", value: iso(end))]
    }
    static func pathID(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    }
}

private actor ArchiveCache {
    static let shared=ArchiveCache()
    private var folder: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ArchiveCache", isDirectory: true)
    }
    func read<T: Decodable & Sendable>(_ type: T.Type, key: String) -> T? {
        guard let bytes = try? Data(contentsOf: folder.appendingPathComponent(key + ".json")) else { return nil }
        return try? JSONDecoder().decode(type, from: bytes)
    }
    func write<T: Encodable & Sendable>(_ value: T, key: String) {
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(value)
            try data.write(to: folder.appendingPathComponent(key + ".json"),
                           options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            let files = try FileManager.default.contentsOfDirectory(at: folder,
                includingPropertiesForKeys: [.contentModificationDateKey])
            for file in files.sorted(by: {
                ((try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) >
                ((try? $1.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast)
            }).dropFirst(24) { try? FileManager.default.removeItem(at: file) }
        } catch { /* Cache failure never affects recording custody. */ }
    }
    func decode<T:Decodable & Sendable>(_ type:T.Type,data:Data)throws->T {
        try JSONDecoder().decode(type,from:data)
    }
    func prepare(_ entries:[ArchiveEntry],previous:[Conversation])->[Conversation] {
        Conversation.group(entries,previous:previous)
    }
    static func key(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

@MainActor final class ArchiveModel: ObservableObject {
    @Published var day = Date()
    @Published private(set) var loadedDay:Date?
    private(set) var entries = [ArchiveEntry]()
    @Published private(set) var conversations = [Conversation]()
    @Published var loading = false
    @Published var error = ""
    @Published var cachedAt: Date?
    @Published var nextCursor: String?
    private var generation = UUID()
    struct SavedPage: Codable, Sendable { let day: String; let entries: [ArchiveEntry]; let savedAt: Date }
    func load(_ session: CollectorSession, append: Bool = false, refresh: Bool = false) async {
        guard session.signedIn else { return }
        if loading && (append || refresh) {return}
        let current = UUID(); generation = current
        let selectedDay=Calendar.current.startOfDay(for:day)
        if loadedDay != selectedDay {entries=[];conversations=[];nextCursor=nil;cachedAt=nil}
        loadedDay=selectedDay
        let dayKey = ArchiveTime.iso(Calendar.current.startOfDay(for: day))
        let key = "day-" + ArchiveCache.key(dayKey)
        if !append && !refresh {
            nextCursor = nil
            if let saved = await ArchiveCache.shared.read(SavedPage.self, key: key) {
                guard generation==current else{return}
                let prepared=await ArchiveCache.shared.prepare(saved.entries,previous:[])
                guard generation==current else{return}
                entries=saved.entries;conversations=prepared;cachedAt=saved.savedAt
            } else {guard generation==current else{return};entries=[];conversations=[];cachedAt=nil}
        }
        loading = true; error = ""
        defer { if generation == current { loading = false } }
        var params = [URLQueryItem(name: "limit", value: "50")] + ArchiveTime.bounds(day)
        if append, let nextCursor { params.append(URLQueryItem(name: "cursor", value: nextCursor)) }
        do {
            let data = try await session.get("api/archive/timeline", params: params)
            try Task.checkCancellation()
            guard generation == current else { return }
            struct Page: Decodable, Sendable { let items: [ArchiveEntry]; let nextCursor: String? }
            let page = try await ArchiveCache.shared.decode(Page.self,data:data)
            guard generation==current else{return}
            var nextEntries=[ArchiveEntry]()
            if refresh {
                let keepCursor = entries.count > 50
                var merged = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
                for entry in page.items { merged[entry.id] = entry }
                nextEntries = merged.values.sorted { $0.start == $1.start ? $0.id > $1.id : $0.start > $1.start }
                if !keepCursor { nextCursor = page.nextCursor }
            } else {
                let values=append ? entries+page.items:page.items
                nextEntries=Dictionary(values.map{($0.id,$0)},uniquingKeysWith:{_,b in b}).values.sorted{$0.start==$1.start ? $0.id>$1.id:$0.start>$1.start}
                nextCursor=page.nextCursor
            }
            if nextEntries != entries {
                let prepared=await ArchiveCache.shared.prepare(nextEntries,previous:conversations)
                guard generation==current else{return}
                entries=nextEntries;conversations=prepared
            }
            cachedAt = Date()
            await ArchiveCache.shared.write(SavedPage(day:dayKey,entries:entries,savedAt:Date()),key:key)
        } catch {
            guard generation == current, !Task.isCancelled else { return }
            self.error = !entries.isEmpty ? "Offline. Showing saved transcripts." : "Could not load transcripts. Pull to retry."
        }
    }
}

@MainActor final class TranscriptModel: ObservableObject {
    struct Part: Codable, Identifiable, Sendable {
        let recordingID: String
        let segment: ArchiveSegment
        var id: String { recordingID + ":" + segment.node_path }
    }
    struct Saved: Codable, Sendable { let parts: [Part]; let savedAt: Date }
    @Published var parts = [Part]()
    @Published var loading = false
    @Published var complete = false
    @Published var error = ""
    @Published var cachedAt: Date?
    var text: String { parts.compactMap { part in
        guard let text = part.segment.content, !text.isEmpty else { return nil }
        return (part.segment.speaker_name.map { $0 + ": " } ?? "") + text
    }.joined(separator: "\n\n") }
    func load(_ conversation: Conversation, session: CollectorSession) async {
        let key = "transcript-" + ArchiveCache.key(conversation.entries.map(\.id).sorted().joined(separator: "|"))
        let saved=await ArchiveCache.shared.read(Saved.self,key:key)
        complete=saved != nil
        if let saved {parts=saved.parts;cachedAt=saved.savedAt}
        loading = true; error = ""
        defer { loading = false }
        do {
            var loaded = [Part]()
            let ids=conversation.entries.sorted(by:{$0.start<$1.start}).map(\.id)
            for offset in stride(from:0,to:ids.count,by:200) {
                let batch=Array(ids[offset..<min(offset+200,ids.count)])
                var cursor:String?
                var seen=Set<String>()
                repeat {
                    try Task.checkCancellation()
                    var body:[String:Any]=["ids":batch]
                    if let cursor {body["cursor"]=cursor}
                    let data=try await session.post("api/archive/transcript",body:body)
                    struct Page:Decodable {let items:[ArchiveSegment];let nextCursor:String?}
                    let page=try JSONDecoder().decode(Page.self,from:data)
                    if let next=page.nextCursor,!seen.insert(next).inserted {throw NetworkError.invalidResponse}
                    loaded+=page.items.map{Part(recordingID:$0.lifelog_id ?? batch[0],segment:$0)}
                    parts=loaded;complete=false
                    cursor=page.nextCursor
                }while cursor != nil
            }
            try Task.checkCancellation()
            parts = loaded; cachedAt = Date();complete=true
            await ArchiveCache.shared.write(Saved(parts: loaded, savedAt: Date()), key: key)
        } catch {
            if !Task.isCancelled {
                if let saved {parts=saved.parts;cachedAt=saved.savedAt;complete=true;self.error="Offline. Showing the saved transcript."}
                else{complete=false;self.error=parts.isEmpty ? "Transcript unavailable. Please retry.":"Connection interrupted. Only part of this transcript is loaded. Pull to retry."}
            }
        }
    }
}
