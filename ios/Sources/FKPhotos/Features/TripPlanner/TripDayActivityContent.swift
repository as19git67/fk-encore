import ActivityKit
import Foundation

/// What a Live Activity says about the day being lived right now (#768 §1).
///
/// Two answers to "where are we" exist and never talk to each other
/// otherwise: `TripDayTimeline.position(in:at:)` says where the plan's
/// own clock puts the group, and `TripVisitMonitor`'s geofences say
/// where a phone actually is. `build(...)` prefers the confirmed stop
/// when one is open and falls back to the plan's guess — an Activity
/// that always trusted the clock would show a museum visit as "over"
/// the moment its budget runs out, even while the group is still
/// inside.
public struct TripDayActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
        /// The block the day is in right now, or nil once the day's
        /// last block has passed.
        public let blockLabel: String?
        public let blockKind: String?
        /// Minutes past midnight the block is due to end, when the plan
        /// carries block times at all (§8.3 — older plans do not).
        public let blockEndMinutes: Int?
        /// How far the block has run past its own end (§4.7). Zero
        /// when nothing has, which is most of the time.
        public let overrunMinutes: Int
        /// Where the group is, in words: a stop's name, "unterwegs"
        /// between two of them, or nil when the day has not started or
        /// has finished.
        public let currentStopName: String?
        /// True when `currentStopName` came from a geofence
        /// (`TripVisitMonitor`) rather than the plan's clock arithmetic
        /// — the honest signal over the guessed one.
        public let stopConfirmed: Bool
        public let nextStopName: String?
        /// "Goldene Stunde 19:10–19:40", when the current or next stop
        /// has one and it still lies ahead (§7.3). Nil otherwise — a
        /// restated schedule line nobody asked for is noise.
        public let lightHintText: String?
        /// When the next open spot is due to begin, minutes past
        /// midnight (`etaMinutes` of the stop). Nil where the plan has
        /// no estimate, and from an older server's push.
        public let nextStopEtaMinutes: Int?
        /// The next fixed time still ahead on the day — a ticket, a
        /// reservation, a departure. Nil when none is left.
        public let nextFixedLabel: String?
        public let nextFixedMinutes: Int?

        public init(
            blockLabel: String?,
            blockKind: String?,
            blockEndMinutes: Int?,
            overrunMinutes: Int,
            currentStopName: String?,
            stopConfirmed: Bool,
            nextStopName: String?,
            lightHintText: String?,
            nextStopEtaMinutes: Int? = nil,
            nextFixedLabel: String? = nil,
            nextFixedMinutes: Int? = nil
        ) {
            self.blockLabel = blockLabel
            self.blockKind = blockKind
            self.blockEndMinutes = blockEndMinutes
            self.overrunMinutes = overrunMinutes
            self.currentStopName = currentStopName
            self.stopConfirmed = stopConfirmed
            self.nextStopName = nextStopName
            self.lightHintText = lightHintText
            self.nextStopEtaMinutes = nextStopEtaMinutes
            self.nextFixedLabel = nextFixedLabel
            self.nextFixedMinutes = nextFixedMinutes
        }

        /// What the compact Dynamic Island shows: the one time that
        /// comes next — the next fixed time when it comes before the
        /// next spot (or there is no spot with an estimate), else the
        /// next spot's start. Nil when neither is known; the island then
        /// falls back to the block's end.
        public var nextUp: TripDayNextUp? {
            let fixed = nextFixedMinutes.map { TripDayNextUp(kind: .fixed, minutes: $0, name: nextFixedLabel) }
            let spot = nextStopEtaMinutes.map { TripDayNextUp(kind: .spot, minutes: $0, name: nextStopName) }
            switch (fixed, spot) {
            case let (f?, s?): return f.minutes <= s.minutes ? f : s
            case let (f?, nil): return f
            case let (nil, s?): return s
            default: return nil
            }
        }
    }

    public let planId: Int
    public let dayTitle: String
}

/// The next thing with a time on the running day, for the island.
public struct TripDayNextUp: Hashable, Sendable {
    public enum Kind: Sendable { case spot, fixed }
    public let kind: Kind
    public let minutes: Int
    public let name: String?
}

