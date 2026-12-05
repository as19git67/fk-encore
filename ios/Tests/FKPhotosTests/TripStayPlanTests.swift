import XCTest
@testable import FKPhotosLib

/// A stay planned as a whole (reise-planen-und-unterwegs.md, stage 3).
final class TripStayPlanTests: XCTestCase {
    private func stop(_ id: Int, eta: Int? = nil, dwell: Int = 60) -> String {
        """
        {"rowId":\(id),"osmRef":"node:\(id)","name":"Beispielort \(id)","lat":48.37,"lon":10.9,
         "category":"museum","dwellMinutes":\(dwell),
         "travelFromPrevious":{"minutes":10,"distanceM":800,"travelClass":"short_walk"},
         "status":"planned","pinned":false,"note":null,"sourceUrl":null,"title":null,
         "localName":null,"wikipediaUrl":null,"photoStop":false\(eta.map { ",\"etaMinutes\":\($0)" } ?? "")}
        """
    }

    private func block(_ id: String, kind: String = "spots", _ stops: [String],
                       start: Int = 540, budget: Int = 600) -> TripBlock {
        let json = """
        {"id":"\(id)","rowId":1,"label":"Tag","kind":"\(kind)","budgetMinutes":\(budget),"usedMinutes":0,
         "startMinutes":\(start),"stops":[\(stops.joined(separator: ","))]}
        """
        return try! JSONDecoder().decode(TripBlock.self, from: Data(json.utf8))
    }

    private func day(_ index: Int, _ blocks: [TripBlock], planned: Int? = nil, over: Int? = nil) -> TripDay {
        var day = TripDay(id: index + 1, dayIndex: index, detailed: true, bufferReason: nil,
                          blocks: blocks, fixpoints: [])
        if let planned {
            day.window = TripDayWindow(startMinutes: 540, endMinutes: 1080)
            day.plannedMinutes = planned
            day.overrunMinutes = over
        }
        return day
    }

    func testADropLandsBeforeTheCardItFallsOnAcrossBlocks() throws {
        let d = day(0, [block("a", [stop(1), stop(2)]), block("meal", kind: "meal", []), block("b", [stop(3)])])
        XCTAssertEqual(TripStayPlan.stops(of: d).map(\.rowId), [1, 2, 3])
        let first = try XCTUnwrap(TripStayPlan.dropTarget(day: d, before: 1))
        XCTAssertEqual(first.blockId, "a")
        XCTAssertEqual(first.position, 1)
        let third = try XCTUnwrap(TripStayPlan.dropTarget(day: d, before: 2))
        XCTAssertEqual(third.blockId, "b")
        XCTAssertEqual(third.position, 0)
        let end = try XCTUnwrap(TripStayPlan.dropTarget(day: d, before: nil))
        XCTAssertEqual(end.blockId, "b")
        XCTAssertNil(end.position)
    }

    func testADayWithAnExcursionIsCutIntoSectionsAndEndsAtTheQuarters() throws {
        var d = day(0, [block("day", [stop(1)]), block("excursion:a", [stop(2), stop(3)]), block("day@a", [])])
        d.excursions = [TripExcursion(id: "a", lat: 48.4, lon: 11.0, label: "Seestadt", radiusM: nil,
                                      departMinutes: 600, returnMinutes: 780, travelMinutes: 40)]
        let sections = TripStayPlan.sections(of: d)
        XCTAssertEqual(sections.map(\.id), ["day", "excursion:a", "day@a"])
        XCTAssertEqual(sections.map(\.offset), [0, 1, 3])
        XCTAssertEqual(sections[1].excursion?.title, "Ausflug nach Seestadt")
        XCTAssertNil(sections[2].excursion)
        XCTAssertEqual(d.excursions?.first?.line, "Abfahrt 10:00 · zurück 13:00 · je 40 min Fahrt")
        XCTAssertEqual(d.excursions?.first?.backHomeMinutes, 820)
        // A drop at the end of the day goes to the quarters, not the window.
        let end = try XCTUnwrap(TripStayPlan.dropTarget(day: d, before: nil))
        XCTAssertEqual(end.blockId, "day@a")
        // The picker adds to the quarters unless it was opened on the excursion.
        XCTAssertEqual(TripSpotPicker.spotsBlock(of: d)?.id, "day")
        let focus = TripSpotPicker.excursionFocus(d.excursions![0], dayIndex: 0).focus
        XCTAssertEqual(TripSpotPicker.block(of: d, focus: focus, leg: nil)?.id, "excursion:a")
    }

