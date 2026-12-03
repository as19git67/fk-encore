import Foundation

/// The plan as `trip-planner` returns it. Field names mirror the JSON
/// exactly, so a change on the server surfaces as a decode failure in
/// the tests rather than as a screen that quietly shows nothing.
///
/// The shape is the concept's (documentation/ios-urlaubsplanung.md): a trip is a
/// list of **legs** (§4.2), each with its own anchor and pool; a leg has
/// **days**; a day has **blocks**, and a block has **stops**. A day also
/// carries the hard times that frame it (§4.4) and a flag saying whether
/// it has been planned down to spots yet (§4.3).

struct TripPlan: Codable, Identifiable, Sendable {
    let id: Int
    let ownerId: Int
    let title: String?
    /// How the trip is planned — pace, group, interests. Changeable
    /// after the fact through `PATCH …/settings`; decoded leniently
    /// because it is a free-form object on the server and an older plan
    /// may carry fields this build has not learned about.
    let constraints: TripConstraints?
    var legs: [TripLeg]
    /// Where the trip sets off from and returns to (§22.7), or nil
    /// while nobody said. Optional so an older server still decodes.
    var home: TripHome? = nil

    enum CodingKeys: String, CodingKey {
        case id, ownerId, title, constraints, legs, home
    }
}

/// The far end of the way there and the way home (§22.7).
struct TripHome: Codable, Sendable, Equatable {
    let lat: Double
    let lon: Double
    let label: String?

    var displayLabel: String { label ?? "Zuhause" }
}

/// Where the person lives, said once and copied into every new trip
/// (§22.7). The trip's own home is `TripPlan.home`; this is what it
/// starts as.
enum TripUserHome {
    private struct Response: Codable { let home: TripHome? }
    private struct Body: Encodable {
        var lat: Double? = nil
        var lon: Double? = nil
        var label: String? = nil
        var clear: Bool? = nil
    }

    static func load() async -> TripHome? {
        let response: Response? = try? await APIClient.shared.get("/trip-planner/home")
        return response?.home
    }

    static func save(_ place: TripPlace) async throws -> TripHome? {
        let response: Response = try await APIClient.shared.patch(
            "/trip-planner/home",
            body: Body(lat: place.latitude, lon: place.longitude, label: place.name))
        return response.home
    }

    static func clear() async throws {
        let _: Response = try await APIClient.shared.patch("/trip-planner/home", body: Body(clear: true))
    }
}

/// The settings a trip was planned with.
extension TripPlan {
    /// Whether this trip's stays start with an empty list of ideas.
    var isIdeasTrip: Bool { constraints?.ideas == true }
    /// The vote ring, the fairness and „Damit neu planen“ (stage 7).
    var isVoting: Bool { constraints?.isVoting ?? true }
}

extension TripConstraints {
    /// Off on a trip of ideas unless somebody switched it on; on for a
    /// trip from before, whose votes were already in use.
    var isVoting: Bool { voting ?? (ideas != true) }
}

struct TripConstraints: Codable, Sendable {
    var pace: String?
    var categories: [String]?
    var interests: [String]?
    var maxWalkMinutes: Int?
    var group: Group?
    /// A trip whose stays start with an empty list (ideas plan,
    /// stage 1): the app says "Ideen" for the stay's list, and nothing
    /// in it was put there by the planner. Absent on trips from before.
    var ideas: Bool?
    /// Whether the travellers vote on the list (ideas plan, stage 7).
    /// Absent means the default: off on a trip of ideas, on before.
    var voting: Bool?

    struct Group: Codable, Sendable {
        var withChildren: Bool?
        var limitedMobility: Bool?
    }
}

struct TripLeg: Codable, Identifiable, Sendable {
    let id: Int
    let position: Int
    let title: String?
    let anchor: TripCoordinate
    /// Set when the anchor is a zone rather than an address (§4.2): the
    /// planner reckons with the centroid and this says how far the real
    /// base may sit from it. The UI must not show a zone as a pin.
    let anchorRadiusM: Int?
    /// What the anchor is called — "Hotel Beispielhof", "Beispielstraße
    /// 1". Distinct from `title`, which names the city. Optional so a
    /// response from an older server still decodes.
    let anchorLabel: String?
    /// When the group reaches this city, in minutes past midnight. The
    /// start of the leg's *first* day only.
    let arriveMinutes: Int?
    let mode: String
    let regionDb: String
    /// True while this leg has its frame and no spots because its
    /// OpenStreetMap region is still being imported (§4.3). Optional so
    /// a response from an older server still decodes.
    let awaitingRegion: Bool?
    /// Where the local model's order of this stay's pool stands:
    /// "pending", "running", "done" or "failed" (ranking plan, stage 3).
    /// Optional so an older server still decodes; `var` with a default
    /// so the memberwise initialisers of the tests need not name it.
    var curation: String? = nil
    /// "YYYY-MM-DD", or nil when the trip has no dates yet.
    let startDate: String?
    var days: [TripDay]
    /// Scored candidates not placed in any day — the working set the
    /// whole replanning mechanic turns on (§5), and at trip resolution
    /// the actual planning result (§4.3).
    let pool: [TripCandidate]
    /// The ideas of the other stays at the same place (`place-ideas.ts`):
    /// a trip that comes back to a town shows its ideas at every stay
    /// there. They stay the other stay's; the server finds them there
    /// whatever acts on them. Nil from an older server and when none.
    var sharedIdeas: [TripCandidate]? = nil
    /// Does the open part of the stay fit its coming days (stage 8)?
    /// Only on a trip of ideas; nil elsewhere and from an older server.
    var capacity: TripStayCapacity? = nil
    /// "stay" for a place the group is based at, "transit" for the
    /// journey between two of them (§22.7). Nil from an older server,
    /// which only ever had stays.
    var kind: String? = nil
    /// Where a journey sets off from — the previous leg's base. Its
    /// `anchor` is where it arrives.
    var origin: TripLegOrigin? = nil
    /// When a journey sets off on its first day, and arrives on its
    /// last, in minutes past midnight.
    var departMinutes: Int? = nil
    var endMinutes: Int? = nil
    /// The quarters travel along (§21.3): a port day on a cruise, whose
    /// anchor is the pier and whose departure is "Alle an Bord". Nil
    /// from an older server.
    var quartersAboard: Bool? = nil
    var tenderPort: Bool? = nil

    var transportMode: TripTransportMode { TripTransportMode(raw: mode) }

    /// Every idea this stay shows: its own, then the shared ones.
    var ideas: [TripCandidate] { pool + (sharedIdeas ?? []) }

    /// Is this the journey between two legs rather than a place (§22.7)?
    var isTransit: Bool { kind == "transit" }

    /// The sea between two ports (§21.3): a journey by ship, shown as
    /// days aboard rather than as "unterwegs".
    var isAboard: Bool { isTransit && transportMode == .ship }

    /// A journey one can stop on: within a day, by car, bike or on
    /// foot. The same rule as `isStoppableJourney` on the server.
    var isStoppable: Bool {
        isTransit && days.count == 1 && [.car, .bike, .foot].contains(transportMode)
    }

    /// What is planned on the way of a journey, in order.
    var stopsOnTheWay: [TripStop] {
        days.flatMap { $0.blocks.flatMap(\.stops) }
    }

    /// Is this fixed time one of the two the journey writes for
    /// itself — the departure on its first day, the arrival on its
    /// last (§22.7)? They are the journey's frame and are changed in
    /// its editor; taking one off the day would only have the next
    /// re-plan write it back. The same rule the server applies.
    func isJourneyEnd(_ fix: TripFixpoint, dayIndex: Int) -> Bool {
        guard isTransit else { return false }
        if dayIndex == 0, fix.kind == "appointment", fix.startMinutes == departMinutes { return true }
        return dayIndex == days.count - 1 && fix.isDeparture && fix.startMinutes == endMinutes
    }

    /// Is this fixed time the departure a journey without times wrote
    /// on the last day of a stay (`journeyDeparture` in aboard.ts): a
    /// departure at the base itself? The same rule the server uses to
    /// find it again.
    func isJourneyDeparture(_ fix: TripFixpoint, dayIndex: Int) -> Bool {
        guard !isTransit, dayIndex == days.count - 1, fix.isDeparture else { return false }
        return fix.lat == anchor.lat && fix.lon == anchor.lon
    }

