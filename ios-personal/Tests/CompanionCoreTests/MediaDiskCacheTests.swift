import XCTest
@testable import CompanionCore

final class MediaDiskCacheTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("media-\(UUID().uuidString)")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testAStoredPhotoComesBackWithItsNameAndType() {
        let cache = MediaDiskCache(root: root, capacity: 1_000)
        cache.store(DownloadedFile(data: Data([7, 8]), filename: "shot.png", contentType: "image/png"), for: "a")
        let file = cache.file(for: "a")
        XCTAssertEqual(file?.data, Data([7, 8]))
        XCTAssertEqual(file?.filename, "shot.png")
        XCTAssertEqual(file?.contentType, "image/png")
        XCTAssertNil(cache.file(for: "b"))
    }

    func testTheLeastRecentlyUsedPhotoGoesFirst() throws {
        let cache = MediaDiskCache(root: root, capacity: 250)
        let photo = { DownloadedFile(data: Data(repeating: 1, count: 100), filename: "p", contentType: "image/png") }
        cache.store(photo(), for: "old")
        cache.store(photo(), for: "kept")
        let past = Date(timeIntervalSinceNow: -60)
        for name in try FileManager.default.contentsOfDirectory(atPath: root.path) where name.hasSuffix(".bin") {
            try FileManager.default.setAttributes([.modificationDate: past], ofItemAtPath: root.appendingPathComponent(name).path)
        }
        _ = cache.file(for: "kept")
        cache.store(photo(), for: "new")
        XCTAssertNil(cache.file(for: "old"))
        XCTAssertNotNil(cache.file(for: "kept"))
        XCTAssertNotNil(cache.file(for: "new"))
    }
}
