import XCTest
@testable import F4milAssistant

/// The photo list under an answer: what it shows, in which order, and what
/// its actions work on — the rules of `AssistantBlock.vue` on the phone.
final class PhotoResultsTests: XCTestCase {
    private func block(_ json: String) throws -> ResultBlock {
        try JSONDecoder().decode(ResultBlock.self, from: Data(json.utf8))
    }

    private func photoBlock(rows: [Int], ids: [Int]? = nil, tool: String = "list_photos") -> ResultBlock {
        let rowJSON = rows.map { #"{"id":\#($0),"filename":"f\#($0).jpg","taken_at":"2025-06-14T10:00:00Z","display":{"title":"x","thumbnail":{"kind":"photo","id":\#($0),"filename":"f\#($0).jpg"}}}"# }
        let idsJSON = ids.map { #","ids":[\#($0.map(String.init).joined(separator: ","))]"# } ?? ""
        return try! block(#"{"kind":"photos","tool":"\#(tool)","rows":[\#(rowJSON.joined(separator: ","))]\#(idsJSON)}"#)
    }

    func testTheBlockCarriesTheIdsOfTheWholeResult() throws {
        let b = try block(#"{"kind":"photos","tool":"list_photos","rows":[{"id":1,"filename":"a.jpg"}],"total":3,"ids":[1,2,3]}"#)
        XCTAssertEqual(b.ids, [1, 2, 3])
        XCTAssertEqual(b.resultIds, [1, 2, 3])
        let old = try block(#"{"kind":"photos","tool":"list_photos","rows":[{"id":4},{"id":4},{"id":5}]}"#)
        XCTAssertNil(old.ids)
        XCTAssertEqual(old.resultIds, [4, 5])
    }

    func testARowReadsItsFileFromTheThumbnailOrTheField() {
        let model = PhotoBlockModel(block: photoBlock(rows: [7]))
        XCTAssertEqual(model.rows, [AssistantPhoto(id: 7, filename: "f7.jpg", takenAt: "2025-06-14T10:00:00Z")])
        let bare = try! block(#"{"kind":"photos","tool":"x","rows":[{"id":8,"filename":"g.jpg"},{"id":0}]}"#)
        XCTAssertEqual(PhotoBlockModel(block: bare).rows.map(\.filename), ["g.jpg"])
    }

    func testPhotosShowAPageAtATime() {
        let model = PhotoBlockModel(block: photoBlock(rows: Array(1...130)))
        XCTAssertEqual(model.shown(allHits: false, pages: 1).count, 60)
        XCTAssertEqual(model.more(allHits: false, pages: 1), 70)
        XCTAssertEqual(model.shown(allHits: false, pages: 3).count, 130)
        XCTAssertEqual(model.more(allHits: false, pages: 3), 0)
    }

    func testActionsWorkOnEveryHitWithoutTheDeselected() {
        let model = PhotoBlockModel(block: photoBlock(rows: [1, 2], ids: [1, 2, 3, 4]))
        XCTAssertEqual(model.actionIds(allHits: false, deselected: []), [1, 2, 3, 4])
        XCTAssertEqual(model.actionIds(allHits: false, deselected: [2, 4]), [1, 3])
    }

    func testNamedPhotosLeadAndAreWhatTheActionsTake() {
        let picks = [AssistantPhoto(id: 9, filename: "f9.jpg"), AssistantPhoto(id: 2, filename: "f2.jpg")]
        let model = PhotoBlockModel(block: photoBlock(rows: [1, 2, 3], ids: [1, 2, 3, 9]), picks: picks)
        XCTAssertTrue(model.picksOnly(allHits: false))
        XCTAssertEqual(model.shown(allHits: false, pages: 1).map(\.id), [9, 2])
        XCTAssertEqual(model.actionIds(allHits: false, deselected: [9]), [2])
        XCTAssertEqual(model.ordered(allHits: true).map(\.id), [9, 2, 1, 3])
        XCTAssertEqual(model.actionIds(allHits: true, deselected: []), [1, 2, 3, 9])
    }

    func testTheAnswersPhotoLinksInOrder() {
        let text = "Das beste ist [dieses](foto:12), danach [das hier](/fotos/galerie?photoId=5&x=1) und [nochmal](Foto: #12). [Album](album:3)"
        XCTAssertEqual(AnswerLinks.photoIds(in: text), [12, 5])
        XCTAssertEqual(AnswerLinks.photoIds(in: "Keine Links, nur Foto 12."), [])
    }

    func testTheLastPhotoListTakesThePicksAndAnAnswerWithoutOneGetsItsOwn() {
        let first = photoBlock(rows: [1, 2])
        let last = photoBlock(rows: [3, 4], tool: "search_photos")
        let blocks = [first, last]
        XCTAssertEqual(AnswerPhotoPicks.picks(of: last, in: blocks, named: [4, 99]), [4, 99])
        XCTAssertEqual(AnswerPhotoPicks.picks(of: first, in: blocks, named: [4, 99]), [])
        // The first list names none of the picks: it is the road, not the answer.
        XCTAssertEqual(AnswerPhotoPicks.blocks(blocks, named: [4]).map(\.tool), ["search_photos"])
        XCTAssertEqual(AnswerPhotoPicks.blocks(blocks, named: []).count, 2)

        let none = AnswerPhotoPicks.blocks([], named: [7, 8])
        XCTAssertEqual(none.count, 1)
        XCTAssertEqual(none[0].kind, "photos")
        XCTAssertEqual(AnswerPhotoPicks.picks(of: none[0], in: none, named: [7, 8]), [7, 8])
    }

    func testWhichActionsAListOffers() {
        let all: (String) -> Bool = { _ in true }
        XCTAssertEqual(BlockAction.available(kind: "photos", count: 5, viewer: true, has: all),
                       [.album, .file, .slideshow, .download, .share, .favorite, .hide])
        XCTAssertEqual(BlockAction.available(kind: "photos", count: 31, viewer: false, has: { _ in false }),
                       [.file, .download])
        XCTAssertEqual(BlockAction.available(kind: "photos", count: 1, viewer: true, has: { _ in false }),
                       [.file, .download, .share])
        XCTAssertEqual(BlockAction.available(kind: "documents", count: 2, viewer: true, has: all), [.file])
        XCTAssertEqual(BlockAction.available(kind: "photos", count: 0, viewer: true, has: all), [])
        XCTAssertEqual(BlockAction.available(kind: "transactions", count: 3, viewer: true, has: all), [])
    }

    func testOnlyHandFilledCollectionsOfTheRightTypeTakeThings() throws {
        let list = try JSONDecoder().decode([CollectionChoice].self, from: Data(#"""
        [{"id":1,"name":"Fotos","entity_type":"photo","kind":"manual","favourite":true,"archived_at":null},
         {"id":2,"name":"Gemischt","entity_type":null,"kind":"manual","favourite":false,"archived_at":null},
         {"id":3,"name":"Regel","entity_type":null,"kind":"rule","favourite":false,"archived_at":null},
         {"id":4,"name":"Belege","entity_type":"document","kind":"dossier","favourite":false,"archived_at":null}]
        """#.utf8))
        XCTAssertEqual(list.filter { $0.takes("photo") }.map(\.id), [1, 2])
        XCTAssertEqual(list.filter { $0.takes("document") }.map(\.id), [2, 4])
    }

    func testCountLabels() {
        XCTAssertEqual(countLabel(1, kind: "photos"), "1 Foto")
        XCTAssertEqual(countLabel(20, kind: "photos"), "20 Fotos")
        XCTAssertEqual(countLabel(1, kind: "documents"), "1 Dokument")
        XCTAssertEqual(countLabel(3, kind: "documents"), "3 Dokumente")
    }
}