    /// Every spot of this leg a fixed appointment can be for — the ones
    /// already planned on a day and the candidates — once each, by
    /// name. The ticket for the tower is for a spot the trip knows.
    var spotChoices: [TripSpotChoice] {
        var seen = Set<String>()
        var out: [TripSpotChoice] = []
        for day in days {
            for block in day.blocks {
                for stop in block.stops where seen.insert(stop.osmRef).inserted {
                    out.append(TripSpotChoice(osmRef: stop.osmRef, name: stop.displayName,
                                              plannedOn: "Tag \(day.dayIndex + 1) · \(block.label)"))
                }
            }
        }
        for candidate in ideas where seen.insert(candidate.osmRef).inserted {
            out.append(TripSpotChoice(osmRef: candidate.osmRef, name: candidate.displayName, plannedOn: nil))
        }
        return out.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    /// The name of a spot of this leg, wherever it sits.
    func spotName(_ osmRef: String) -> String? {
        spotChoices.first { $0.osmRef == osmRef }?.name
    }

    /// Where in the itinerary the time this fixed time shows is changed
    /// (stage 3), or nil for an ordinary appointment the day owns.
    func itineraryFocus(for fix: TripFixpoint, dayIndex: Int) -> TripItineraryFocus? {
        if isJourneyEnd(fix, dayIndex: dayIndex) { return .leg(id) }
        if isJourneyDeparture(fix, dayIndex: dayIndex) { return .journeyAfter(legId: id) }
        return nil
    }

    /// What a day of the journey holds, in one line (§22.7, §21.3):
    /// from the departure on the first day, up to the arrival on the
    /// last, the whole day in between — or both on a day's journey.
    func journeyDayLine(dayIndex: Int) -> String? {
        guard isTransit, let departMinutes, let endMinutes else { return nil }
        let origin = self.origin?.label ?? "Start"
        let from = TripClock.format(departMinutes)
        let to = TripClock.format(endMinutes)
        let first = dayIndex == 0
        let last = dayIndex == days.count - 1
        switch (first, last) {
        case (true, true): return "\(from) Abfahrt \(origin) · \(to) Ankunft \(anchorTitle)"
        case (true, false): return "Ab \(from), Abfahrt \(origin)"
        case (false, true): return "Bis \(to), Ankunft \(anchorTitle) — danach beginnt der nächste Aufenthalt"
        case (false, false): return "Den ganzen Tag"
        }
    }

    /// "10:00 → 16:00", or with dates when it takes more than a day.
    var transitWindowText: String? {
        guard isTransit, let departMinutes, let endMinutes else { return nil }
        let from = TripClock.format(departMinutes)
        let to = TripClock.format(endMinutes)
        guard days.count > 1, let first = date(ofDayIndex: 0),
              let last = date(ofDayIndex: days.count - 1) else { return "\(from) → \(to)" }
        return "\(first) \(from) → \(last) \(to)"
    }

    /// Where every day of this leg starts and ends (§4.2): the hotel,
    /// the campsite, the friends' address. Falls back to the leg's own
    /// name, which for a trip anchored on a city centre is the truest
    /// thing there is to say.
    var anchorTitle: String {
        if let anchorLabel, !anchorLabel.isEmpty { return anchorLabel }
        return displayTitle
    }

    /// Is this leg waiting for its maps? Absent means no — an older
    /// server that never had the flag never had a waiting leg either.
    var isAwaitingRegion: Bool { awaitingRegion == true }

    /// Is the local model still putting this stay's candidates in order?
    /// The list is usable meanwhile; it re-sorts when the order lands.
    var isBeingSorted: Bool { curation == "pending" || curation == "running" }

    /// What to call this stay. Never invents a name for a leg nobody
    /// named (§15.3) — it says which one it is instead.
    var displayTitle: String {
        if let title, !title.isEmpty { return title }
        return "Aufenthalt \(position + 1)"
    }
}

/// Where a journey sets off from (§22.7).
struct TripLegOrigin: Codable, Sendable, Equatable {
    let lat: Double
    let lon: Double
    let label: String?
}

struct TripDay: Codable, Identifiable, Sendable {
    let id: Int
    let dayIndex: Int
    /// False while the day is still only at trip resolution: it has its
    /// frame but no stops yet (§4.3).
    let detailed: Bool
    /// Why this day is empty on purpose (§7.2's buffer day), or nil for
    /// every ordinary day. A day that is simply empty looks like one
    /// the planner failed to fill; only the sentence tells them apart.
    var bufferReason: String?
    var blocks: [TripBlock]
    let fixpoints: [TripFixpoint]
    /// Where this day happens when it is a day trip (§4.5) — nil for
    /// every ordinary day, which stays at the quarters. Optional so a
    /// response from an older server still decodes.
    var anchor: TripDayAnchor?
    /// Breaks on a day of ideas (ideas plan, stage 4): a label and
    /// minutes at a place in the day's line, no venue.
    var breaks: [TripDayBreak]? = nil
    /// The day of ideas on the clock, computed by the server from the
    /// order, the ways and the opening hours. Nil on other trips.
    var window: TripDayWindow? = nil
    var plannedMinutes: Int? = nil
    var waitMinutes: Int? = nil
    var freeMinutes: Int? = nil
    var overrunMinutes: Int? = nil
    /// Day trips with a time window inside this day, earliest first
    /// (`trip-planner/excursions.ts`). Each is planned in its own block.
    var excursions: [TripExcursion]? = nil

    /// True when the day was kept free rather than left unplanned.
    var isBuffer: Bool { !(bufferReason ?? "").isEmpty }

    /// The excursion a block of this day is planned in, or nil for the
    /// day at the quarters.
    func excursion(ofBlock blockId: String) -> TripExcursion? {
        excursions?.first { $0.blockId == blockId }
    }
}

/// Half a day in Seestadt: leave the quarters at 10:00, start back at
/// 13:00, the rest of the day at home (Anton, 10./11.11.).
struct TripExcursion: Codable, Identifiable, Sendable, Equatable {
    let id: String
    let lat: Double
    let lon: Double
    let label: String?
    let radiusM: Int?
    /// When the group leaves the quarters, minutes past midnight.
    let departMinutes: Int
    /// When they start back from the destination.
    let returnMinutes: Int
    /// One way, computed by the server from the stay's mode: from the
    /// quarters, or from the excursion before for one with `from`.
    let travelMinutes: Int
    /// The excursion of the same day this one goes on from, without the
    /// way back in between (Mock 18). Nil: from the quarters.
    var from: String? = nil
    /// Back to the quarters from here; 0 when the chain goes on from
    /// here. Nil from a server before chains: the way there.
    var backMinutes: Int? = nil
    /// Going on here straight from the excursion before would be shorter
    /// than the way back and out again (Anton, 13.11.); the server says so.
    var linkSuggestion: TripExcursionLinkSuggestion? = nil

    var blockId: String { "excursion:\(id)" }
    var coordinate: TripCoordinate { TripCoordinate(lat: lat, lon: lon) }

    var displayName: String {
        let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed?.isEmpty == false ? trimmed! : "Ausflug"
    }

    var title: String { label.map { "Ausflug nach \($0)" } ?? "Ausflug" }

    /// "Abfahrt 10:00 · zurück 13:00 · je 40 min Fahrt".
    var line: String {
        "Abfahrt \(TripClock.format(departMinutes)) · zurück \(TripClock.format(returnMinutes))"
            + (travelMinutes > 0 ? " · je \(TripClock.duration(travelMinutes)) Fahrt" : "")
    }

    /// When they are back at the quarters.
    var backHomeMinutes: Int { returnMinutes + (backMinutes ?? travelMinutes) }

    /// When they arrive at the destination.
    var arriveMinutes: Int { departMinutes + travelMinutes }
}

/// "Von Seestadt direkt weiter: 9 min statt 59".
struct TripExcursionLinkSuggestion: Codable, Sendable, Equatable {
    /// The excursion to go on from.
    let from: String
    /// The hop between the two destinations.
    let hopMinutes: Int
    /// Back to the quarters from the one before and out again.
    let viaQuartersMinutes: Int