/// Pure content-state arithmetic — no ActivityKit call in sight, so it is
/// testable without a device. Not `public`: only `TripDayActivityManager`
/// calls it, and its parameters are the package's own (internal) trip
/// models — a public `build` could not mention them.
enum TripDayActivityContent {
    /// Builds the state for `minutes` past midnight, or nil when the day
    /// has nothing to say at that minute (before the first block, after
    /// the last, or a plan with no block times at all — §8.3's honesty
    /// rule: no answer is better than a guessed one).
    ///
    /// - Parameters:
    ///   - confirmedStopName: the name of a stop `TripVisitMonitor` currently
    ///     has an open dwell at, if any. Wins over the plan's own guess.
    static func build(
        day: TripDay,
        at minutes: Int,
        confirmedStopName: String? = nil,
        lightHint: TripDayLight? = nil
    ) -> TripDayActivityAttributes.ContentState? {
        guard let position = TripDayTimeline.position(in: day, at: minutes) else { return nil }
        let block = position.block

        // A spot already ticked off or skipped is neither where they are
        // nor where they go next (Anton, 28.11.: the Lock Screen said
        // "weiter zu" a spot done an hour ago). The clock's guess only
        // counts while its spot is still open; a geofence wins as before.
        let confirmedIndex = confirmedStopName.flatMap { name in
            block.stops.firstIndex { $0.displayName == name }
        }
        let clockStop = position.stop.flatMap { $0.stopStatus == .planned ? $0 : nil }
        let currentStopName = confirmedStopName ?? clockStop?.displayName

        let nextStop = nextOpenStop(in: block.stops, after: confirmedIndex ?? position.stopIndex)
        let fixed = nextFixpoint(in: day.fixpoints, after: minutes)

        let hintStop = position.stop ?? block.stops.first { $0.dwellMinutes > 0 }
        let lightHintText = hintStop.flatMap { lightHint?.hint(for: $0.osmRef)?.best }
            .flatMap { window -> String? in
                guard minutes < window.toMinutes else { return nil }
                return "\(window.label) \(window.range)"
            }

        return TripDayActivityAttributes.ContentState(
            blockLabel: block.label,
            blockKind: block.kind,
            blockEndMinutes: block.endMinutes,
            overrunMinutes: block.overrunMinutes,
            currentStopName: currentStopName,
            stopConfirmed: confirmedStopName != nil,
            nextStopName: nextStop?.displayName,
            lightHintText: lightHintText,
            // An estimate already behind the clock says nothing useful
            // ("10:40" at eleven); the island then shows what comes after.
            nextStopEtaMinutes: nextStop?.etaMinutes.flatMap { $0 >= minutes ? $0 : nil },
            nextFixedLabel: fixed?.label,
            nextFixedMinutes: fixed?.startMinutes
        )
    }

    /// The first spot still open after `index`, in the block's order —
    /// done and skipped ones are passed over. Nil without a position.
    /// `nextOpenStop` in `live-activity-content.ts` is the same rule.
    static func nextOpenStop(in stops: [TripStop], after index: Int?) -> TripStop? {
        guard let index else { return nil }
        return stops.indices.first { $0 > index && stops[$0].stopStatus == .planned }.map { stops[$0] }
    }

    /// The earliest fixed time of the day still ahead of `minutes`. The
    /// frame of a block (an evening outing for the light) is left out:
    /// its hours are the block's own end. `nextFixpoint` in
    /// `live-activity-content.ts` is the same rule.
    static func nextFixpoint(in fixpoints: [TripFixpoint], after minutes: Int) -> TripFixpoint? {
        fixpoints
            .filter { !$0.framesBlock && $0.startMinutes > minutes }
            .min { $0.startMinutes < $1.startMinutes }
    }

    /// Every spot on the day is ticked off or skipped: the Lock Screen
    /// and the Dynamic Island have nothing left to say, and the Activity
    /// ends (Anton, 28.11.). Only what lies on the day counts — the open
    /// spots of the stay are not the day's. A day without a spot is not
    /// done: there was nothing to finish, and its blocks still say which
    /// part of the day it is. `isDayDone` in `live-activity-content.ts`
    /// is the same rule, so the server ends it while the phone sleeps.
    static func isDayDone(_ day: TripDay) -> Bool {
        let stops = day.blocks.flatMap(\.stops)
        return !stops.isEmpty && stops.allSatisfy { $0.stopStatus != .planned }
    }

    /// When the content stops being true: the end of the block it
    /// describes. iOS then shows the Activity as stale rather than as
    /// the truth — the honest thing to do with a clock nobody has
    /// updated (§15.3). Out of the first trial: "Mittag bis 14:00" was
    /// still on the Lock Screen at dinner, because nothing in the
    /// background ever told it otherwise.
    ///
    /// Nil for a block without an end (a plan from before block times).
    /// Never earlier than a minute from now, so content built as the
    /// block ends does not arrive already stale.
    static func staleDate(blockEndMinutes: Int?, now: Date, calendar: Calendar = .current) -> Date? {
        guard let end = blockEndMinutes else { return nil }
        let start = calendar.startOfDay(for: now)
        guard let date = calendar.date(byAdding: .minute, value: end, to: start) else { return nil }
        return max(date, now.addingTimeInterval(60))
    }
}
