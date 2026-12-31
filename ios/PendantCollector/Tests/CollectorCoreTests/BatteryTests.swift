import XCTest
@testable import CollectorCore

final class BatteryTests:XCTestCase {
    func status(state:UInt64=0,usb:UInt64?=nil,current:Int32?=nil,percent:UInt64=60)throws->Wire.Battery {
        var payload=Wire.int(1,state)+Wire.int(5,percent)
        if let usb {payload+=Wire.int(9,usb)}
        if let current {payload+=Wire.int(3,UInt64(bitPattern:Int64(current)))}
        guard case .battery(let battery)=Wire.Reply(Wire.bytes(7,payload)) else{throw CustodyError.invalidPage}
        return battery
    }
    func testPowerChangesWithoutPercentageChange() throws {
        let unplugged=try status(usb:1)
        let connected=try status(usb:2)
        XCTAssertNotEqual(unplugged,connected)
        XCTAssertEqual(unplugged.chargeStatus,.notCharging)
        XCTAssertEqual(connected.chargeStatus,.pluggedIn)
        XCTAssertFalse(connected.charging)
        XCTAssertEqual(try status(usb:2,percent:100).chargeStatus,.full)
        XCTAssertEqual(try status(usb:0).chargeStatus,.unknown)
        XCTAssertNil(try status().externalPower)
    }
    func testExplicitBatteryStateTakesPriority() throws {
        XCTAssertTrue(try status(state:1).charging)
        XCTAssertEqual(try status(state:2).chargeStatus,.notCharging)
        XCTAssertEqual(try status(state:3,usb:2).chargeStatus,.notCharging)
        XCTAssertEqual(try status(state:4,usb:2).chargeStatus,.full)
    }
    func testSignedCurrentWithoutBatteryState() throws {
        XCTAssertEqual(try status(current:120).chargeStatus,.charging)
        XCTAssertEqual(try status(current:-12).chargeStatus,.notCharging)
        XCTAssertEqual(try status(current:0).chargeStatus,.unknown)
        XCTAssertEqual(try status().chargeStatus,.unknown)
    }
}