    var savedMinutes: Int { max(0, viaQuartersMinutes - hopMinutes) }
}

/// "Mittag", 60 minutes, after the second stop (ideas plan, stage 4).
struct TripDayBreak: Codable, Identifiable, Sendable, Equatable {
    let id: String
    let label: String
    let minutes: Int
    let blockId: String
    /// Where in the block's line, counting stops and breaks from zero.
    let position: Int
    var etaMinutes: Int? = nil
}

/// The part of the day its spots block holds, minutes past midnight.
struct TripDayWindow: Codable, Sendable, Equatable {
    let startMinutes: Int
    let endMinutes: Int
    var minutes: Int { max(0, endMinutes - startMinutes) }
}

/// A day trip's destination (§4.5).
///
/// Three days in one Airbnb, one of them in Pisa: the quarters never
/// move, so it is one leg — only the day goes somewhere else.
struct TripDayAnchor: Codable, Sendable, Equatable {
    let lat: Double
    let lon: Double
    /// What the traveller calls it. Nil when nobody named it.
    let label: String?
    /// How far the planner looked around it, when the day said.
    let radiusM: Int?
    /// Getting there from the quarters, one way. Computed by the server
    /// from both anchors and the mode — a second travel model in the
    /// app would be a second set of answers.
    let travelMinutes: Int
    /// When the group sets off, minutes past midnight, or nil when
    /// nobody said. Optional so a response from an older server still
    /// decodes.
    var departMinutes: Int?
    /// When they start back from there.
    var returnMinutes: Int?
    /// What the drive has to go round, when the straight line crosses a
    /// lake (§4.5). Nil for an ordinary drive — and for a plan made
    /// before the planner could see water at all, which is why it is
    /// optional rather than a name and an empty string.
    var waterAround: String?

    var coordinate: TripCoordinate { TripCoordinate(lat: lat, lon: lon) }

    /// What to call it: the name, or the plain fact that it is
    /// elsewhere. Never invented (§15.3).
    var displayName: String {
        let trimmed = label?.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed?.isEmpty == false ? trimmed! : "Auswärts"
    }

    /// "Pisa · 8:00–17:00" when the traveller named the hours,
    /// "Pisa · 2 h 20 hin und zurück" when only the estimate exists.
    ///
    /// The named hours win because they are known rather than guessed:
    /// without a routing engine the drive is arithmetic on a straight
    /// line (§12), and somebody who has looked it up knows better. The
    /// estimate stays for the days nobody typed an hour into — it is
    /// still the half that explains why the day is shorter.
    var summary: String {
        if let hours = plannedHours { return "\(displayName) · \(hours)" }
        guard travelMinutes > 0 else { return displayName }
        return "\(displayName) · \(TripClock.duration(travelMinutes * 2)) hin und zurück"
    }

    /// "8:00–17:00", "ab 8:00", "zurück 17:00" — whichever halves were
    /// said. Nil when neither was.
    var plannedHours: String? {
        switch (departMinutes, returnMinutes) {
        case let (departure?, back?):
            return "\(TripClock.format(departure))–\(TripClock.format(back))"
        case let (departure?, nil):
            return "ab \(TripClock.format(departure))"
        case let (nil, back?):
            return "zurück \(TripClock.format(back))"
        case (nil, nil):
            return nil
        }
    }

    /// What the outing costs the day, under its name in the frame band.
    ///
    /// The named hours when they exist, the estimated drive otherwise —
    /// and the estimate says that it is one. A number that looks
    /// measured and is not is the reason the hours exist at all.
    var costLine: String {
        if let hours = plannedHours { return hours }
        guard travelMinutes > 0 else { return "Am Quartier" }
        // Why the drive is longer than the map looks: the estimate has
        // no route in it, and a lake in the way is the one case where
        // that is visibly, embarrassingly wrong unless it is said
        // (§4.5). Naming it turns "why two hours for twenty
        // kilometres?" into an answer.
        let round = "Hin und zurück \(TripClock.duration(travelMinutes * 2)) (geschätzt)"
        guard let waterAround, !waterAround.isEmpty else { return round }
        return "\(round) — um den \(waterAround) herum"
    }

    /// The outing as the place picker knows it, so re-opening the sheet
    /// shows what the day already says instead of an empty search field.
    ///
    /// An outing nobody named comes back as "Auswärts" — the word the
    /// day card already shows for it, so saving it again writes nothing
    /// the traveller has not been reading all along.
    var place: TripPlace {
        TripPlace(name: displayName, subtitle: nil, latitude: lat, longitude: lon)
    }

    /// When the first block can begin: the departure plus the drive.
    ///
    /// Shown next to the hour the traveller typed so the remaining
    /// guess is visible rather than buried in a shorter afternoon.
    var arrivalMinutes: Int? {
        guard let departure = departMinutes, travelMinutes > 0 else { return nil }
        return departure + travelMinutes
    }
}

struct TripBlock: Codable, Identifiable, Sendable {
    /// The template id ("morning"), unique within a day — a block is a
    /// label plus a budget, not a fixed enumeration (§4.1).
    let id: String
    let rowId: Int
    let label: String
    let kind: String
    let budgetMinutes: Int
    /// Travel plus dwell actually used. Never exceeds the budget.
    let usedMinutes: Int
    /// Where the block sits on the day's notional clock, in minutes past
    /// midnight (§8.3). Null for plans written before the frame time was
    /// kept — the slider then has nothing to show for that day, which is
    /// more honest than a guessed hour.
    let startMinutes: Int?
    var stops: [TripStop]
    /// The branches this block is split into (§6.5). Empty whenever the
    /// group is together, which is every block until somebody
    /// separates — so a card that knows nothing about splits still
    /// reads the day correctly.
    var branches: [TripBranch]?
    /// Minutes of an earlier block's overrun that land in this one, so
    /// how much later it begins than the day's shape says (§4.7). Nil
    /// for a plan from a server that did not yet carry them, which
    /// reads the same as a day where nothing ran over.
    var carriedInMinutes: Int?

    /// A meal block holds time and a rough area, not a venue (§10.3).
    var isMeal: Bool { kind == "meal" }

    /// True when this block's people are walking in more than one
    /// direction (§6.5).
    var isSplit: Bool { !(branches ?? []).isEmpty }

    /// When the block ends, if it has an hour at all.
    var endMinutes: Int? { startMinutes.map { $0 + budgetMinutes } }

    /// How much later this block begins because an earlier one ran over.
    var startsLateMinutes: Int { max(0, carriedInMinutes ?? 0) }

    /// How far this block runs past its own end: a stop somebody
    /// planned that the block is too short for (§4.7). The next block
    /// inherits exactly these minutes, which is why the budget is where
    /// the block was *meant* to end rather than a wall.
    var overrunMinutes: Int { max(0, startsLateMinutes + usedMinutes - budgetMinutes) }

    /// "ca. 3 h von 3,5 h" — the utilisation line under a block (§8.3).
    var utilisation: Double {
        budgetMinutes > 0 ? Double(usedMinutes) / Double(budgetMinutes) : 0
    }
}

/// The nine categories the region search knows, in words.
///
/// Needed because a pool full of rows reading "Unbenannter Ort" is
/// unusable: OpenStreetMap has no name for a great many viewpoints and
/// not a few attractions, and after the prominence rule those are
/// exactly the unnamed things that still deserve a place in a day. The
/// name is genuinely missing and is never invented (§15.3) — but "ein
/// Aussichtspunkt" is what the data actually says, and it is the
/// difference between a list you can read and eleven identical lines.
enum TripCategory {
    private static let labels: [String: String] = [
        "sight": "Sehenswürdigkeit",
        "museum": "Museum",
        "viewpoint": "Aussichtspunkt",
        "worship": "Kirche oder Tempel",
        "theatre": "Theater oder Kino",
        "food": "Essen",
        "cafe": "Café",
        "essentials": "Alltägliches",
        "outdoors": "Park oder Natur",
        "zoo": "Zoo oder Tierpark",
        "bath": "Bad oder Therme",
        "market": "Markt",
        "producers": "Hofladen oder Erzeuger",
        // A spot whose way is the point (§4.7).
        "route": "Strecke",
    ]

    /// The kinds a person can give a spot afterwards, in the order the
    /// menu lists them: what you go to see, then what you go to eat,
    /// then what you only need. A route is not among them — its kind
    /// belongs to its course (`idea-category.ts`).
    static let pickable = [
        "sight", "museum", "viewpoint", "worship", "theatre", "outdoors",
        "zoo", "bath", "market", "producers", "food", "cafe", "essentials",
    ]

    static func label(_ id: String) -> String {
        labels[id] ?? id
    }

