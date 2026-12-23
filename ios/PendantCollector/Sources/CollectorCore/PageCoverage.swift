import Foundation

/// Compact intervals of known pages. Missing ranges remain explicit.
public struct PageCoverage:Codable,Equatable,Sendable {
    public private(set) var ranges:[ClosedRange<UInt64>]=[]
    public init(indices:[UInt64]=[]) {for index in indices.sorted(){insert(index...index)}}
    public mutating func insert(_ added:ClosedRange<UInt64>) {
        var low=added.lowerBound,high=added.upperBound,result:[ClosedRange<UInt64>]=[],placed=false
        for range in ranges {
            if range.upperBound<low && low-range.upperBound>1 {result.append(range)}
            else if high<range.lowerBound && range.lowerBound-high>1 {
                if !placed {result.append(low...high);placed=true};result.append(range)
            }else{low=min(low,range.lowerBound);high=max(high,range.upperBound)}
        }
        if !placed {result.append(low...high)}
        ranges=result
    }
    public func missing(in bounds:ClosedRange<UInt64>)->[ClosedRange<UInt64>] {
        var next:UInt64?=bounds.lowerBound,result:[ClosedRange<UInt64>]=[]
        for range in ranges {
            guard let cursor=next else{break}
            if range.upperBound<cursor {continue}
            if range.lowerBound>bounds.upperBound {break}
            if range.lowerBound>cursor {result.append(cursor...min(bounds.upperBound,range.lowerBound-1))}
            next=range.upperBound>=bounds.upperBound ? nil:range.upperBound+1
        }
        if let next,next<=bounds.upperBound {result.append(next...bounds.upperBound)}
        return result
    }
}
public struct MissingPages:Sendable {
    public let count:UInt64
    public let saved:UInt64
    public let first:UInt64?
    public let leadingGap:UInt64
    public let ranges:[ClosedRange<UInt64>]
}
