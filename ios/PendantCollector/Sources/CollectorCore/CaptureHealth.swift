import Foundation

/// Recording time, rather than Bluetooth receipt time, orders capture evidence.
public struct CaptureEvidence:Equatable,Sendable {
    public var audioAt:Date?
    public var faultAt:Date?
    public var faultCode:String?
    public init(audioAt:Date?=nil,faultAt:Date?=nil,faultCode:String?=nil) {
        self.audioAt=audioAt;self.faultAt=faultAt;self.faultCode=faultCode
    }
}

public struct CaptureHealth:Codable,Equatable,Sendable {
    public private(set) var pendant:String?
    public private(set) var audioAt:Date?
    public private(set) var faultAt:Date?
    public private(set) var faultCode:String?
    public init() {}
    public var needsAttention:Bool {
        guard let faultAt else{return false}
        // A few already-buffered frames can follow the failing allocation.
        return audioAt.map{$0<=faultAt.addingTimeInterval(5)} ?? true
    }
    public func shouldAlert(now:Date,lastAlertedAt:Date?)->Bool {
        guard needsAttention,let faultAt,faultAt>=(lastAlertedAt ?? .distantPast),faultAt != lastAlertedAt else{return false}
        let age=now.timeIntervalSince(faultAt)
        return age>=0 && age<=120
    }
    public mutating func observe(_ evidence:CaptureEvidence,pendant:String,now:Date) {
        guard !pendant.isEmpty else{return}
        if self.pendant != pendant {self=Self();self.pendant=pendant}
        if let at=evidence.audioAt,at<=now,at>=(audioAt ?? .distantPast) {audioAt=at}
        if let at=evidence.faultAt,let code=evidence.faultCode,at<=now,at>=(faultAt ?? .distantPast) {
            faultAt=at;faultCode=code
        }
    }
}

extension Wire {
    /// Inspect only known firmware error signatures. Ordinary quiet/VAD records
    /// never establish failure. All original page bytes still follow custody.
    public static func captureEvidence(_ payload:Data)->CaptureEvidence {
        guard let outer=fields(payload),let storage=blob(2,outer).flatMap(fields),
              (value(7,storage) ?? 0)==0,let body=blob(6,storage).flatMap(fields),
              let timestamp=value(1,body),timestamp>=1_577_836_800_000,timestamp<4_102_444_800_000 else{return CaptureEvidence()}
        var result=CaptureEvidence()
        let validAudio=(audioDuration(payload) ?? 0)>0
        let base=Date(timeIntervalSince1970:Double(timestamp)/1000)
        for case .bytes(3,let raw) in body {
            guard let record=fields(raw) else{continue}
            let offset=Int64(bitPattern:value(1,record) ?? 0)
            guard (-600_000...600_000).contains(offset) else{continue}
            let recordedAt=base.addingTimeInterval(Double(offset)/1000)
            if let audio=blob(2,record).flatMap(fields),
               audio.contains(where:{if case .bytes(let id,let bytes)=$0{return [4,5].contains(id) && !bytes.isEmpty};return false}),
               validAudio {
                result.audioAt=max(result.audioAt ?? .distantPast,recordedAt)
            }
            guard let log=blob(10,record).flatMap(fields).flatMap({blob(1,$0)}),
                  let text=String(data:log,encoding:.utf8) else{continue}
            let clean=text.replacingOccurrences(of:"\u{001b}\\[[0-9;]*m",with:"",options:.regularExpression).lowercased()
            let code:String?
            if clean.contains("<err> omni_mic: omni mic frame alloc failed") || clean.contains("<err> pdm_mic: failed to allocate buffer") {code="microphone_buffer_failed"}
            else if clean.contains("<err> audio: pdm mic read failed") || clean.contains("<err> audio: audio processing failed") {code="audio_processing_failed"}
            else{code=nil}
            guard let code else{continue}
            // Firmware logs may be queued before being placed in a later flash
            // record. Prefer their own boot time, so replay cannot invent a new fault.
            var at=recordedAt
            if let uptime=value(2,body),let range=clean.range(of:#"^\[\d+:\d{2}:\d{2}\.\d{3}"#,options:.regularExpression) {
                let clock=clean[range].dropFirst().split(separator:":")
                if clock.count==3,let h=Double(clock[0]),let m=Double(clock[1]),let s=Double(clock[2]) {
                    let logged=h*3600+m*60+s
                    let delta=logged-Double(uptime)/1000
                    if abs(delta)<=600 {at=base.addingTimeInterval(delta)}
                }
            }
            if at>=(result.faultAt ?? .distantPast) {result.faultAt=at;result.faultCode=code}
        }
        return result
    }
}