    /// What to call a place OpenStreetMap left unnamed.
    ///
    /// Says which of the two it is — "ein Aussichtspunkt" reads as a
    /// description, "Aussichtspunkt" as a name — so nobody mistakes it
    /// for something the data provided.
    static func unnamed(_ id: String) -> String {
        labels[id].map { "\($0), ohne Namen" } ?? "Unbenannter Ort"
    }

    static let symbols: [String: String] = [
        "sight": "building.columns",
        "museum": "building.columns",
        "viewpoint": "binoculars",
        "worship": "building.2",
        "theatre": "theatermasks",
        "food": "fork.knife",
        "cafe": "cup.and.saucer",
        "essentials": "cart",
        "outdoors": "tree",
        "zoo": "pawprint",
        "bath": "figure.pool.swim",
        "market": "basket",
        "producers": "leaf",
        "route": "figure.hiking",
    ]

    static func symbol(_ id: String) -> String {
        symbols[id] ?? "mappin"
    }
}

struct TripStop: Codable, Identifiable, Sendable {
    let rowId: Int
    let osmRef: String
    let name: String?
    let lat: Double
    let lon: Double
    let category: String
    let dwellMinutes: Int
    let travelFromPrevious: TripTravel
    /// planned | done | skipped — anything but `planned` is past and is
    /// never moved by a redistribution (§5).
    var status: String
    /// Pinned stops are fixed points: kept where they are (§8.4).
    let pinned: Bool
    /// Why it was saved and where from, carried over from the pool
    /// entry when a find was planned (§9.2). Optional so a response
    /// from an older server still decodes.
    let note: String?
    let sourceUrl: String?
    /// What the group calls it, when they have renamed it (§10.4). Not
    /// a correction of the map: `name` stays what OpenStreetMap says.
    let title: String?
    /// The name on the sign, when `name` is not it — Tokyo, Jerusalem
    /// (§10.4). Null wherever the two are the same.
    let localName: String?
    /// The Wikipedia article, where OpenStreetMap knows of one.
    let wikipediaUrl: String?
    /// Marked as a spot you come to for the light (§7.3). Optional so a
    /// response from an older server still decodes.
    let photoStop: Bool?
    /// "Warum hier?" (§8.3): the scoring's reasons, copied from the
    /// pool entry when the spot was placed. Optional so a response from
    /// an older server, which left them on the pool, still decodes.
    var reasons: [String]? = nil
    /// Where it finishes, when that is not where it starts (§4.7). Nil
    /// for the ordinary point, and for a plan from an older server.
    var extent: TripSpotExtent? = nil
    /// The picture on the card (candidate ranking, stage 2): Wikipedia's
    /// main image, Wikidata's, or one taken close by. Nil where there is
    /// none, and from an older server.
    var image: TripRoutePhoto? = nil
    /// What the place is, with its source (candidate ranking, stage 4).
    var description: TripSpotDescription? = nil
    /// One short German sentence about it, made from the description;
    /// nil until the server made one, and from an older server.
    var summary: String? = nil
    /// What this stop walks past on its way (§4.7): spots that lie on a
    /// route and are therefore seen without being planned. Nil or empty
    /// for every ordinary stop.
    var passes: [TripPassedSpot]? = nil
    /// When it was ticked off, as an ISO timestamp (§8.5): the arrival
    /// for a tick the geofence gave, the tap for one by hand. Nil while
    /// it is open, and from an older server.
    var doneAt: String? = nil

    /// Muss / Will / Wenn Zeit, carried from the idea (ideas plan, stage 3).
    var priority: String? = nil
    var openingHours: String? = nil
    /// Its opening hours say closed on the date of its day.
    var closedThatDay: Bool? = nil
    /// When the visit begins, estimated from the order (stage 4).
    var etaMinutes: Int? = nil
    /// Minutes waited at the door before it.
    var waitMinutes: Int? = nil
    /// At this hour it is not open for the whole visit, or the ticket is missed.
    var outsideHours: Bool? = nil
    /// The mode picked in "Weg" for the way here; nil for the stay's own.
    var wayMode: String? = nil
    /// "hand" or "fill" (stage 8): "fill" is a soft stop "Tag füllen"
    /// put there, which goes back to the open spots if the day does not
    /// reach it. Nil from an older server, which only had hand stops.
    var placedBy: String? = nil

    var id: Int { rowId }
    var isPhotoStop: Bool { photoStop == true }
    var ideaPriority: TripIdeaPriority { TripIdeaPriority(raw: priority) }
    /// Put on the day by "Tag füllen", not by hand ("von der App").
    var isSoft: Bool { placedBy == "fill" }
    /// "10:42" on this phone's clock, for a stop that is done and knows
    /// when. The row says it next to the tick: a day that moved a stop
    /// into the morning should say why it is there.
    var doneTime: String? {
        guard stopStatus == .done, let doneAt, let date = TripInstant.parse(doneAt) else { return nil }
        return TripClock.format(TripDayTimeline.minutesOfDay(date))
    }
    var stopStatus: TripStopStatus { TripStopStatus(raw: status) }
    var coordinate: TripCoordinate { TripCoordinate(lat: lat, lon: lon) }
    /// What to show when OpenStreetMap has no name for the place. Never
    /// invented — an unnamed spot says so (§15.3), in the words of what
    /// it is rather than as eleven identical lines. A title the group
    /// gave it wins: they chose it precisely to recognise the place.
    var displayName: String { title ?? name ?? TripCategory.unnamed(category) }
}

struct TripTravel: Codable, Sendable {
    let minutes: Int
    let distanceM: Int
    let travelClass: String

    var symbolName: String {
        switch travelClass {
        case "short_walk", "long_walk": return "figure.walk"
        default: return "tram"
        }
    }
}

struct TripFixpoint: Codable, Identifiable, Sendable, Equatable {
    let rowId: Int
    let kind: String
    let label: String
    /// Minutes past midnight, local to the leg. 18:40 is 1120.
    let startMinutes: Int
    let durationMinutes: Int
    let travelMinutes: Int
    let bufferMinutes: Int
    let lat: Double?
    let lon: Double?
    /// The block this fixpoint frames and the spot that block is for
    /// (§7.3) — an accepted evening outing. Nil for an ordinary
    /// appointment, and for a plan from a server that did not know.
    var blockId: String?
    var spotRef: String?
    /// Why a booked visit has its time (stage 3): ticket, light,
    /// reservation, event, departure. Nil for any other fixed time and
    /// from an older server.
    var pinReason: String? = nil

    var id: Int { rowId }
    var reason: TripPinReason? { TripPinReason(raw: pinReason) }
    /// True for the frame of a block: shown on the block as its hours,
    /// not in the band of fixed times — one place for one outing.
    var framesBlock: Bool { blockId != nil && spotRef != nil }
    /// True for a booked visit: an appointment for one spot of the trip
    /// (the ticket for the tower at 14:00). The plan puts that spot at
    /// this hour, pinned, and nowhere else.
    var isVisit: Bool { !isDeparture && spotRef != nil && blockId == nil }
    /// True when this fixed time holds its spot in place — a frame or a
    /// booked visit. That spot is not moved or sent back on its own.
    var holdsSpot: Bool { framesBlock || isVisit }
    /// "20:10–21:00" — the window the framed block is planned for.
    var windowText: String {
        "\(TripClock.format(startMinutes))–\(TripClock.format(startMinutes + durationMinutes))"
    }
    /// After an appointment the day goes on; after a departure it is
    /// over (§4.4).
    var isDeparture: Bool { kind == "departure" }
    var startsAt: String { TripClock.format(startMinutes) }
}

/// A spot an appointment can be for (§4.4): planned on a day or still a
/// candidate. `plannedOn` says where it is now, so the list answers
/// "is that the one already on Tuesday?" without a second screen.
struct TripSpotChoice: Identifiable, Hashable, Sendable {
    let osmRef: String
    let name: String
    let plannedOn: String?

    var id: String { osmRef }
}

struct TripCandidate: Codable, Identifiable, Sendable {
    /// The reason the server gives every place somebody added
    /// (`MANUAL_REASON` in trip-planner/candidates.ts).
    static let manualReason = "von euch hinzugefügt"