    func testAnUnplannedStayCanGoIntoEachExcursionOrTheDay() {
        var d = day(0, [block("day", [stop(1)]), block("excursion:a", []), block("day@a", [])])
        d.excursions = [TripExcursion(id: "a", lat: 48.4, lon: 11.0, label: "Seestadt", radiusM: nil,
                                      departMinutes: 600, returnMinutes: 780, travelMinutes: 40)]
        XCTAssertEqual(TripDiaryStay.adoptTargets(in: d), [
            .init(blockId: "excursion:a", title: "In „Ausflug nach Seestadt“ übernehmen"),
            .init(blockId: "day", title: "In den Tag übernehmen"),
        ])
    }

    func testOnTheRunningDayTheQuartersAheadTakeNewSpots() {
        // Out on the excursion (Anton, 30.11.): the morning is gone, a new
        // spot is for the quarters after the excursion.
        var d = day(0, [block("day", [stop(1)], start: 540, budget: 60), block("excursion:a", [], start: 600, budget: 180),
                        block("day@a", [], start: 820, budget: 260)])
        d.excursions = [TripExcursion(id: "a", lat: 48.4, lon: 11.0, label: "Seestadt", radiusM: nil,
                                      departMinutes: 600, returnMinutes: 780, travelMinutes: 40)]
        XCTAssertEqual(TripSpotPicker.spotsBlock(of: d, nowMinutes: 560)?.id, "day")
        XCTAssertEqual(TripSpotPicker.spotsBlock(of: d, nowMinutes: 744)?.id, "day@a")
        XCTAssertEqual(TripSpotPicker.spotsBlock(of: d, nowMinutes: 1200)?.id, "day@a")
        XCTAssertEqual(TripSpotPicker.spotsBlock(of: d)?.id, "day")
    }

