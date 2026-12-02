import Foundation

/// Firmware-error evidence is distinct from timeouts, disconnects and saved custody.
public struct UnreadableGap:Codable,Equatable,Sendable {
    public struct Pass:Codable,Equatable,Sendable {
        public let id:String
        public let connection:String
        public var failures=PageCoverage()
    }
    public private(set) var revision:UInt64=0
    public private(set) var pendant:String?
    public private(set) var stream:String?
    public private(set) var first:UInt64?
    public private(set) var count:UInt64=0
    public private(set) var passes:[Pass]=[]
    public init() {}
    public mutating func configure(pendant:String,stream:String,first:UInt64?,count:UInt64) {
        guard self.pendant != pendant || self.stream != stream || self.first != first || self.count != count else{return}
        self.pendant=pendant;self.stream=stream;self.first=first;self.count=count;passes=[];revision &+= 1
    }
    public var bounds:ClosedRange<UInt64>? {
        guard let first,count>0,count<500,first<UInt32.max,count<=UInt64(UInt32.max)-first else{return nil}
        return first...(first+count-1)
    }
    public mutating func rejected(page:UInt64?,reason:String,code:UInt64?,pass:String,connection:String) {
        guard reason=="firmware_read_error",code==1 || code==2,
              let page,let bounds,bounds.contains(page) else{return}
        if !passes.contains(where:{$0.id==pass}) {
            passes.append(Pass(id:pass,connection:connection));passes=Array(passes.suffix(6))
        }
        guard let index=passes.firstIndex(where:{$0.id==pass}),passes[index].connection==connection,
              !passes[index].failures.ranges.contains(where:{$0.contains(page)}) else{return}
        passes[index].failures.insert(page...page);revision &+= 1
    }
    public func complete(_ pass:Pass)->Bool {
        guard let bounds else{return false}
        return pass.failures.missing(in:bounds).isEmpty
    }
    public var completePasses:[Pass] {passes.filter{complete($0)}}
    public var eligible:Bool {
        let complete=completePasses
        return complete.count>=3 && Set(complete.map(\.connection)).count>=2
    }
    public func needsReconnect(connection:String)->Bool {
        let complete=completePasses
        return complete.count>=2 && Set(complete.map(\.connection))==Set([connection])
    }
}

struct AutomaticDiscardRecord:Codable {
    let authorizedAt:Date
    let request:ManualCleanup
    let evidence:UnreadableGap
}
