import XCTest
@testable import CollectorCore

final class BatteryTests:XCTestCase {
    func status(state:UInt64,usb:UInt64?=nil)throws->Wire.Battery {
        var payload=Wire.int(1,state)+Wire.int(5,100)
        if let usb {payload+=Wire.int(9,usb)}
        guard case .battery(let battery)=Wire.Reply(Wire.bytes(7,payload)) else{throw CustodyError.invalidPage}
        return battery
    }
    func testExternalPowerIsReportedEvenWhenFullBatteryIsNotActivelyCharging()throws {
        let value=try status(state:0,usb:1)
        XCTAssertEqual(value.percent,100);XCTAssertEqual(value.externalPower,true);XCTAssertTrue(value.charging)
    }
    func testChargingEnumDoesNotConfuseFullOrUnknownValues()throws {
        XCTAssertTrue(try status(state:1).charging)
        XCTAssertFalse(try status(state:2,usb:0).charging)
        XCTAssertFalse(try status(state:4).charging)
        XCTAssertNil(try status(state:0).externalPower)
    }
}