    let osmRef: String
    let name: String?
    let lat: Double
    let lon: Double
    let category: String
    let dwellMinutes: Int
    let score: Double
    /// Why this scored as it did, in plain language — the "Warum hier?"
    /// the concept insists on (§3.8, §8.3).
    let reasons: [String]
    /// search | manual — found by the planner, or brought in by a person
    /// (§9.2). Optional so a response from an older server still decodes.
    let origin: String?
    /// Why somebody saved it, in their words. "Beste Pastéis laut Blog"
    /// matters more than the name when you are choosing what to do with
    /// an afternoon (§9.2).
    let note: String?
    /// Where it came from — the article, the map link (§9.2).
    let sourceUrl: String?
    /// True when no OSM entry matched: opening hours and category are
    /// unknown rather than known-and-boring (§10.4).
    let unmatched: Bool?
    /// See `TripStop.title`.
    let title: String?
    /// See `TripStop.localName`.
    let localName: String?
    /// See `TripStop.wikipediaUrl`.
    let wikipediaUrl: String?
    /// See `TripStop.photoStop`.
    let photoStop: Bool?
    /// See `TripStop.extent`.
    var extent: TripSpotExtent? = nil
    /// See `TripStop.image`.
    var image: TripRoutePhoto? = nil
    /// What the place is, with its source (candidate ranking, stage 4).
    var description: TripSpotDescription? = nil
    /// One short German sentence about it, made from the description;
    /// nil until the server made one, and from an older server.
    var summary: String? = nil

    /// Muss / Will / Wenn Zeit (ideas plan, stage 3).
    var priority: String? = nil
    /// OpenStreetMap's opening_hours, unverified.
    var openingHours: String? = nil
    /// Dates of the stay on which it is closed.
    var closedOn: [String]? = nil
    /// "Mo 7.9. 14:00" when a booked visit holds it.
    var ticket: String? = nil

    var id: String { osmRef }
    var isPhotoStop: Bool { photoStop == true }
    var isManual: Bool { origin == "manual" }
    var ideaPriority: TripIdeaPriority { TripIdeaPriority(raw: priority) }
    var displayName: String { title ?? name ?? TripCategory.unnamed(category) }
    var coordinate: TripCoordinate { TripCoordinate(lat: lat, lon: lon) }
}

/// One stretch of a day in which the light is worth a word (§7.3).
struct TripLightWindow: Codable, Sendable, Equatable {
    /// golden | blue | harsh.
    let kind: String
    /// Minutes past midnight in the destination's clock.
    let fromMinutes: Int
    let toMinutes: Int

    var range: String { "\(TripClock.format(fromMinutes))–\(TripClock.format(toMinutes))" }

    var label: String {
        switch kind {
        case "golden": return "Goldene Stunde"
        case "blue": return "Blaue Stunde"
        default: return "Hohe Mittagssonne"
        }
    }

    var symbolName: String {
        switch kind {
        case "golden": return "sun.horizon"
        case "blue": return "moon.stars"
        default: return "sun.max"
        }
    }
}

/// The light hint for one spot on one day.
struct TripSpotLight: Codable, Sendable, Equatable {
    let osmRef: String
    let best: TripLightWindow?
    /// frontal | raking | edge_on, or nil when OpenStreetMap has no
    /// outline for the building — most spots, and not a failure.
    let facade: String?

    /// What the sun does to the building then, in words. Never says
    /// *which* of the two long faces is lit: an outline cannot tell
    /// them apart, and the person standing there can (§7.3).
    var facadeSentence: String? {
        switch facade {
        case "frontal":
            return "Die Sonne steht dann quer zum Gebäude — eine der beiden Längsseiten "
                + "liegt voll im Licht, die andere im Schatten."
        case "raking":
            return "Das Licht fällt dann schräg über die Fassade — das ist das Licht, "
                + "das Struktur zeigt."
        case "edge_on":
            return "Die Sonne läuft dann an der Fassade entlang; frontal wird sie "
                + "an diesem Tag nicht beleuchtet."
        default:
            return nil
        }
    }
}

/// A day's light, as the server answers it.
/// What a leg should prepare for, when a forecast is too far off
/// (§7.2). Reported, never acted on: a monthly average is a reason to
/// look, not a reason to rearrange somebody's holiday.
struct TripClimateCheck: Codable, Sendable {
    let legs: [TripLegClimate]
}

struct TripLegClimate: Codable, Identifiable, Sendable {
    var id: Int { legIndex }
    let legIndex: Int
    let legTitle: String?
    /// The month the normal was read for, or nil when none applies.
    let month: Int?
    /// Why this leg should prepare for something. Empty when it need not.
    let reasons: [String]
    /// Which day is deliberately empty, or nil.
    let bufferDayIndex: Int?
    let indoorShare: Double
    let wantedIndoorShare: Double?
    /// How many more sheltered candidates the pool would need.
    let shortfall: Int
    /// One sentence, or nil when there is nothing to say.
    let sentence: String?
}

struct TripDayLight: Codable, Sendable {
    /// Null when the trip has no dates yet — then there is nothing to say.
    let day: String?
    let windows: [TripLightWindow]
    let spots: [TripSpotLight]

    func hint(for osmRef: String) -> TripSpotLight? {
        spots.first { $0.osmRef == osmRef }
    }
}

/// What the sky is expected to do over one block (§7.2).
/// One branch of a split block (§6.5).
///
/// All branches of a block start where the group separates and end at
/// the same meeting point, whose time is a real fixpoint (§4.4) — which
/// is why the meeting is on the branch rather than on the block: each
/// one reaches it by its own way, with its own budget.
struct TripBranch: Codable, Identifiable, Sendable {
    let id: Int
    let position: Int
    let label: String
    let meetingLabel: String?
    /// Minutes past midnight.
    let meetingMinutes: Int
    let budgetMinutes: Int
    let members: [TripBranchMember]
    let stops: [TripStop]

    /// "Anna, Kind A · zurück um 13:00" — who, and when they are back.
    var subtitle: String {
        let who = members.map(\.name).joined(separator: ", ")
        let back = "zurück um \(TripClock.format(meetingMinutes))"
        return who.isEmpty ? back : "\(who) · \(back)"
    }
}

struct TripBranchMember: Codable, Identifiable, Sendable {
    /// "user:4" or "traveller:9" — the keys the votes use as well.
    var id: String { key }
    let key: String
    let name: String
}

struct TripBlockWeather: Codable, Sendable, Equatable {
    let precipitationMm: Double
    /// dry | showers | wet.
    let wetness: String
    let cloudCover: Int
    let temperatureC: Double
    let feelsLikeC: Double
    /// mild | warm | hot.
    let heat: String
    /// What the weather leaves of the block's budget, 0…1. Reported by
    /// the server and applied nowhere yet.
    let budgetFactor: Double

    var wetnessLabel: String {
        switch wetness {
        case "wet": return "Nass"
        case "showers": return "Etwas Regen"
        default: return "Trocken"
        }
    }

    var symbolName: String {
        switch wetness {
        case "wet": return "cloud.rain"
        case "showers": return "cloud.drizzle"
        default: return cloudCover >= 70 ? "cloud" : "sun.max"
        }
    }

    /// "24° · trocken" — the one line a day card has room for. The felt
    /// temperature is only named when it differs from the measured one,
    /// because "28° (fühlt sich an wie 28°)" is noise.
    var summary: String {
        let degrees = "\(Int(temperatureC.rounded()))°"
        let felt = Int(feelsLikeC.rounded()) > Int(temperatureC.rounded())
            ? " (gefühlt \(Int(feelsLikeC.rounded()))°)"
            : ""
        return "\(degrees)\(felt) · \(wetnessLabel.lowercased())"
    }

    /// Said only when it changes how much fits in the block.
    var budgetSentence: String? {
        guard budgetFactor < 1 else { return nil }
        let lost = Int(((1 - budgetFactor) * 100).rounded())
        if heat == "hot" && wetness != "dry" {
            return "Hitze und Nässe kosten Zeit — rund \(lost) % weniger schaffbar."
        }
        if heat == "hot" {
            return "Bei der Hitze kommt man langsamer voran — rund \(lost) % weniger schaffbar."
        }
        return "Bei dem Wetter kommt man langsamer voran — rund \(lost) % weniger schaffbar."
    }
}

/// The weather for one block of the day.
struct TripBlockForecast: Codable, Sendable, Equatable {
    let blockId: String
    let label: String
    /// Nil where the forecast does not reach, or the block has no place
    /// on the clock.
    let weather: TripBlockWeather?
}

/// Whether a spot keeps the rain off (§7.2).
struct TripSpotShelter: Codable, Sendable, Equatable {
    let osmRef: String
    /// indoor | partly | outdoor.
    let shelter: String

