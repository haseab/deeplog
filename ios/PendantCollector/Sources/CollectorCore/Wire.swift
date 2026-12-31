import Foundation

public enum Wire {
    public enum Command: Equatable, Sendable {
        case status, info, syncClock(UInt64), download, downloadAndLive, liveOnly, recordOnly, acknowledge(UInt64), acknowledgeLive(UInt64), manualDelete(UInt64)

        /// Real-time replies are only durably captured by the bounded probe.
        /// Normal collection must keep microphone audio on the flash-page path.
        public func forCollection(probeActive:Bool=false)->Command {
            guard !probeActive else{return self}
            switch self {
            case .downloadAndLive,.liveOnly:return .download
            default:return self
            }
        }

        public func packet(_ counter: UInt64) -> Data {
            let request: Data
            switch self {
            case .status: request = bytes(21, Data())
            case .info: request = bytes(14, Data())
            case .syncClock(let epochMs): request = bytes(6, int(1, epochMs))
            case .download: request = bytes(8, int(1, 1) + int(2, 0))
            case .downloadAndLive: request = bytes(8, int(1, 1) + int(2, 1))
            case .liveOnly: request = bytes(8, int(1, 0) + int(2, 1))
            case .recordOnly: request = bytes(8, int(1, 0) + int(2, 0))
            case .manualDelete(let page): request = bytes(7, int(1, page))
            case .acknowledge(let through): request = bytes(7, int(1, through))
            case .acknowledgeLive(let sequence): request = bytes(33, int(1, sequence))
            }
            return int(1, counter) + int(2, 0) + int(3, 1)
                + bytes(4, request + bytes(30, int(1, counter + 1) + int(2, 0)))
        }
    }

    enum Field {
        case value(Int, UInt64)
        case bytes(Int, Data)
    }

    static func varint(_ number: UInt64) -> Data {
        var n = number, result = Data()
        while n > 127 { result.append(UInt8(n & 127) | 128); n >>= 7 }
        result.append(UInt8(n))
        return result
    }

    static func int(_ id: Int, _ value: UInt64) -> Data { varint(UInt64(id << 3)) + varint(value) }
    static func bytes(_ id: Int, _ data: Data) -> Data {
        varint(UInt64(id << 3 | 2)) + varint(UInt64(data.count)) + data
    }

    static func fields(_ data: Data) -> [Field]? {
        var i = data.startIndex
        func next() -> UInt64? {
            var n: UInt64 = 0
            for shift in stride(from: 0, through: 63, by: 7) {
                guard i < data.endIndex else { return nil }
                let octet = data[i]
                i += 1
                guard shift != 63 || octet <= 1 else { return nil }
                n |= UInt64(octet & 127) << shift
                if octet < 128 { return n }
            }
            return nil
        }
        var out = [Field]()
        while i < data.endIndex {
            guard let tag = next(), tag >> 3 > 0, tag >> 3 < (1 << 29) else { return nil }
            let id = Int(tag >> 3)
            switch tag & 7 {
            case 0:
                guard let value = next() else { return nil }
                out.append(.value(id, value))
            case 2:
                guard let size = next(), size <= UInt64(data.endIndex - i) else { return nil }
                let end = i + Int(size)
                out.append(.bytes(id, data.subdata(in: i..<end)))
                i = end
            case 1, 5:
                let size = tag & 7 == 1 ? 8 : 4
                guard size <= data.endIndex - i else { return nil }
                i += size
            default: return nil
            }
        }
        return out
    }

    static func value(_ id: Int, _ fields: [Field]) -> UInt64? {
        for case .value(id, let value) in fields { return value }
        return nil
    }
    static func blob(_ id: Int, _ fields: [Field]) -> Data? {
        for case .bytes(id, let value) in fields { return value }
        return nil
    }