    func testExcursionsThatGoOnFromEachOtherAreOneGroup() throws {
        var d = day(0, [block("day", [stop(1)]), block("excursion:a", []), block("excursion:b", [stop(2)]),
                        block("day@b", []), block("excursion:c", []), block("day@c", [])])
        let a = TripExcursion(id: "a", lat: 48.4, lon: 11.0, label: "Seestadt", radiusM: nil,
                              departMinutes: 570, returnMinutes: 720, travelMinutes: 32, backMinutes: 0)
        let b = TripExcursion(id: "b", lat: 48.41, lon: 11.0, label: "Hafenstadt", radiusM: nil,
                              departMinutes: 720, returnMinutes: 870, travelMinutes: 9, from: "a", backMinutes: 27)
        let c = TripExcursion(id: "c", lat: 48.5, lon: 11.0, label: "Bergdorf", radiusM: nil,
                              departMinutes: 960, returnMinutes: 1080, travelMinutes: 30, backMinutes: 30)
        d.excursions = [a, b, c]
        let groups = TripExcursionChain.groups(TripStayPlan.sections(of: d))
        XCTAssertEqual(groups.map(\.id), ["day", "excursion:a", "day@b", "excursion:c", "day@c"])
        XCTAssertEqual(groups[1].excursions.map(\.id), ["a", "b"])
        XCTAssertEqual(TripExcursionChain.title(groups[1].excursions), "Ausflug Seestadt → Hafenstadt")
        XCTAssertEqual(TripExcursionChain.line(groups[1].excursions), "Abfahrt 09:30 · zurück 14:30 · 2 Ziele")
        XCTAssertEqual(TripExcursionChain.stopLine(a, goesOn: true), "an 10:02 · weiter 12:00")
        XCTAssertEqual(TripExcursionChain.hopLine(b), "weiter 12:00 · 9 min · nicht zurück")
        XCTAssertEqual(b.backHomeMinutes, 897)
        // An empty piece at the quarters in between still allows "Direkt weiter".
        XCTAssertEqual(TripExcursionChain.next(after: 1, in: groups)?.id, "c")
        XCTAssertTrue(TripExcursionChain.canLink(b, c))
        XCTAssertFalse(TripExcursionChain.canLink(a, b))
        XCTAssertEqual(TripExcursionChain.before(b, in: d)?.id, "a")
        XCTAssertEqual(TripExcursionChain.after(a, in: d)?.id, "b")
        // "Weiter ab …" in the day's menu goes on from the latest end of a chain.
        XCTAssertEqual(TripExcursionChain.lastDestination(of: d)?.id, "c")
        d.excursions = [a, b]
        XCTAssertEqual(TripExcursionChain.lastDestination(of: d)?.id, "b")
        // The server's suggestion counts only for the pair it names.
        var suggested = c
        suggested.linkSuggestion = TripExcursionLinkSuggestion(from: "b", hopMinutes: 10, viaQuartersMinutes: 57)
        XCTAssertEqual(TripExcursionLink(dayIndex: 0, last: b, next: suggested).suggestion?.savedMinutes, 47)
        XCTAssertNil(TripExcursionLink(dayIndex: 0, last: a, next: suggested).suggestion)
    }

    func testAnEmptyDayTakesADropAtItsEnd() throws {
        let target = try XCTUnwrap(TripStayPlan.dropTarget(day: day(1, [block("day", [])]), before: nil))
        XCTAssertEqual(target.blockId, "day")
        XCTAssertNil(TripStayPlan.dropTarget(day: day(1, []), before: nil))
    }

    func testTheDragIdCarriesTheStop() {
        let d = day(0, [block("day", [stop(42)])])
        let id = TripStayPlan.dragId(TripStayPlan.stops(of: d)[0])
        XCTAssertEqual(TripStayPlan.rowId(fromDragId: id), 42)
        XCTAssertEqual(TripStayPlan.osmRef(fromStopDragId: id), "node:42")
        XCTAssertNil(TripStayPlan.rowId(fromDragId: "node:42"))
        // An id from before the place was part of it still names its row.
        XCTAssertEqual(TripStayPlan.rowId(fromDragId: "trip-stop:7"), 7)
        XCTAssertNil(TripStayPlan.osmRef(fromStopDragId: "trip-stop:7"))
    }

    func testAMoveWithinItsBlockCountsWithoutItself() throws {
        let d = day(0, [block("day", [stop(1), stop(2), stop(3)])])
        let first = TripStayPlan.stops(of: d)[0]
        // The line above the second card is where the first already is.
        XCTAssertTrue(TripStayPlan.movePosition(of: first, in: d, to: ("day", 1)).unchanged)
        XCTAssertTrue(TripStayPlan.movePosition(of: first, in: d, to: ("day", 0)).unchanged)
        // Above the third: between the second and the third.
        let down = TripStayPlan.movePosition(of: first, in: d, to: ("day", 2))
        XCTAssertEqual(down.position, 1)
        XCTAssertFalse(down.unchanged)
        let last = TripStayPlan.stops(of: d)[2]
        XCTAssertTrue(TripStayPlan.movePosition(of: last, in: d, to: ("day", nil)).unchanged)
        XCTAssertEqual(TripStayPlan.movePosition(of: last, in: d, to: ("day", 0)).position, 0)
        // Another block keeps the line's place.
        XCTAssertEqual(TripStayPlan.movePosition(of: first, in: d, to: ("other", 1)).position, 1)
    }

