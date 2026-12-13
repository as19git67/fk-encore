import XCTest
@testable import FKPhotosLib

/// The capture date sent as X-Captured-At must carry the zone the photo was
/// taken in (its EXIF offset), not the zone the iPhone is in when it syncs:
/// the server keeps the wall-clock of that string.
final class CaptureTimeZoneTests: XCTestCase {

    func testParsesExifOffsets() {
        XCTAssertEqual(PhotoHasher.timeZone(fromExifOffset: "+01:00")?.secondsFromGMT(), 3600)
        XCTAssertEqual(PhotoHasher.timeZone(fromExifOffset: "-05:00")?.secondsFromGMT(), -5 * 3600)
        XCTAssertEqual(PhotoHasher.timeZone(fromExifOffset: "+0530")?.secondsFromGMT(), 5 * 3600 + 1800)
        XCTAssertEqual(PhotoHasher.timeZone(fromExifOffset: "+00:00")?.secondsFromGMT(), 0)
    }

    func testRejectsMalformedOffsets() {
        XCTAssertNil(PhotoHasher.timeZone(fromExifOffset: ""))
        XCTAssertNil(PhotoHasher.timeZone(fromExifOffset: "01:00"))
        XCTAssertNil(PhotoHasher.timeZone(fromExifOffset: "+1:00"))
        XCTAssertNil(PhotoHasher.timeZone(fromExifOffset: "+25:00"))
    }

    /// A photo taken at 10:00 in a UTC-5 zone keeps 10:00 wherever it is synced.
    func testFormatsInTheCaptureZone() throws {
        let instant = Date(timeIntervalSince1970: 1_742_050_800) // 2025-03-15T15:00:00Z
        let minusFive = try XCTUnwrap(PhotoHasher.timeZone(fromExifOffset: "-05:00"))
        let text = PhotoHasher.formatCapturedAt(instant, timezone: minusFive)
        XCTAssertTrue(text.hasPrefix("2025-03-15T10:00:00"), text)
        XCTAssertTrue(text.hasSuffix("-05:00"), text)
    }

    func testCaptureZoneIsNilWithoutExif() {
        XCTAssertNil(PhotoHasher.captureTimeZone(from: Data("no image".utf8)))
    }
}