    var label: String {
        switch shelter {
        case "indoor": return "Drinnen"
        case "outdoor": return "Draußen"
        default: return "Teils drinnen, teils draußen"
        }
    }

    var symbolName: String {
        switch shelter {
        case "indoor": return "building.columns"
        case "outdoor": return "tree"
        default: return "building.2"
        }
    }
}

/// A day's weather, as the server answers it.
struct TripDayForecast: Codable, Sendable {
    let day: String?
    /// False when there is no forecast at all — beyond the horizon, or
    /// the service could not be reached. Never dressed up as fine
    /// weather (§15.3).
    let available: Bool
    let overall: TripBlockWeather?
    let blocks: [TripBlockForecast]
    let spots: [TripSpotShelter]

    func weather(forBlock blockId: String) -> TripBlockWeather? {
        blocks.first { $0.blockId == blockId }?.weather
    }

    func shelter(for osmRef: String) -> TripSpotShelter? {
        spots.first { $0.osmRef == osmRef }
    }
}

/// One spot the weather would like to move, as the server proposes it.
///
/// Carries the block ids rather than block labels because the labels
/// live on the day already; the screen looks them up so that a move
/// never names a block the plan does not show.
struct TripWeatherMove: Codable, Identifiable, Sendable {
    let osmRef: String
    let name: String?
    let fromBlockId: String
    /// Nil means the pool: out of the day, not out of the trip (§5).
    let toBlockId: String?
    /// wet | budget.
    let reason: String

    var id: String { osmRef }
    var displayName: String { name ?? "Unbenannter Ort" }
}

/// A day rearranged for the weather, offered and not yet done (§7.1).
struct TripWeatherProposal: Codable, Sendable {
    /// False when there is nothing worth asking about. A prompt that
    /// proposes nothing teaches people to dismiss prompts.
    let offered: Bool
    /// ok | no-dates | no-forecast | nothing-to-move.
    let reason: String
    let moves: [TripWeatherMove]

    /// Why nothing is on offer, in a sentence — or nil when something is.
    var blockedSentence: String? {
        guard !offered else { return nil }
        switch reason {
        case "no-dates": return "Ohne Datum gibt es keine Vorhersage, nach der sich umräumen ließe."
        case "no-forecast": return "Für diesen Tag liegt keine Vorhersage vor."
        default: return "Am Wetter dieses Tages gibt es nichts umzuräumen."
        }
    }
}

struct TripWeatherApplyResponse: Codable, Sendable {
    let plan: TripPlan
    let moves: [TripWeatherMove]
}

/// What the group wrote about one spot, as the server answers it.
/// A spot this trip has turned down (§5).
struct TripHiddenSpot: Codable, Identifiable, Sendable {
    let osmRef: String
    /// What it was called when it was hidden — the map will not be
    /// asked again, so the name has to travel with the "no".
    let name: String?
    let hiddenAt: String

    var id: String { osmRef }
    var displayName: String { name ?? "Unbenannter Ort" }
}

struct TripSpotNote: Codable, Sendable {
    let osmRef: String
    let title: String?
    let note: String?
    let url: String?
    /// "We come here for the light" (§7.3). Optional so a response from
    /// an older server still decodes.
    let photoStop: Bool?
}

struct TripCoordinate: Codable, Sendable, Equatable {
    let lat: Double
    let lon: Double
}

enum TripStopStatus: String, Sendable {
    case planned, done, skipped

    init(raw: String) {
        self = TripStopStatus(rawValue: raw) ?? .planned
    }
}

/// How the group gets around on a leg (§4.2). Unknown values decode to
/// `foot` rather than failing: a mode the app has not learned about yet
/// is still a leg worth showing.
enum TripTransportMode: String, CaseIterable, Sendable {
    case foot, bike, transit, car
    /// A journey's mode only (§21.3): the sea between two ports. A
    /// stay never gets about by ship, so the places' pickers leave it
    /// out — see `forPlaces`.
    case ship
    /// A journey's mode only as well: the way to the first stay, or
    /// between two far apart. The arrival by plane had no mode to
    /// pick, and "zu Fuß" for a flight was the wrong word on the card.
    case plane

    /// What a place may get about by. The journey screen offers all.
    static let forPlaces: [TripTransportMode] = [.foot, .bike, .transit, .car]

    init(raw: String) {
        self = TripTransportMode(rawValue: raw) ?? .foot
    }

    var systemImage: String {
        switch self {
        case .foot:    return "figure.walk"
        case .bike:    return "bicycle"
        case .transit: return "tram"
        case .car:     return "car"
        case .ship:    return "ferry"
        case .plane:   return "airplane"
        }
    }

    var label: String {
        switch self {
        case .foot:    return "zu Fuß"
        case .bike:    return "mit dem Rad"
        // Not "mit Öffentlichen": the planner walks any hop that is
        // quicker on foot than by tram, which is most hops in an old
        // town. Naming only half of that would make the choice read
        // like a promise never to walk again.
        case .transit: return "ÖPNV & zu Fuß"
        case .car:     return "mit dem Auto"
        case .ship:    return "mit dem Schiff"
        case .plane:   return "mit dem Flugzeug"
        }
    }

    /// The line under the option: what choosing it actually does to the
    /// plan. Short enough for a picker row.
    var hint: String {
        switch self {
        case .foot:    return "Alles im Laufradius"
        case .bike:    return "Räder sind immer dabei"
        case .transit: return "Kurze Wege laufen, lange fahren"
        case .car:     return "Mit Parken gerechnet"
        case .ship:    return "An Bord – nichts wird hineingeplant"
        case .plane:   return "Flug – nichts wird hineingeplant"
        }
    }
}

/// Minutes past midnight, the planner's unit for a time of day (§4.4).
/// Kept here rather than as a `Date` on purpose: a fixpoint is "the
/// 18:40 train", not an instant on a global clock, and formatting it
/// through a timezone would move it.
/// An instant as the server writes it. JavaScript's `toISOString`
/// carries milliseconds, which a plain `ISO8601DateFormatter` refuses —
/// so both spellings are read.
enum TripInstant {
    static func parse(_ text: String) -> Date? {
        let precise = ISO8601DateFormatter()
        precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return precise.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    /// This phone's offset from UTC at `date`, in minutes — what the
    /// server needs to know which block a visit happened in (§8.5).
    static func utcOffsetMinutes(at date: Date = Date(), timeZone: TimeZone = .current) -> Int {
        timeZone.secondsFromGMT(for: date) / 60
    }
}

public enum TripClock {
    /// `public`: the trip-day Live Activity widget (`ios/App/Widgets/`,
    /// a separate module) formats block times the same way the day
    /// screen does — one clock, not two spellings of "18:40".
    public static func format(_ minutes: Int) -> String {
        let wrapped = ((minutes % 1440) + 1440) % 1440
        return String(format: "%02d:%02d", wrapped / 60, wrapped % 60)
    }

    /// "10:00" to 600, or nil for anything that is not a time of day.
    static func minutes(fromClock text: String) -> Int? {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2, (0..<24).contains(parts[0]), (0..<60).contains(parts[1]) else { return nil }
        return parts[0] * 60 + parts[1]
    }

    /// "3 h 20" / "45 min" — durations as they read on a block card.
    static func duration(_ minutes: Int) -> String {
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        let rest = minutes % 60
        return rest == 0 ? "\(hours) h" : "\(hours) h \(rest)"
    }
}

// MARK: - Request and response envelopes

struct TripPlanResponse: Codable, Sendable {
    let plan: TripPlan
    /// Blocks the fixpoints left no room for. Reported rather than
    /// silently absent (§8.3).
    let droppedBlocks: [TripDroppedBlock]?
}

struct TripDroppedBlock: Codable, Sendable {
    let legIndex: Int
    let dayIndex: Int
    let id: String
    let label: String
    let reason: String
}

/// What a redistribution moved out of the day (§5). The sentence the
/// app shows is built from this, not from a count: "Museum raus,
/// rutscht auf Freitag" is what makes the change reviewable.
struct TripDisplacedStop: Codable, Identifiable, Sendable {
    let osmRef: String
    let name: String?

