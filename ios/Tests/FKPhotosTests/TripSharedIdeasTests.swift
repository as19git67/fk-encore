import XCTest
@testable import FKPhotosLib

/// A trip that comes back to a town shows the town's ideas at every
/// stay there (`place-ideas.ts`): the second stay lists the ideas of the
/// first next to its own.
final class TripSharedIdeasTests: XCTestCase {
    private func idea(_ ref: String, _ name: String) -> TripCandidate {
        TripCandidate(osmRef: ref, name: name, lat: 48.37, lon: 10.9, category: "museum",
                      dwellMinutes: 60, score: 10, reasons: [], origin: "manual", note: nil,
                      sourceUrl: nil, unmatched: nil, title: nil, localName: nil, wikipediaUrl: nil,
                      photoStop: nil)
    }

    private func leg(pool: [TripCandidate], shared: [TripCandidate]?) -> TripLeg {
        var leg = TripLeg(id: 3, position: 2, title: "Musterstadt",
                          anchor: TripCoordinate(lat: 48.37, lon: 10.9), anchorRadiusM: nil, anchorLabel: nil,
                          arriveMinutes: nil, mode: "foot", regionDb: "nom_test", awaitingRegion: false,
                          startDate: nil, days: [], pool: pool)
        leg.sharedIdeas = shared
        return leg
    }

    func testAStayShowsItsOwnIdeasThenTheSharedOnes() {
        let own = idea("node:1", "Beispielturm")
        let shared = idea("node:2", "Beispielmuseum")
        let stay = leg(pool: [own], shared: [shared])
        XCTAssertEqual(stay.ideas.map(\.osmRef), ["node:1", "node:2"])
        XCTAssertEqual(TripOpenSpots.open(of: stay).count, 2)
        XCTAssertEqual(Set(stay.spotChoices.map(\.osmRef)), ["node:1", "node:2"])
    }

    func testAnOlderServerWithoutSharedIdeasStillDecodes() {
        XCTAssertEqual(leg(pool: [idea("node:1", "Beispielturm")], shared: nil).ideas.count, 1)
    }
}