    func testTheHeaderSaysPlannedOfAvailable() {
        XCTAssertEqual(TripStayPlan.fillLine(day(0, [], planned: 200)), "3 h 20 von 9 h")
        XCTAssertEqual(TripStayPlan.fillLine(day(0, [], planned: 0)), "noch frei")
        XCTAssertEqual(TripStayPlan.fillLine(day(0, [], planned: 600, over: 60)), "Plan bis 19:00, Tag endet 18:00")
        // An older trip's day without a clock still has its blocks.
        XCTAssertNil(TripStayPlan.fillLine(day(0, [block("day", [])])))
        // Arriving after the day's end leaves no block and no window.
        XCTAssertEqual(TripStayPlan.fillLine(day(0, [])), "keine Zeit frei")
        XCTAssertEqual(TripStayPlan.fill(day(0, [], planned: 270)) ?? 0, 0.5, accuracy: 1e-9)
    }

    func testTheHeaderKeepsTheWaitApartFromThePlan() {
        // A shorter visit before a door that opens later only moves time
        // from the plan into the wait; the plan must still say so.
        var d = day(0, [], planned: 200)
        d.waitMinutes = 60
        XCTAssertEqual(TripStayPlan.fillLine(d), "3 h 20 von 9 h, 1 h warten")
        d.plannedMinutes = 170
        d.waitMinutes = 90
        XCTAssertEqual(TripStayPlan.fillLine(d), "2 h 50 von 9 h, 1 h 30 warten")
    }

    func testAnEditWithAnotherLengthKeepsEverythingElse() {
        XCTAssertEqual(TripSpotEdit.dwellChoices(current: 50).filter { $0 == 50 }, [50])
        XCTAssertEqual(TripSpotEdit(osmRef: "node:1", note: "x", dwellMinutes: 45).with(dwellMinutes: 15),
                       TripSpotEdit(osmRef: "node:1", note: "x", dwellMinutes: 15))
    }

    func testTheCardSaysWhenAndHowLong() {
        let d = day(0, [block("day", [stop(1, eta: 630, dwell: 90), stop(2, dwell: 45)])])
        let stops = TripStayPlan.stops(of: d)
        XCTAssertEqual(TripStayPlan.caption(stops[0]), "ca. 10:30")
        XCTAssertEqual(TripStayPlan.caption(stops[1]), "")
        // The kind and the length stand on the line above the time.
        XCTAssertEqual(TripStayPlan.kindLine(stops[0]), "\(TripCategory.label("museum")) · 1 h 30")
        XCTAssertNil(TripStayPlan.visitedLine(day(1, [])))
        XCTAssertEqual(TripStayPlan.visitedLine(d), "0 von 2 besucht")
    }

    func testTheThirdLineSaysWhyAPinnedSpotHasItsTimeOrWhenTheOthersCome() {
        let d = day(0, [block("day", [stop(1, eta: 825), stop(2)])])
        let stops = TripStayPlan.stops(of: d)
        // "Will" is the ordinary case and says nothing.
        XCTAssertEqual(TripStayPlan.timeLine(stops[0], pin: nil), "ca. 13:45")
        XCTAssertEqual(TripStayPlan.timeLine(stops[1], pin: nil), "")
        XCTAssertEqual(TripStayPlan.timeLine(stops[0], pin: (reason: .ticket, startMinutes: 930)),
                       "Ticket 15:30 · gepinnt")
        XCTAssertEqual(TripStayPlan.timeLine(stops[0], pin: (reason: nil, startMinutes: 600)),
                       "Fest 10:00 · gepinnt")
    }