    var id: String { osmRef }
    var displayName: String { name ?? "Unbenannter Ort" }
}

/// One entry of the visit diary (§6.4). What the app asks about is
/// the entry that is neither confirmed nor dismissed: "wart ihr hier?"
struct TripVisitSuggestion: Codable, Sendable, Identifiable, Hashable {
    let id: Int
    /// The planned stop it would tick, or nil for an unplanned stay.
    let stopId: Int?
    let osmRef: String?
    let name: String?
    let arrivedAt: String
    let leftAt: String?
    let confirmed: Bool
    let dismissed: Bool

    /// Still a question.
    var isOpen: Bool { !confirmed && !dismissed }
    var displayName: String { name ?? "diesem Ort" }
}

struct TripVisitsResponse: Codable, Sendable {
    let visits: [TripVisitSuggestion]
}

/// What the server made of a reported stay: none | suggested | confirmed.
struct TripVisitReportResponse: Codable, Sendable {
    let verdict: String
    let visit: TripVisitSuggestion?
}

/// A day's open stops back in the pool (§5).
struct TripCarryOverResponse: Codable, Sendable {
    let plan: TripPlan
    let carried: [TripDisplacedStop]
}

struct RedistributeResponse: Codable, Sendable {
    let plan: TripPlan
    let displaced: [TripDisplacedStop]
}

struct MoveStopResponse: Codable, Sendable {
    let plan: TripPlan
    /// Blocks now over their budget — the ones the day view turns red.
    let overfullBlockIds: [String]
}

/// A signposted way near the city, out of OpenStreetMap (§4.7).
struct TripNearbyRoute: Codable, Sendable, Identifiable {
    let osmRef: String
    let name: String
    /// hiking | foot | bicycle | mtb.
    let route: String
    let network: String?
    let ref: String?
    let lengthM: Int
    /// Metres of climb where the relation says so — never guessed.
    let ascentM: Int?
    /// How close the way passes to the city.
    let distanceM: Int
    /// What it would take, from the way's own length and climb.
    let estimatedMinutes: Int
    let roundtrip: Bool
    /// False when the relation's members do not join into one way.
    let joined: Bool
    let website: String?
    let difficulty: String?
    let inPool: Bool
    /// The course, simplified — see `TripSpotExtent.via`. Optional so
    /// an answer from a backend older than this app still decodes.
    var via: [TripCoordinate]? = nil
    /// Where the way begins. Known even for a relation with no course
    /// at all, and then the only thing that is.
    var start: TripCoordinate? = nil
    /// What it passes near the city — summits, viewpoints, water,
    /// somewhere to eat. Optional so an answer from a backend older
    /// than the ranking still decodes; nil then reads as nothing known.
    var highlights: [TripRouteHighlight]? = nil
    /// The article, as the `wikipedia` tag has it ("de:Titel").
    var wikipedia: String? = nil

    var id: String { osmRef }

    /// "Gipfel · 2 Aussichtspunkte · Einkehr", or nil when nothing is
    /// known — the row then says nothing rather than "nichts".
    var highlightLine: String? {
        let phrases = (highlights ?? []).compactMap(\.phrase)
        return phrases.isEmpty ? nil : phrases.joined(separator: " · ")
    }

    /// The network as somebody would say it. Local ways say nothing:
    /// every signposted path is local to somewhere.
    var networkLabel: String? {
        switch network {
        case "iwn": return "Fernwanderweg"
        case "icn": return "Fernradweg"
        case "nwn", "ncn": return "national"
        case "rwn", "rcn": return "regional"
        default: return nil
        }
    }

    /// Where the Wikipedia article is, from the tag's "lang:Title".
    var wikipediaURL: URL? {
        guard let wikipedia, let colon = wikipedia.firstIndex(of: ":") else { return nil }
        let lang = wikipedia[..<colon]
        let title = wikipedia[wikipedia.index(after: colon)...]
            .replacingOccurrences(of: " ", with: "_")
        guard !lang.isEmpty, !title.isEmpty,
              let encoded = title.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
        else { return nil }
        return URL(string: "https://\(lang).wikipedia.org/wiki/\(encoded)")
    }

    /// The relation id behind the ref, for the export and for a link
    /// into OpenStreetMap. Nil for anything that is not a relation.
    var relationId: Int? {
        guard osmRef.hasPrefix("relation:") else { return nil }
        return Int(osmRef.dropFirst("relation:".count))
    }

    /// True when there is a course worth drawing. A relation whose
    /// members do not join up has none.
    var hasCourse: Bool { (via?.count ?? 0) >= 2 }

    /// What a map can show of this way: its course, or failing that
    /// the one point that is known, or nothing at all from a backend
    /// older than either.
    var mapPoints: [TripCoordinate] {
        if let via, via.count >= 2 { return via }
        if let start { return [start] }
        return via ?? []
    }

    /// Walking and riding are different enough to be worth an icon.
    var symbolName: String {
        route == "bicycle" || route == "mtb" ? "bicycle" : "figure.hiking"
    }

    /// "10 km · 600 Hm · Rundweg · T2" — what is known, and nothing in
    /// place of what is not.
    var summary: String {
        var parts = [TripSpotExtent.kilometres(lengthM)]
        if let ascentM, ascentM > 0 { parts.append("\(ascentM) Hm") }
        if roundtrip { parts.append("Rundweg") }
        if let difficulty, !difficulty.isEmpty { parts.append(difficulty) }
        if let networkLabel { parts.append(networkLabel) }
        return parts.joined(separator: " · ")
    }
}

/// One picture along a way, from Wikimedia Commons (§4.7).
///
/// Author and licence are not decoration: a free licence is free on
/// condition of saying whose picture it is, so the app shows both
/// wherever it shows the picture.
struct TripRoutePhoto: Codable, Sendable, Hashable, Identifiable {
    let thumbUrl: String
    let thumbWidth: Int
    let thumbHeight: Int
    /// The file's page on Commons, with the full picture.
    let pageUrl: String
    /// What it shows, where known — the summit's name.
    let caption: String?
    let author: String?
    let license: String?

    var id: String { pageUrl }

    /// "Foto: Name · CC BY-SA 4.0", with what is known.
    var credit: String {
        var parts: [String] = []
        if let author, !author.isEmpty { parts.append("Foto: \(author)") }
        if let license, !license.isEmpty { parts.append(license) }
        return parts.isEmpty ? "Wikimedia Commons" : parts.joined(separator: " · ")
    }

    /// Width over height, for a frame that does not jump when the
    /// picture arrives.
    var aspectRatio: Double {
        guard thumbWidth > 0, thumbHeight > 0 else { return 4.0 / 3.0 }
        return Double(thumbWidth) / Double(thumbHeight)
    }
}

/// A Wikipedia article as the server hands it over (§25, stage C):
/// German where German exists, otherwise the original with its
/// translation under way, done, or failed.
struct TripSpotArticle: Codable, Sendable {
    struct Section: Codable, Sendable, Identifiable, Hashable {
        /// Nil for the lead.
        let heading: String?
        /// 2 for a chapter, 3 for a part of one; 1 for the lead.
        let level: Int
        let text: String
        var id: String { "\(level)-\(heading ?? "")-\(text.prefix(40))" }
    }

    /// The text as written, kept beside a translation so the reader
    /// can switch back.
    struct Original: Codable, Sendable {
        let language: String
        let description: String?
        let sections: [Section]
    }

    let title: String
    /// The language of the text shown — "de" after a translation too.
    let language: String
    /// Which edition the text came from.
    let sourceLanguage: String
    let sourceUrl: String
    let description: String?
    let sections: [Section]
    let truncated: Bool
    /// "none", "pending", "done", "failed" or "skipped" (a language the
    /// reader said they can read).
    let translation: String
    var original: Original? = nil
    let photos: [TripRoutePhoto]
    let attribution: String
    let license: String
    /// When the text was read from Wikipedia, ISO 8601. Optional so an
    /// answer from an older server still decodes.
    var fetchedAt: String? = nil

    /// "Stand: 5. Okt. 2026", or nil without a date.
    var fetchedLine: String? {
        guard let fetchedAt, let date = Self.parseTimestamp(fetchedAt) else { return nil }
        return "Stand: " + date.formatted(date: .abbreviated, time: .omitted)
    }