    public struct Reassembler {
        private var buf: [UInt64: [UInt64: Data]] = [:]
        private var sizes: [UInt64: UInt64] = [:]
        public init() {}
        public mutating func accept(_ data: Data) -> Data? {
            guard let f = fields(data), let n = value(3, f), (1...64).contains(n),
                  let payload = blob(4, f), payload.count <= 1024 else { return nil }
            let id = value(1, f) ?? 0, offset = value(2, f) ?? 0
            guard offset < n else { return nil }
            if n == 1 { return payload }
            if sizes[id] != n || (buf[id]?[offset].map { $0 != payload } ?? false) {
                if buf.count >= 16 { buf.removeAll(); sizes.removeAll() }
                buf[id] = [:]
                sizes[id] = n
            }
            buf[id]?[offset] = payload
            guard let parts = buf[id], parts.count == Int(n) else { return nil }
            buf[id] = nil; sizes[id] = nil
            return parts.sorted { $0.key < $1.key }.reduce(into: Data()) { $0 += $1.value }
        }
    }

    public struct Battery: Codable, Sendable, Equatable {
        public let percent: UInt64
        public let state: UInt64
        public var externalPower:Bool?=nil
        public var current: Int32? = nil
        public enum ChargeStatus: String, Sendable {
            case charging = "Charging"
            case notCharging = "Not charging"
            case full = "Fully charged"
            case pluggedIn = "Power connected"
            case unknown = "Charge unknown"
        }
        public var chargeStatus: ChargeStatus {
            switch state {
            case 1: return .charging
            case 2, 3: return .notCharging
            case 4: return .full
            default: break
            }
            // Some firmware reports signed current without a battery state.
            if let current, current != 0 { return current > 0 ? .charging : .notCharging }
            if externalPower == false { return .notCharging }
            if percent == 100 { return .full }
            return externalPower == true ? .pluggedIn : .unknown
        }
        public var charging: Bool {chargeStatus == .charging}
    }
    private static func battery(_ fields:[Field]) -> Battery? {
        let percent=value(5,fields) ?? 0
        guard percent<=100 else{return nil}
        // USB is an enum. Connection alone does not prove charge is flowing.
        let power: Bool?
        switch value(9,fields) {
        case 1: power = false
        case 2: power = true
        default: power = nil
        }
        let current = value(3,fields).map { Int32(truncatingIfNeeded: $0) }
        return Battery(percent:percent,state:value(1,fields) ?? 0,externalPower:power,current:current)
    }
    public static func pageBattery(_ payload:Data)->Battery? {
        guard let envelope=fields(payload),let page=blob(2,envelope).flatMap(fields),
              let body=blob(6,page).flatMap(fields) else{return nil}
        var latest:Battery?
        for case .bytes(3,let record) in body {
            if let status=fields(record).flatMap({blob(6,$0)}).flatMap(fields) {latest=battery(status) ?? latest}
        }
        return latest
    }
    /// Count Opus duration from verified packet framing without decoding speech.
    /// Unknown encodings remain unknown rather than being estimated from page count.
    public static func audioDuration(_ payload:Data)->TimeInterval? {
        guard let envelope=fields(payload),let storage=blob(2,envelope).flatMap(fields),
              (value(7,storage) ?? 0)==0,let body=blob(6,storage).flatMap(fields) else{return nil}
        let toc:Set<UInt8>=[0xb8,0x78,0xf8,0xb0,0x70,0xf0]
        func duration(_ bytes:Data,depth:Int)->Double? {
            guard depth<8 else{return nil}
            if (1...1276).contains(bytes.count),let first=bytes.first,toc.contains(first) {
                return [UInt8(0xb0),0x70,0xf0].contains(first) ? 0.01:0.02
            }
            guard let list=fields(bytes) else{return nil}
            var total=0.0,found=false
            for case .bytes(_,let data) in list {
                guard let seconds=duration(data,depth:depth+1) else{return nil}
                total+=seconds;found=true
            }
            return found ? total:nil
        }
        var total=0.0
        for case .bytes(3,let raw) in body {
            guard let record=fields(raw) else{return nil}
            guard let sound=blob(2,record) else{continue}
            guard let audio=fields(sound) else{return nil}
            var found=false
            for field in audio {
                if case .bytes(let id,let data)=field {
                    guard [4,5].contains(id),let seconds=duration(data,depth:0) else{return nil}
                    total+=seconds;found=true
                }
            }
            if (value(11,audio) ?? 0)>0 && !found {return nil}
        }
        return total
    }
    public struct Storage: Codable, Sendable {
        public let oldest: UInt64
        public let newest: UInt64?
        public let free: UInt64?
        public let total: UInt64?
        public let recordingState: UInt64?
        public let wifiConnected: Bool?
        public let backendHost: String?
        public let backendConfigured: Bool?
        public var battery: Battery? = nil
        public var syncMode:UInt64? = nil
    }