    func testTheSliderFindsWhereThePlanHasYou() throws {
        let leg = try JSONDecoder().decode(TripLeg.self, from: Data("""
        { "id": 1, "position": 0, "title": "Beispielstadt", "anchor": { "lat": 48.0, "lon": 11.0 },
          "anchorRadiusM": null, "anchorLabel": null, "arriveMinutes": null, "mode": "foot",
          "regionDb": "nom_beispiel", "startDate": null, "days": [], "pool": [] }
        """.utf8))
        // One stop at 48.37 / 10.9 from 10:30 for 90 minutes; the day starts at 09:00.
        let d = day(0, [block("day", [stop(1, eta: 630, dwell: 90)])], planned: 90)
        let start = try XCTUnwrap(TripStayPlan.position(at: 540, day: d, leg: leg))
        XCTAssertEqual(start.lat, 48.0, accuracy: 1e-9)
        let halfway = try XCTUnwrap(TripStayPlan.position(at: 585, day: d, leg: leg))
        XCTAssertEqual(halfway.lat, 48.185, accuracy: 1e-9)
        let there = try XCTUnwrap(TripStayPlan.position(at: 700, day: d, leg: leg))
        XCTAssertEqual(there.lat, 48.37, accuracy: 1e-9)
        XCTAssertNil(TripStayPlan.position(at: 600, day: day(0, [block("day", [stop(2)])]), leg: leg))
    }

    func testADayTripSaysTheWayThereAndBack() throws {
        func anchor(_ times: String) throws -> TripDayAnchor {
            try JSONDecoder().decode(TripDayAnchor.self, from: Data("""
            {"lat":48.2,"lon":11.1,"label":"Beispielheim","radiusM":null,"travelMinutes":45\(times)}
            """.utf8))
        }
        XCTAssertEqual(TripStayPlan.dayTripLine(try anchor(",\"departMinutes\":540,\"returnMinutes\":1050")),
                       "hin 09:00 bis 09:45 · zurück ab 17:30")
        XCTAssertEqual(TripStayPlan.dayTripLine(try anchor("")), "je 45 min hin und zurück")
    }

    func testAPinReasonReadsBackAndAnUnknownOneIsNone() throws {
        let json = """
        {"rowId":7,"kind":"appointment","label":"Beispieltrattoria","startMinutes":1200,"durationMinutes":90,
         "travelMinutes":0,"bufferMinutes":20,"lat":null,"lon":null,"blockId":null,"spotRef":"node:1",
         "pinReason":"reservation"}
        """
        let fix = try JSONDecoder().decode(TripFixpoint.self, from: Data(json.utf8))
        XCTAssertEqual(fix.reason, .reservation)
        XCTAssertTrue(fix.isVisit)
        XCTAssertNil(TripPinReason(raw: "guess"))
        XCTAssertNil(TripPinReason(raw: nil))
    }

    func testATapRightAfterASwipeIsTheSwipe() {
        let now = Date()
        XCTAssertFalse(TripSwipeToDelete.justSwiped(nil, now: now))
        XCTAssertTrue(TripSwipeToDelete.justSwiped(now.addingTimeInterval(-0.2), now: now))
        XCTAssertFalse(TripSwipeToDelete.justSwiped(now.addingTimeInterval(-1), now: now))
    }

    func testAnOutingsDragIdCarriesItsDayAndWindow() {
        let window = TripStayPlan.excursionDragId(dayIndex: 2, excursionId: "ab12cd34")
        XCTAssertEqual(TripStayPlan.excursion(fromDragId: window)?.dayIndex, 2)
        XCTAssertEqual(TripStayPlan.excursion(fromDragId: window)?.excursionId, "ab12cd34")
        let wholeDay = TripStayPlan.excursionDragId(dayIndex: 0, excursionId: nil)
        XCTAssertEqual(TripStayPlan.excursion(fromDragId: wholeDay)?.dayIndex, 0)
        XCTAssertNil(TripStayPlan.excursion(fromDragId: wholeDay)?.excursionId)
        XCTAssertNil(TripStayPlan.excursion(fromDragId: "trip-stop:4"))
    }
}