    var isPending: Bool { translation == "pending" }
    var isTranslated: Bool { translation == "done" }
    var translationFailed: Bool { translation == "failed" }
    var isSkipped: Bool { translation == "skipped" }
    /// Shown in a language other than German — before or without a translation.
    var isForeign: Bool { language != "de" }
}

struct TripRoutePhotosResponse: Codable, Sendable {
    let photos: [TripRoutePhoto]
}

/// Something a way passes near the city (§4.7).
///
/// The row shows these instead of a score. A number would ask to be
/// trusted; "Gipfel, 2 Aussichtspunkte" lets the traveller weigh it
/// for their own reasons — somebody with children wants the lake,
/// somebody else the summit.
struct TripRouteHighlight: Codable, Sendable, Hashable {
    /// peak | viewpoint | water | castle | historic | nature | tower | sight | food.
    let category: String
    let count: Int
    let names: [String]

    /// "Gipfel", "2 Aussichtspunkte", "Einkehr" — nil for a category
    /// this app does not know yet, so a newer server adds to the list
    /// without putting a raw word into it.
    var phrase: String? {
        guard count > 0, let words = Self.words[category] else { return nil }
        // Somewhere to eat is a yes or no; "3 Einkehr" says nothing more.
        if category == "food" { return words.one }
        return count == 1 ? words.one : "\(count) \(words.many)"
    }

    /// The icon for the detail list.
    var symbolName: String {
        switch category {
        case "peak": return "mountain.2"
        case "viewpoint": return "binoculars"
        case "water": return "drop"
        case "castle": return "building.columns"
        case "historic": return "building.columns"
        case "nature": return "leaf"
        case "tower": return "building"
        case "food": return "fork.knife"
        default: return "star"
        }
    }

    private static let words: [String: (one: String, many: String)] = [
        "peak": ("Gipfel", "Gipfel"),
        "viewpoint": ("Aussichtspunkt", "Aussichtspunkte"),
        "water": ("am Wasser", "Gewässer"),
        "castle": ("Burg", "Burgen"),
        "historic": ("Historisches", "historische Orte"),
        "nature": ("Naturschutzgebiet", "Naturschutzgebiete"),
        "tower": ("Turm", "Türme"),
        "sight": ("Sehenswürdigkeit", "Sehenswürdigkeiten"),
        "food": ("Einkehr", "Einkehr"),
    ]
}

struct TripNearbyRoutesResponse: Codable, Sendable {
    let legIndex: Int
    let region: String?
    /// False when the region predates the route import.
    let imported: Bool
    let routes: [TripNearbyRoute]
    let hasMore: Bool
    let note: String?
}

struct TripTakeRouteRequest: Encodable, Sendable {
    let osmRef: String
    let legIndex: Int
}

struct TripTakeRouteResponse: Decodable, Sendable {
    let osmRef: String
    let name: String
    let legIndex: Int
    let dwellMinutes: Int
    let roundtrip: Bool
}

/// A spot a route walks past (§4.7).
///
/// Named rather than counted: "unterwegs: Ponale-Aussicht" is the
/// sentence that stops somebody planning it a second time, and a bare
/// number would not be.
struct TripPassedSpot: Codable, Sendable, Equatable, Identifiable {
    let osmRef: String
    /// What OpenStreetMap calls it, or nil where it has no name.
    let name: String?

    var id: String { osmRef }
    /// What to show for a spot the map left unnamed (§15.3).
    var displayName: String { name ?? "ein Ort ohne Namen" }

    /// "unterwegs: Ponale-Aussicht und 2 weitere" — one line under the
    /// route, because that is all a block card has room for. Names the
    /// first, counts the rest: the count alone would not stop anybody
    /// planning the one they had in mind.
    static func line(_ passed: [TripPassedSpot]) -> String? {
        guard let first = passed.first else { return nil }
        switch passed.count {
        case 1: return "unterwegs: \(first.displayName)"
        case 2: return "unterwegs: \(first.displayName) und \(passed[1].displayName)"
        default: return "unterwegs: \(first.displayName) und \(passed.count - 1) weitere"
        }
    }
}

/// A spot with an extent (§4.7): where it finishes and, where known,
/// how long and how steep the way is.
///
/// The one thing that makes a route different from a point, as far as
/// the app is concerned: the next leg of the day sets off from `end`,
/// and the map draws a line rather than a dot. Everything else — pool,
/// day, hiding, voting — treats it as the spot it is.
struct TripSpotExtent: Codable, Sendable, Equatable {
    let end: TripCoordinate
    let lengthM: Int?
    let ascentM: Int?
    /// How the way actually runs, where the map knows (§4.7).
    ///
    /// At most sixty-four points, simplified to about fifty metres —
    /// enough to draw the way instead of a straight line between its
    /// ends, deliberately not enough to walk by. The file for that
    /// comes from the export, which fetches the geometry again.
    ///
    /// Optional because a plan made before this existed has none, and
    /// an answer from an older backend must still decode.
    var via: [TripCoordinate]? = nil

    /// "Strecke · 10 km · 600 Hm" — the parts that are known, and no
    /// placeholder for the ones that are not.
    var summary: String {
        var parts = ["Strecke"]
        if let lengthM { parts.append(Self.kilometres(lengthM)) }
        if let ascentM, ascentM > 0 { parts.append("\(ascentM) Hm") }
        return parts.joined(separator: " · ")
    }

    /// "10 km", "2,5 km", "800 m" — the precision the number deserves.
    static func kilometres(_ metres: Int) -> String {
        if metres < 1_000 { return "\(metres) m" }
        let km = Double(metres) / 1_000
        if km >= 10 || km == km.rounded() {
            return "\(Int(km.rounded())) km"
        }
        return String(format: "%.1f km", km).replacingOccurrences(of: ".", with: ",")
    }
}

/// A day trip the planner brings up by itself (§4.6).
///
/// It exists only for a leg whose own pool does not carry its days —
/// four days in a town of seven thousand — and it is a sentence until
/// somebody taps. `suggestion` is nil far more often than not, which
/// is the point: most legs are not short of anything.
struct TripDayTripAnswer: Codable, Sendable {
    let legIndex: Int
    /// True when this leg's own pool does not carry its days.
    let undersupplied: Bool
    /// Block budget the pool could not fill, over the whole leg.
    let emptyMinutes: Int
    /// What the pool could still put into it.
    let poolMinutes: Int
    /// What would stay empty even then — the measure §4.6 turns on.
    let uncoveredMinutes: Int
    /// A day of this leg, in minutes.
    let dayMinutes: Int
    let suggestion: TripDayTripSuggestion?
    /// Why there is nothing to suggest, in the server's words.
    let note: String?
}

struct TripDayTripSuggestion: Codable, Sendable {
    /// Which day it would be — the emptiest of the leg.
    let dayIndex: Int
    let target: TripDayTripTarget
    /// Why it comes up, what is there, what it costs — all in one.
    let sentence: String
}

struct TripDayTripTarget: Codable, Identifiable, Sendable {
    let name: String
    /// "admin" when a named place holds it, "cluster" when it is a
    /// landscape no municipality is.
    let source: String
    /// How the destination is named when accepting or refusing it.
    let key: String
    let osmRef: String?
    let lat: Double
    let lon: Double
    let distanceM: Int
    /// One way, estimated — never a timetable (§12).
    let travelMinutes: Int
    /// What is left of the day once both ways are paid for.
    let dayAtTargetMinutes: Int
    let spotCount: Int
    /// A few of what is there, by name.
    let examples: [String]

    var id: String { key }
    var coordinate: TripCoordinate { TripCoordinate(lat: lat, lon: lon) }

    /// A boundary named it, or it is a stretch of landscape.
    var symbolName: String { source == "admin" ? "building.2" : "mountain.2" }

    /// "1 h hin · 6 h vor Ort" — the cost and what remains of it.
    var costSummary: String {
        "\(TripClock.duration(travelMinutes)) hin · "
        + "\(TripClock.duration(dayAtTargetMinutes)) vor Ort"
    }
}

struct TripAcceptDayTripRequest: Codable, Sendable {
    let legIndex: Int
    let key: String
    /// Nil takes the day the suggestion named.
    var dayIndex: Int? = nil
}

struct TripDismissDayTripRequest: Codable, Sendable {
    let legIndex: Int
    let key: String
    var name: String? = nil
}

struct TripDismissDayTripResponse: Codable, Sendable {
    let legIndex: Int
    let key: String
    let dismissed: Bool
}

extension TripSpotArticle {
    /// Reads the server's timestamps, with or without fractions of a
    /// second — Node writes them, Postgres does not.
    static func parseTimestamp(_ text: String) -> Date? {
        let withFractions = ISO8601DateFormatter()
        withFractions.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFractions.date(from: text) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: text)
    }
}