    public struct Page {
        public let index: UInt64
        public let timestampMs: UInt64?
        public let frames: [Data]
        public let hadAudioFields: Bool
    }

    public enum StorageReceipt: Equatable, Sendable {
        case page(UInt64)
        case rejected(page: UInt64?, reason: String, firmwareCode: UInt64?)
    }
    public static func storageReceipt(_ payload: Data) -> StorageReceipt? {
        guard let envelope=fields(payload),let raw=blob(2,envelope),let page=fields(raw),
              value(5,page) != nil || blob(6,page) != nil || value(7,page) != nil else { return nil }
        let index=value(5,page).flatMap { $0 < UInt32.max ? $0 : nil }
        if let code=value(7,page),code != 0 { return .rejected(page:index,reason:"firmware_read_error",firmwareCode:code) }
        guard let index,let body=blob(6,page),fields(body) != nil else {
            return .rejected(page:index,reason:"malformed_page",firmwareCode:nil)
        }
        return .page(index)
    }
    public static func pageRecordedMs(_ payload:Data)->UInt64? {
        guard let outer=fields(payload),let page=blob(2,outer).flatMap(fields),
              let body=blob(6,page).flatMap(fields) else{return nil}
        return value(1,body)
    }
    public static func liveAudio(_ payload:Data)->(sequence:UInt64,data:Data)? {
        guard let outer=fields(payload),let live=blob(9,outer).flatMap(fields),
              let sequence=value(2,live),let data=blob(1,live),!data.isEmpty else{return nil}
        return (sequence,data)
    }
    public static func storagePageIndex(_ payload:Data)->UInt64? {
        guard let envelope=fields(payload),let raw=blob(2,envelope),let page=fields(raw),blob(6,page) != nil,let index=value(5,page),index<UInt32.max else{return nil}
        return index
    }

    /// Transfer sequence and ingest metadata may change on replay. Recording
    /// identity and the complete flash body must still match byte for byte.
    public static func sameStoragePage(_ a:Data,_ b:Data)->Bool {
        guard let first=fields(a),let second=fields(b),
              let left=blob(2,first).flatMap(fields),let right=blob(2,second).flatMap(fields),
              let index=storagePageIndex(a),index==storagePageIndex(b),
              (value(7,left) ?? 0)==0,(value(7,right) ?? 0)==0,
              let body=blob(6,left),let otherBody=blob(6,right) else{return false}
        return body==otherBody && (value(2,left) ?? 0)==(value(2,right) ?? 0)
            && (value(3,left) ?? 0)==(value(3,right) ?? 0)
    }

    public static func pageComparison(_ a:Data,_ b:Data)->[String:String] {
        guard let ea=fields(a),let eb=fields(b),let sa=blob(2,ea).flatMap(fields),let sb=blob(2,eb).flatMap(fields),
              let ba=blob(6,sa),let bb=blob(6,sb),let fa=fields(ba),let fb=fields(bb) else{return ["structured":"false"]}
        let ra=fa.compactMap{field->Data? in if case .bytes(3,let data)=field{return data};return nil}
        let rb=fb.compactMap{field->Data? in if case .bytes(3,let data)=field{return data};return nil}
        return ["structured":"true","sameBody":String(ba==bb),"sameRecords":String(ra==rb),"records":String(ra.count),
            "sameRun":String(value(3,sa)==value(3,sb)),"sameSession":String(value(2,sa)==value(2,sb)),
            "sameUptime":String(value(2,fa)==value(2,fb)),"previousBodyBytes":String(ba.count),"incomingBodyBytes":String(bb.count)]
    }

    public enum Reply {
        case firmware(String)
        case battery(Battery)
        case storage(Storage)
        case page(Page)

