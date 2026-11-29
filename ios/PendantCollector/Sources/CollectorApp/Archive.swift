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
    let workerAvailable: Bool?
    let workerSeenAt: String?
    let observedAt: String?
    let activity: ConfirmedActivity?
    let pendingSeconds: Double?
    var pending: Int { queued + processing + retry + failed }
}

enum ArchiveTime {
    static func date(_ value: String?) -> Date? {
        guard let value else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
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

struct ArchiveEntry: Codable, Identifiable, Hashable {
    let id: String
    let title: String?
    let start_time: String
    let end_time: String?
    let source: String?
    let is_starred: Bool?
    let preview: String?
    var start: Date { ArchiveTime.date(start_time) ?? .distantPast }
    var end: Date { ArchiveTime.date(end_time) ?? start }
    var isCapture: Bool { source == "pendant" || id.hasPrefix("capture:") }
}
struct ArchiveSegment: Codable, Identifiable {
    let lifelog_id:String?
    let node_path: String
    let ordinal: Int
    let type: String
    let content: String?
    let speaker_name: String?
    let start_time: String?
    var id: String { node_path }
}
struct Conversation: Identifiable {
    var entries: [ArchiveEntry]
    var id: String { entries[0].id }
    var start: Date { entries.map(\.start).min()! }
    var end: Date { entries.map(\.end).max()! }
    var title: String {
        if !entries[0].isCapture { return entries[0].title ?? "Recording" }
        return entries[0].title ?? "Pendant recording"
    }
    var preview: String {
        entries.reversed().compactMap(\.preview).filter { !$0.isEmpty }.joined(separator: " ")
            .replacingOccurrences(of: "#", with: "").replacingOccurrences(of: "> ", with: "")
    }
    static func group(_ entries: [ArchiveEntry]) -> [Conversation] {
        var groups = [Conversation]()
        for entry in entries.sorted(by: { $0.start > $1.start }) {
            if let last = groups.last, entry.isCapture, last.entries[0].isCapture,
               Calendar.current.isDate(entry.start, inSameDayAs: last.start),
               last.start.timeIntervalSince(entry.end) <= 180 {
                groups[groups.count - 1].entries.append(entry)
            } else { groups.append(Conversation(entries: [entry])) }
        }
        return groups
    }
}

private enum ArchiveCache {
    static var folder: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ArchiveCache", isDirectory: true)
    }
    static func read<T: Decodable>(_ type: T.Type, key: String) -> T? {
        guard let bytes = try? Data(contentsOf: folder.appendingPathComponent(key + ".json")) else { return nil }
        return try? JSONDecoder().decode(type, from: bytes)
    }
    static func write<T: Encodable>(_ value: T, key: String) {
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
    static func key(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

@MainActor final class ArchiveModel: ObservableObject {
    @Published var day = Date()
    @Published var entries = [ArchiveEntry]()
    @Published var loading = false
    @Published var error = ""
    @Published var cachedAt: Date?
    @Published var nextCursor: String?
    private var generation = UUID()
    struct SavedPage: Codable { let day: String; let entries: [ArchiveEntry]; let savedAt: Date }
    var conversations: [Conversation] { Conversation.group(entries) }
    func load(_ session: CollectorSession, append: Bool = false, refresh: Bool = false) async {
        guard session.signedIn else { return }
        let current = UUID(); generation = current
        let dayKey = ArchiveTime.iso(Calendar.current.startOfDay(for: day))
        let key = "day-" + ArchiveCache.key(dayKey)
        if !append && !refresh {
            nextCursor = nil
            if let saved = ArchiveCache.read(SavedPage.self, key: key) {
                entries = saved.entries; cachedAt = saved.savedAt
            } else { entries = []; cachedAt = nil }
        }
        loading = true; error = ""
        defer { if generation == current { loading = false } }
        var params = [URLQueryItem(name: "limit", value: "50")] + ArchiveTime.bounds(day)
        if append, let nextCursor { params.append(URLQueryItem(name: "cursor", value: nextCursor)) }
        do {
            let data = try await session.get("api/archive/timeline", params: params)
            try Task.checkCancellation()
            guard generation == current else { return }
            struct Page: Decodable { let items: [ArchiveEntry]; let nextCursor: String? }
            let page = try JSONDecoder().decode(Page.self, from: data)
            if refresh {
                let keepCursor = entries.count > 50
                var merged = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
                for entry in page.items { merged[entry.id] = entry }
                entries = merged.values.sorted { $0.start == $1.start ? $0.id > $1.id : $0.start > $1.start }
                if !keepCursor { nextCursor = page.nextCursor }
            } else { entries = append ? entries + page.items : page.items; nextCursor = page.nextCursor }
            cachedAt = Date()
            ArchiveCache.write(SavedPage(day: dayKey, entries: entries, savedAt: Date()), key: key)
        } catch {
            guard generation == current, !Task.isCancelled else { return }
            self.error = !entries.isEmpty ? "Offline. Showing saved transcripts." : "Could not load transcripts. Pull to retry."
        }
    }
}

@MainActor final class TranscriptModel: ObservableObject {
    struct Part: Codable, Identifiable {
        let recordingID: String
        let segment: ArchiveSegment
        var id: String { recordingID + ":" + segment.node_path }
    }
    struct Saved: Codable { let parts: [Part]; let savedAt: Date }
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
        let saved=ArchiveCache.read(Saved.self,key:key)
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
            ArchiveCache.write(Saved(parts: loaded, savedAt: Date()), key: key)
        } catch {
            if !Task.isCancelled {
                if let saved {parts=saved.parts;cachedAt=saved.savedAt;complete=true;self.error="Offline. Showing the saved transcript."}
                else{complete=false;self.error=parts.isEmpty ? "Transcript unavailable. Please retry.":"Connection interrupted. Only part of this transcript is loaded. Pull to retry."}
            }
        }
    }
}
