import XCTest
@testable import TDSCarKitCore

final class PandaProtocolTests: XCTestCase {
    func testFrameRoundTrip() throws {
        let body = Data("{\"hello\":1}".utf8)
        let frame = PandaFrame(header: PandaHeader(bodyLength: UInt32(body.count), command: PandaCommand.p2cHello.rawValue,
                                                   role: .phoneToCar, channel: .control,
                                                   payloadChecksum: PandaFraming.checksum(body)),
                               body: body)
        let encoded = try PandaFraming.encode(frame)
        XCTAssertEqual(encoded.count, PandaHeader.size + body.count)
        XCTAssertEqual(encoded.be32(0), PandaHeader.magic)
        XCTAssertEqual(encoded.be32(4), UInt32(body.count))
        XCTAssertEqual(encoded.byte(12), PandaRole.phoneToCar.rawValue)
        XCTAssertEqual(encoded.byte(13), PandaChannel.control.rawValue)

        let (header, _) = try PandaFraming.decodeHeader(encoded)
        XCTAssertEqual(header.bodyLength, UInt32(body.count))
        XCTAssertEqual(header.command, PandaCommand.p2cHello.rawValue)
        XCTAssertEqual(header.role, .phoneToCar)
        XCTAssertEqual(header.channel, .control)
        XCTAssertEqual(header.payloadChecksum, PandaFraming.checksum(body))
    }

    func testDecoderHandlesFragmentsAndCoalescedFrames() throws {
        var one = try PandaFraming.encode(PandaFrame(header: PandaHeader(bodyLength: 3, command: PandaCommand.heartbeat.rawValue,
                                                                         role: .carToPhone, channel: .control,
                                                                         payloadChecksum: PandaFraming.checksum(Data([1, 2, 3]))),
                                                     body: Data([1, 2, 3])))
        let two = try PandaFraming.encode(PandaFrame(header: PandaHeader(bodyLength: 0, command: PandaCommand.takeScreen.rawValue,
                                                                         role: .carToPhone, channel: .control, payloadChecksum: 0),
                                                     body: Data()))
        one.append(two)

        var decoder = PandaStreamDecoder()
        var frames: [PandaFrame] = []
        for offset in 0..<one.count {
            frames += try decoder.push(one.subdata(in: offset..<(offset + 1)))
        }
        XCTAssertEqual(frames.count, 2)
        XCTAssertEqual(frames[0].body, Data([1, 2, 3]))
        XCTAssertEqual(frames[1].header.command, PandaCommand.takeScreen.rawValue)
        XCTAssertEqual(decoder.framesDecoded, 2)
    }

    func testDecoderRejectsBadMagicChecksumAndOversizedBody() throws {
        var bytes = try PandaFraming.encode(PandaFrame(header: PandaHeader(bodyLength: 1, command: PandaCommand.p2cHello.rawValue,
                                                                         role: .phoneToCar, channel: .control,
                                                                         payloadChecksum: PandaFraming.checksum(Data([7]))),
                                                     body: Data([7])))
        bytes[0] ^= 0xFF
        var decoder = PandaStreamDecoder()
        XCTAssertThrowsError(try decoder.push(bytes))

        var corrupt = try PandaFraming.encode(PandaFrame(header: PandaHeader(bodyLength: 1, command: PandaCommand.p2cHello.rawValue,
                                                                             role: .phoneToCar, channel: .control,
                                                                             payloadChecksum: PandaFraming.checksum(Data([1]))),
                                                         body: Data([1])))
        corrupt[corrupt.count - 1] = 2
        var second = PandaStreamDecoder()
        XCTAssertThrowsError(try second.push(corrupt))

        var header = Data()
        header.putBE32(PandaHeader.magic)
        header.putBE32(UInt32(PandaFraming.maximumBodyLength + 1))
        header.putBE32(0); header.append(0); header.append(0); header.append(0)
        header.append(0xFF)  // placeholder XOR; the length check fires first
        header.putBE32(0)
        var third = PandaStreamDecoder()
        XCTAssertThrowsError(try third.push(header))
    }

    func testClientInfoKeepsAllWhitelistedFields() throws {
        let info = PandaClientInfo(phoneUUID: "uuid", phoneModel: "iPhone", phoneOsVersion: "26.1",
                                   package: "com.hanlinzhou.SameDeviceCarPlayPoC", versionCode: 17,
                                   appVersionFingerPrint: "carwithin-1.0.5")
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(info)) as? [String: Any]
        XCTAssertEqual(Set(object?.keys.map { $0 } ?? []), Set(PandaClientInfo.fieldNames))
    }

    func testTouchPointsAreNormalisedAndReleasedOnUp() {
        let size = (width: 1280, height: 720)
        let move = PandaTouchEvent(action: .move, x: 640, y: 360)
        XCTAssertEqual(move.points(in: size).first?.x ?? -1, 0.5, accuracy: 0.01)
        XCTAssertEqual(move.points(in: size).first?.y ?? -1, 0.5, accuracy: 0.01)
        XCTAssertTrue(PandaTouchEvent(action: .up, x: 10, y: 10).points(in: size).isEmpty)
        XCTAssertTrue(PandaTouchEvent(action: .move, x: 2000, y: -20).points(in: size).allSatisfy { $0.x == 1 && $0.y == 0 })

        let multi = PandaTouchEvent(action: .down, x: 0, y: 0, xs: [100, 600], ys: [200, 300])
        let points = multi.points(in: size)
        XCTAssertEqual(points.count, 2)
        XCTAssertEqual(points[1].x, 600.0 / 1280.0, accuracy: 0.001)
    }

    func testPortSanitisingKeepsFiveUniqueValuesInRange() {
        let ports: [UInt16] = [7000, 7000, 1023, 65535, 8000, 8080, 9000, 30100]
        XCTAssertEqual(PandaPorts.sanitize(ports), [7000, 65535, 8000, 8080, 9000])
    }
}