        public init?(_ payload: Data) {
            guard let message = fields(payload) else { return nil }
            if let info = blob(1, message).flatMap(fields),
               let version = blob(1, info).flatMap({ String(data: $0, encoding: .utf8) }), !version.isEmpty {
                self = .firmware(version)
            } else if let status=blob(7,message).flatMap(fields),let battery=Wire.battery(status) {
                self = .battery(battery)
            } else if let status = blob(5, message).flatMap(fields),
                      let store = blob(5, status).flatMap(fields) {
                let newest = value(2, store)
                let recording=blob(7,status).flatMap(fields)
                let wifi=blob(1,status).flatMap(fields)
                let serverInfo=blob(2,status).flatMap(fields)
                let server=serverInfo.flatMap{blob(1,$0)}.flatMap{String(data:$0,encoding:.utf8)}
                self = .storage(Storage(oldest: value(1, store) ?? 0,
                                        newest: newest.flatMap { $0 < UInt32.max ? $0 : nil },
                                        free: value(4, store), total: value(5, store),
                                        recordingState:recording.map{value(1,$0) ?? 0},
                                        wifiConnected:wifi.map{(value(1,$0) ?? 0) != 0},
                                        backendHost:server.flatMap{URL(string:$0)?.host},
                                        backendConfigured:serverInfo.map{_ in !(server ?? "").isEmpty},
                                        battery:blob(9,status).flatMap(fields).flatMap(Wire.battery),syncMode:value(6,status)))
            } else if let page = blob(2, message).flatMap(fields), let raw = blob(6, page),
                      let body = fields(raw), let pageIndex = value(5, page), pageIndex < UInt32.max {
                var frames = [Data]()
                var hadAudioFields = false
                func extract(_ data: Data, depth: Int) {
                    guard depth < 8, let list = fields(data) else { return }
                    for case .bytes(_, let bytes) in list {
                        if (10...200).contains(bytes.count),
                           let toc = bytes.first, [0xb8, 0x78, 0xf8, 0xb0, 0x70, 0xf0].contains(toc) {
                            frames.append(bytes)
                        } else if bytes.count >= 10 {
                            extract(bytes, depth: depth + 1)
                        }
                    }
                }
                for case .bytes(3, let record) in body {
                    if let audio = fields(record).flatMap({ blob(2, $0) }), audio.count >= 10 {
                        hadAudioFields = true
                        extract(audio, depth: 0)
                    }
                }
                self = .page(Page(index: pageIndex, timestampMs: value(1, body),
                                  frames: frames, hadAudioFields: hadAudioFields))
            } else { return nil }
        }
    }

    public static func ogg(_ frames: [Data]) -> Data {
        guard !frames.isEmpty, frames.allSatisfy({ (1...254).contains($0.count) }) else { return Data() }
        func le<T: FixedWidthInteger>(_ n: T) -> Data { withUnsafeBytes(of: n.littleEndian) { Data($0) } }
        var output = Data()
        var seq: UInt32 = 0
        func append(_ packets: [Data], granule: UInt64, flags: UInt8) {
            var page = Data("OggS".utf8) + Data([0, flags]) + le(granule)
            page += le(UInt32(0xdee9106)) + le(seq) + le(UInt32(0))
            page += Data([UInt8(packets.count)] + packets.map { UInt8($0.count) })
            for packet in packets { page += packet }
            let crc = page.reduce(UInt32(0)) { acc, octet in
                var n = acc ^ (UInt32(octet) << 24)
                for _ in 0..<8 { n = (n << 1) ^ (n & 0x8000_0000 == 0 ? 0 : 0x04c11db7) }
                return n
            }
            page.replaceSubrange(22..<26, with: le(crc))
            output += page
            seq += 1
        }
        append([Data("OpusHead".utf8) + Data([1, 1, 0, 0]) + le(UInt32(16000)) + Data([0, 0, 0])],
               granule: 0, flags: 2)
        let vendor = Data("Pendant Probe".utf8)
        append([Data("OpusTags".utf8) + le(UInt32(vendor.count)) + vendor + le(UInt32(0))], granule: 0, flags: 0)
        for i in stride(from: 0, to: frames.count, by: 40) {
            let end = min(i + 40, frames.count)
            append(Array(frames[i..<end]), granule: UInt64(end) * 960, flags: end == frames.count ? 4 : 0)
        }
        return output
    }
}
