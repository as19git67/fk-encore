import CoreLocation
import SwiftUI
import UIKit

/// Loads one plan and holds what the day screen needs.
///
/// Deliberately thin. Every decision the concept cares about — what fits
/// in a block, what a fixpoint costs, which day is detailed — is made by
/// the server and arrives in the plan; this only fetches it, tracks
/// which leg and day are on screen, and offers the two actions that
/// change a plan from here: detailing a later day (§4.3) and asking for
/// a redistribution (§5).
///
/// That split matters beyond tidiness: the same arithmetic has to be
/// reproducible offline on the device later (§3.9), and it will only
/// stay reproducible if the app never accumulates its own version of it.
@Observable @MainActor
final class TripPlannerViewModel {
    /// Every change to a trip arrives here, so this is where the copy
    /// kept for the road learns about it (§3.9).
    private(set) var plan: TripPlan? {
        didSet {
            scheduleBundleRefresh()
            // The Live Activity follows the change at once: a spot
            // ticked off or taken off the day, the last one done.
            if let plan { Task { await TripDayActivityManager.shared.refresh(from: plan) } }
        }
    }
    private(set) var isLoading = false
    /// Set while a day is being detailed, so the button can say so.
    private(set) var isDetailing = false
    /// Set while a redistribution is running (§5, §8.5).
    private(set) var isRedistributing = false
    /// What the last redistribution moved out — the sentence to show (§5).
    private(set) var displaced: [TripDisplacedStop] = []
    /// Blocks the last drag pushed over budget — the red ones (§8.4).
    private(set) var overfullBlockIds: Set<String> = []
    /// Why a redistribution could not run, in words the traveller can act on.
    var redistributeBlockedReason: String?
    /// Set while a pending trip is being filled in (§4.3).
    private(set) var isFilling = false
    /// Why the fill-in did not happen — usually "die Karten sind noch
    /// nicht da", which is a state rather than a fault.
    var fillBlockedReason: String?
    var errorMessage: String?
    /// The day's light (§7.3), for the hint on a spot card. Nil until
    /// it has been asked for, and empty for a trip with no dates —
    /// there is no sun without a day.
    private(set) var light: TripDayLight?
    /// The day's weather (§7.2). Reported, never acted on: nothing in
    /// this build reorders a block because it rained.
    private(set) var forecast: TripDayForecast?
    /// What each day of the stay left behind (reise-planen-und-unterwegs.md,
    /// stage 5): weather and photos per spot, stays nobody planned. By
    /// `dayKey`.
    private(set) var diaries: [String: TripDayDiary] = [:]
    /// The forecast of the stay's days within reach (stage 5), by `dayKey`.
    private(set) var stayForecasts: [String: TripDayForecast] = [:]
    /// The ways of a day along the streets, by day and order (stage 6).
    private(set) var dayWaysByKey: [String: [TripDayWay]] = [:]
    /// What the last "Neu ordnen" said no longer fits, with other days.
    var reorderAdvice: TripReorderAdvice?
    /// The weather's offer for this day, once it has been asked for
    /// (§7.1). Nil means nothing is on offer and nothing is on screen.
    var weatherProposal: TripWeatherProposal?
    /// Set while the offer is being fetched or carried out.
    private(set) var isWeatherReplanning = false
    /// What the last accepted offer actually moved — the sentence to
    /// show afterwards, so the day does not silently rearrange itself.
    private(set) var weatherMoves: [TripWeatherMove] = []
    /// Spots this trip has turned down (§5), for the list that brings
    /// them back.
    private(set) var hiddenSpots: [TripHiddenSpot] = []
    /// Ideas from the collection that lie in one of this trip's legs
    /// (§20.3). Offered, never taken over by themselves.
    private(set) var planIdeas: [TripIdeaForPlan] = []
    private(set) var isLoadingPlanIdeas = false
    /// True once the ideas were asked for at least once, so the day
    /// screen can tell "none" from "not asked yet".
    private(set) var didLoadPlanIdeas = false
    /// Bumped when the offer is waved away, so the computed line below
    /// is re-read.
    private var ideasOfferDismissals = 0
    @ObservationIgnored private let ideasOfferMemory = TripIdeasOfferMemory()
    /// What the last "für andere Reisen merken" did, in words.
    var keptForNextTime: String?
    /// Set while a hard time is being written or removed (§4.4): both
    /// re-plan the trip, which is not instant.
    private(set) var isSavingFixpoint = false
    /// Requests that change the plan and have no flag of their own
    /// (moving, placing, ordering); the stay's screen shows a spinner.
    private(set) var busyRequests = 0

    /// Anything going to or coming from the server that the screen
    /// should say it is waiting for (Anton, 11.11.: no sign of loading).
    var isWorking: Bool {
        busyRequests > 0 || isLoading || isSavingFixpoint || isRedistributing || isFilling
            || isWeatherReplanning || isDetailing
    }

    /// Set when what is on screen came from the stored bundle rather
    /// than from the server (§3.9), with the moment it was stored. The
    /// day plan says so: a plan that is quietly three days old is the
    /// one way this feature could do harm.
    private(set) var offlineSince: Date?
    /// When this plan was last stored for offline use, whether or not
    /// it is being shown from there. Nil means nothing is stored.
    private(set) var bundleStoredAt: Date?
    /// Set while the bundle is being fetched, for the button to say so.
    private(set) var isDownloadingBundle = false
    /// Where the bundle is kept. Injectable so tests do not write into
    /// the real Application Support directory.
    var offlineStore: TripOfflineStore = .shared

    /// Which leg and day are on screen. Both are positions within their
    /// parent, not row ids, because that is how the endpoints address
    /// them.
    var legIndex: Int = 0
    var dayIndex: Int = 0
    /// What the last "Reihenfolge vorschlagen" said about its day: how
    /// far it runs over and which ideas would make it fit (stage 4).
    var orderAdvice: TripOrderAdvice?
    /// Set by "Neue Reise" right before the plan opens, read once by the
    /// day screen: the trip was just made and its itinerary is the
    /// screen to land on, not a day of its only stay.
    var wantsItinerary = false
    /// Set by the itinerary's "Planen" on a stay: the day screen opens
    /// the stay's planning view once the itinerary has closed (stage 3).
    var wantsStayPlan = false

    /// Set once the screen has landed on a day of its own accord, so
    /// that reloading after a change does not yank the traveller back
    /// to today while they are looking at Thursday.
    private var hasPositioned = false

    /// What "today" means. Injectable so the tests are not at the mercy
    /// of the date the suite happens to run on.
    var now: () -> Date = { Date() }

    /// Spots whose "Warum hier?" is open (§8.3), keyed by `osmRef`.
    var expandedReasons: Set<String> = []

    /// Which plan this is. Read by the screens that need to address
    /// the same plan through a different endpoint — searching for a
    /// place, reviewing a shared find.
    let planId: Int

    init(planId: Int) {
        self.planId = planId
    }

    #if DEBUG
    /// A model holding a made-up plan, for Xcode's previews.
    static func preview(_ plan: TripPlan) -> TripPlannerViewModel {
        let model = TripPlannerViewModel(planId: plan.id)
        model.plan = plan
        return model
    }
    #endif

    // MARK: - One per plan (plan item X10)

    /// The view models in use, by plan id.
    ///
    /// Every way into a plan — the list row, the "läuft heute" banner,
    /// the ideas' "in eine Reise" link, the readiness and offline screens
    /// — used to build its own model, so the day somebody was looking at
    /// was lost the moment they went back to the list and returned. One
    /// model per plan keeps the place (`hasPositioned`) and the loaded
    /// plan, so the day screen opens where it was left and without a
    /// spinner.
    @ObservationIgnored private static var byPlanId: [Int: TripPlannerViewModel] = [:]

    /// The model for this plan, built on first use.
    static func shared(for planId: Int) -> TripPlannerViewModel {
        if let existing = byPlanId[planId] { return existing }
        let fresh = TripPlannerViewModel(planId: planId)
        byPlanId[planId] = fresh
        return fresh
    }

    /// Bumped when the share extension wrote to this trip while it was
    /// open (`TripShareChangeRelay`). Screens that keep their own copy
    /// of the trip — the itinerary — read again on a change of it.
    private(set) var outsideChanges = 0

    /// The share extension added something behind the app's back: every
    /// open model of a trip it touched loads again, and an ideas offer
    /// already shown is asked again, because a new idea in the
    /// collection may lie in one of the trip's stays.
    static func changedOutside(_ change: TripShareChange) {
        for (planId, model) in byPlanId {
            let touched = change.planIds.contains(planId)
            if touched {
                model.outsideChanges += 1
                Task { await model.load() }
            }
            if (touched || change.ideas) && model.didLoadPlanIdeas {
                Task { await model.loadIdeasOfferQuietly() }
            }
        }
    }

    /// Drop the model — the plan was deleted or left, and a stale one
    /// must not answer for a plan that is created again under a new id
    /// (it never would; this keeps the map from growing for good).
    static func forget(planId: Int) {
        byPlanId[planId] = nil
    }

    /// Switch to another city of the trip (§4.2).
    ///
    /// Lands on today when that city is the one being travelled and on
    /// its first day otherwise — the same rule the screen uses when a
    /// trip is opened, because "which day of Osaka?" has the same
    /// answer whether you got there by opening the trip or by tapping
    /// across from Tokyo.
    func select(leg position: Int) {
        guard let plan, let leg = plan.legs.first(where: { $0.position == position })
        else { return }
        legIndex = position
        if let today = plan.position(on: now()), today.legIndex == position {
            dayIndex = today.dayIndex
        } else {
            dayIndex = leg.days.map(\.dayIndex).min() ?? 0
        }
    }

    var leg: TripLeg? {
        plan?.legs.first { $0.position == legIndex }
    }

    /// Show another day of the leg on screen. The one way to change the
    /// day, so the picker, a swipe and "Heute" cannot drift apart.
    func select(dayIndex: Int) {
        guard let leg, leg.days.contains(where: { $0.dayIndex == dayIndex }) else { return }
        self.dayIndex = dayIndex
    }

    /// The next or previous day of this leg, if there is one.
    func step(days delta: Int) {
        guard let leg else { return }
        let ordered = leg.days.map(\.dayIndex).sorted()
        guard let at = ordered.firstIndex(of: dayIndex) else { return }
        let target = at + delta
        guard ordered.indices.contains(target) else { return }
        dayIndex = ordered[target]
    }

    /// Where today falls in the trip, or nil when it is not a trip day.
    var todayPosition: TripDayPosition? {
        plan?.position(on: now())
    }

    /// Jump to today. Nothing happens when today is not a trip day.
    func goToToday() {
        guard let today = todayPosition else { return }
        legIndex = today.legIndex
        dayIndex = today.dayIndex
    }

    var day: TripDay? {
        leg?.days.first { $0.dayIndex == dayIndex }
    }

    /// Is the day on screen the day it is?
    ///
    /// Answered from the trip's dates, not from anything anybody
    /// pressed — the same rule the leg picker follows. Nil dates mean
    /// no: a trip nobody has placed in the year has no today.
    var isToday: Bool {
        guard let plan, let today = plan.position(on: now()) else { return false }
        return today.legIndex == legIndex && today.dayIndex == dayIndex
    }

    /// Every stop of the current day, in order across blocks — what the
    /// map numbers its pins by.
    var stopsOfDay: [TripStop] {
        day?.blocks.flatMap(\.stops) ?? []
    }

    /// Put a split block back together (§6.5): the branches go, and the
    /// block is planned once more as one, with the group in one place.
    func removeSplit(_ block: TripBlock) async {
        guard requireOnline() else { return }
        guard let index = day?.blocks.firstIndex(where: { $0.id == block.id }) else { return }
        do {
            struct Body: Encodable { let dayIndex: Int; let blockIndex: Int }
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/splits/remove",
                body: Body(dayIndex: dayIndex, blockIndex: index))
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let response: TripPlanResponse =
                try await APIClient.shared.get("/trip-planner/plans/\(planId)")
            apply(response)
            offlineSince = nil
            bundleStoredAt = offlineStore.storedAt(planId: planId)
            await sendQueuedTicks()
            // Somebody who once asked for this trip to be available
            // offline meant "keep it", not "keep that one afternoon".
            // A plan changed at breakfast has to be the plan in the
            // pocket by the time the wifi is gone.
            if bundleStoredAt != nil { scheduleBundleRefresh(after: 0) }
        } catch {
            // The plan from disk, but only when the server could not be
            // asked (§3.9). A "not found" is an answer and has to reach
            // the traveller as one.
            if TripOfflineReach.meansUnreachable(error),
               let snapshot = offlineStore.load(planId: planId) {
                // With the ticks that wait for a network on top: the
                // traveller ticked them, so they are ticked.
                apply(TripPlanResponse(plan: TripTickQueue.applied(to: snapshot.bundle.plan),
                                       droppedBlocks: nil))
                queuedStopIds = TripTickQueue.queuedStopIds(planId: planId)
                offlineBundle = snapshot.bundle
                offlineSince = snapshot.storedAt
                bundleStoredAt = snapshot.storedAt
                errorMessage = nil
                light = snapshot.bundle.lightOfDay(legIndex: legIndex, dayIndex: dayIndex)
            } else {
                errorMessage = TripErrorText.describe(error)
            }
        }
    }

    /// The bundle currently being shown from disk, if any — the source
    /// of the light hints while there is no network.
    private var offlineBundle: TripOfflineBundle?

    /// True while what is on screen came from the phone. Every screen of
    /// the trip asks this one place, so none of them needs its own rule
    /// for when a change may be tried.
    var isOffline: Bool { offlineSince != nil }

    /// The itinerary as it was stored with the plan, for the screen the
    /// trip opens on. Nil online, and for a bundle from an older build.
    var offlineItinerary: TripItineraryResponse? {
        guard isOffline else { return nil }
        return offlineBundle?.itinerary
    }

    /// Fetch the whole plan and keep it (§3.9).
    ///
    /// Returns false when it could not be stored, so the screen can say
    /// so instead of showing a stamp that means nothing.
    @discardableResult
    func downloadBundle() async -> Bool {
        isDownloadingBundle = true
        defer { isDownloadingBundle = false }
        do {
            let bundle = try await fetchBundle()
            bundleStoredAt = try offlineStore.save(bundle, planId: planId)
            offlineBundle = bundle
            TripOfflineAutoLoad.accept(planId)
            await TripOfflineThumbnails.prefetch(bundle, into: offlineStore)
            await TripOfflineDocuments.fetch(bundle, planId: planId, into: offlineStore)
            return true
        } catch {
            errorMessage = TripErrorText.describe(error)
            return false
        }
    }

    /// Keeping an existing bundle current, without saying anything.
    ///
    /// Failure here is not worth a banner: the stored plan is still the
    /// stored plan, and an error over the day screen because a refresh
    /// did not go through would train people to ignore errors.
    private func refreshBundleQuietly() async {
        guard offlineStore.has(planId: planId), !isOffline else { return }
        guard let bundle = try? await fetchBundle() else { return }
        bundleStoredAt = try? offlineStore.save(bundle, planId: planId)
        offlineBundle = bundle
        await TripOfflineThumbnails.prefetch(bundle, into: offlineStore)
        await TripOfflineDocuments.fetch(bundle, planId: planId, into: offlineStore)
    }

    /// The pending quiet refresh, if a change is waiting to reach the
    /// stored copy.
    @ObservationIgnored private var bundleRefresh: Task<Void, Never>?

    /// Keep the stored copy in step with the plan (§3.9): after a
    /// change, once the changes have stopped for a while, so ten taps
    /// in a row cost one download. A later change moves the moment.
    private func scheduleBundleRefresh(after seconds: Double = 30) {
        guard offlineStore.has(planId: planId) else { return }
        bundleRefresh?.cancel()
        bundleRefresh = Task { [weak self] in
            if seconds > 0 {
                try? await Task.sleep(for: .seconds(seconds))
            }
            guard !Task.isCancelled, let self else { return }
            await self.refreshBundleQuietly()
            self.bundleRefresh = nil
        }
    }

    /// The app is going away: a change still waiting for its quiet
    /// moment is stored now, while there may still be a network.
    func flushBundleRefresh() {
        guard bundleRefresh != nil else { return }
        bundleRefresh?.cancel()
        // Asked for a little time in the background, or the system may
        // freeze the app halfway through the download.
        let backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "trip-offline-bundle")
        bundleRefresh = Task { [weak self] in
            await self?.refreshBundleQuietly()
            self?.bundleRefresh = nil
            UIApplication.shared.endBackgroundTask(backgroundTask)
        }
    }

    private func fetchBundle() async throws -> TripOfflineBundle {
        try await Self.fetchBundle(planId: planId)
    }

    static func fetchBundle(planId: Int) async throws -> TripOfflineBundle {
        try await APIClient.shared.get(
            "/trip-planner/plans/\(planId)/bundle",
            query: ["utcOffsetMinutes": String(TimeZone.current.secondsFromGMT() / 60)],
        )
    }

    /// Forget the stored plan. Somebody who says so after a trip means
    /// it, and a bundle nobody deletes is a plan that outlives the
    /// holiday on a full phone.
    func removeBundle() {
        bundleRefresh?.cancel()
        bundleRefresh = nil
        TripOfflineAutoLoad.decline(planId)
        offlineStore.remove(planId: planId)
        bundleStoredAt = nil
        offlineBundle = nil
    }

    /// The light for the day on screen (§7.3) — a hint, nothing more.
    ///
    /// One call per day rather than one per spot: the sun is the same
    /// sky for all of them, and the difference between two stops in one
    /// city is seconds. Failure is silent on purpose. A missing light
    /// hint is a line that does not appear; an error banner over the
    /// day plan because the sun could not be computed would be the
    /// tail wagging the dog.
    func loadLight() async {
        guard let plan, plan.legs.indices.contains(legIndex) else { return }
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            let utcOffsetMinutes: Int
        }
        do {
            light = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/light",
                body: Body(
                    legIndex: legIndex,
                    dayIndex: dayIndex,
                    // The clock the traveller is reading. Right where it
                    // matters — standing there — and the honest best
                    // guess when planning from home.
                    utcOffsetMinutes: TimeZone.current.secondsFromGMT() / 60,
                ),
            )
        } catch {
            // Offline the sun is still arithmetic somebody already did
            // — it travelled with the bundle (§7.3).
            light = offlineBundle?.lightOfDay(legIndex: legIndex, dayIndex: dayIndex)
        }
    }

    /// The weather for the day on screen (§7.2).
    ///
    /// Silent on failure, like the light: a plan is still a plan in the
    /// rain, and an error banner over the day because a forecast
    /// service is down would be the tail wagging the dog. The server
    /// already distinguishes "no forecast" from "fine weather"; this
    /// only has to not lose the distinction.
    func loadForecast() async {
        guard let plan, plan.legs.indices.contains(legIndex) else { return }
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            let utcOffsetMinutes: Int
        }
        do {
            forecast = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/weather",
                body: Body(
                    legIndex: legIndex,
                    dayIndex: dayIndex,
                    utcOffsetMinutes: TimeZone.current.secondsFromGMT() / 60,
                ),
            )
        } catch {
            forecast = nil
        }
    }

    /// Ask what the weather would change about this day (§7.2, §7.1).
    ///
    /// Two calls, and the split is the whole feature: this one saves
    /// nothing. The traveller reads the moves in plain words and
    /// decides — "ungefragt umzuräumen wäre übergriffig" (§7.1), and a
    /// forecast is a weaker reason to touch somebody's day than
    /// standing in the wrong place at the wrong time.
    ///
    /// Loud on failure, unlike the forecast itself: this one was asked
    /// for by tapping a button, and a button that silently does nothing
    /// is worse than an error.
    func proposeWeatherReplan() async {
        guard let plan, plan.legs.contains(where: { $0.position == legIndex }) else { return }
        isWeatherReplanning = true
        defer { isWeatherReplanning = false }
        do {
            weatherProposal = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/weather/proposal",
                body: WeatherReplanBody(
                    legIndex: legIndex,
                    dayIndex: dayIndex,
                    utcOffsetMinutes: TimeZone.current.secondsFromGMT() / 60,
                ),
            )
        } catch {
            weatherProposal = nil
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Do it, having been asked (§7.2).
    ///
    /// The server recomputes rather than replaying the proposal, so
    /// what comes back is what happened — not what was offered a
    /// while ago to a day that may since have moved on.
    func applyWeatherReplan() async {
        guard requireOnline() else { return }
        guard let plan, plan.legs.contains(where: { $0.position == legIndex }) else { return }
        isWeatherReplanning = true
        defer { isWeatherReplanning = false }
        do {
            let response: TripWeatherApplyResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/weather/apply",
                body: WeatherReplanBody(
                    legIndex: legIndex,
                    dayIndex: dayIndex,
                    utcOffsetMinutes: TimeZone.current.secondsFromGMT() / 60,
                ),
            )
            apply(TripPlanResponse(plan: response.plan, droppedBlocks: nil))
            weatherMoves = response.moves
            weatherProposal = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Put the offer away without doing it. Declining is an answer.
    func dismissWeatherProposal() {
        weatherProposal = nil
    }

    private struct WeatherReplanBody: Encodable {
        let legIndex: Int
        let dayIndex: Int
        let utcOffsetMinutes: Int
    }

    /// Bring the day on screen from trip resolution to day resolution
    /// (§4.3) — the thing you do the evening before.
    func detailCurrentDay() async {
        guard let day, !day.detailed else { return }
        isDetailing = true
        defer { isDetailing = false }
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
        }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/days/detail",
                body: Body(legIndex: legIndex, dayIndex: dayIndex),
            )
            apply(response)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Fill in a trip that was saved before its maps existed (§4.3).
    ///
    /// The server does this by itself on a timer once the import lands,
    /// so this button is for the impatient and for the case the timer
    /// cannot cover — an import that failed and was restarted. It is
    /// the same endpoint either way, and it refuses in words when the
    /// maps are still missing.
    func fillPending() async {
        guard let plan else { return }
        isFilling = true
        defer { isFilling = false }
        struct Empty: Encodable {}
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(plan.id)/plan", body: Empty())
            apply(response)
            fillBlockedReason = nil
        } catch {
            // "die Karten sind noch nicht da" is a state to wait out,
            // not a failure — shown as such rather than in red.
            fillBlockedReason = TripErrorText.describe(error)
        }
    }

    /// Tick a spot off, or skip it (§8.5).
    ///
    /// A single write, not a replan: swiping a spot done is not a
    /// request to rearrange the afternoon. What it does do is set what a
    /// later redistribution reads as past.
    ///
    /// `settleAfter` holds the new plan back for at least that long and
    /// then lets it in animated: the card ticked by hand shows its green
    /// check first and only then moves up to the visited ones, so the
    /// tap is seen to land before the list changes under the finger.
    /// The request runs right away; only the move waits. Returns whether
    /// the tick was taken (sent or queued), so the card can drop its
    /// green check again when it was not.
    @discardableResult
    func mark(_ stop: TripStop, as status: TripStopStatus,
              settleAfter hold: Duration = .zero) async -> Bool {
        guard let plan else { return false }
        let clock = ContinuousClock()
        let started = clock.now
        func settle(_ change: () -> Void) async {
            let left = hold - (clock.now - started)
            if left > .zero { try? await Task.sleep(for: left) }
            if hold > .zero {
                withAnimation(.snappy) { change() }
            } else {
                change()
            }
        }
        // Ticking off works in a tunnel too (offline review, F2): the
        // tick waits on the phone and is shown at once.
        if isOffline {
            await settle { queue(.status(planId: plan.id, stopId: stop.rowId, status: status)) }
            return true
        }
        struct Body: Encodable {
            let stopId: Int
            let status: String
        }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(plan.id)/stops/status",
                body: Body(stopId: stop.rowId, status: status.rawValue),
            )
            await settle { apply(response) }
            return true
        } catch let error where TripOfflineReach.meansUnreachable(error) {
            await settle { queue(.status(planId: plan.id, stopId: stop.rowId, status: status)) }
            return true
        } catch {
            errorMessage = TripErrorText.describe(error)
            return false
        }
    }

    /// The stops whose tick waits for a network, for the card to say so.
    private(set) var queuedStopIds: Set<Int> = []

    private func queue(_ tick: TripQueuedTick) {
        TripTickQueue.append(tick)
        if let plan { self.plan = TripTickQueue.applied([tick], to: plan) }
        queuedStopIds = TripTickQueue.queuedStopIds(planId: planId)
        errorMessage = nil
    }

    /// Sends the ticks that waited, then reads the plan again when any
    /// of them was this trip's.
    private func sendQueuedTicks() async {
        guard !TripTickQueue.load().isEmpty else { return }
        let changed = await TripTickQueue.flush()
        queuedStopIds = TripTickQueue.queuedStopIds(planId: planId)
        if changed.contains(planId),
           let response: TripPlanResponse = try? await APIClient.shared.get("/trip-planner/plans/\(planId)") {
            apply(response)
        }
    }

    /// Write a title, a note and a link against one spot (§9.2, §10.4).
    ///
    /// Against the leg and the OSM reference, never against the stop
    /// row: a re-plan deletes and rewrites the day's stops, so a note
    /// kept on the row would last until the next settings change. The
    /// whole plan comes back, because a title changes what the day
    /// screen reads too.
    /// `onLeg` names another leg than the one on screen: a stop on the
    /// way of a journey, changed from the itinerary.
    func saveNote(_ edit: TripSpotEdit, onLeg: Int? = nil) async {
        guard requireOnline() else { return }
        struct Body: Encodable {
            let osmRef: String
            let title: String
            let note: String
            let url: String
            let dwellMinutes: Int
            let photoStop: Bool
        }
        struct Response: Decodable {
            let spotNote: TripSpotNote?
        }
        do {
            let _: Response = try await APIClient.shared.patch(
                "/trip-planner/plans/\(planId)/legs/\(onLeg ?? legIndex)/spot",
                body: Body(osmRef: edit.osmRef, title: edit.title, note: edit.note,
                           url: edit.url, dwellMinutes: edit.dwellMinutes,
                           photoStop: edit.photoStop),
            )
            // The written note reaches the screens through the plan,
            // which carries it onto every copy of the spot at once —
            // the pool row, the day row and the detail view.
            await load()
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Put a candidate from the pool into a block (§5, §8.4).
    ///
    /// The traveller overruling the solver, which is a thing the
    /// concept wants to be possible: the solver picks what fits a
    /// budget, a person picks what they want. An overfull block is
    /// reported and coloured, never refused — §8.4 is explicit that the
    /// app shows the cost of the gesture rather than blocking it.
    @discardableResult
    func place(_ candidate: TripCandidate, inBlock blockId: String, onDay day: Int) async -> Bool {
        await place(osmRef: candidate.osmRef, inBlock: blockId, onDay: day)
    }

    /// The same by its ref, for a place the spot picker has just made
    /// an idea and that this screen's plan does not hold yet.
    @discardableResult
    func place(osmRef: String, inBlock blockId: String, onDay day: Int) async -> Bool {
        guard requireOnline() else { return false }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            let blockId: String
            let osmRef: String
        }
        struct Response: Decodable {
            let plan: TripPlan
            let overfullBlockIds: [String]
        }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/pool/place",
                body: Body(legIndex: legIndex, dayIndex: day, blockId: blockId,
                           osmRef: osmRef),
            )
            plan = response.plan
            overfullBlockIds = Set(response.overfullBlockIds)
            errorMessage = nil
            return true
        } catch {
            errorMessage = TripErrorText.describe(error)
            return false
        }
    }

    /// Take a candidate out of the pool — "not this".
    ///
    /// No tombstone: a re-plan may well find it again, because the leg
    /// really does still contain that museum. A hidden list of banished
    /// spots nobody could see or undo would be worse than the honest
    /// repeat.
    func drop(_ candidate: TripCandidate) async {
        await drop(osmRef: candidate.osmRef)
    }

    private func drop(osmRef: String) async {
        guard requireOnline() else { return }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable {
            let legIndex: Int
            let osmRef: String
        }
        struct Response: Decodable {
            let plan: TripPlan
            let dropped: Bool
        }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/pool/drop",
                body: Body(legIndex: legIndex, osmRef: osmRef),
            )
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// What kind of place an idea is, wherever it is: on the list or
    /// already on a day. The stay length stays as it is.
    func setCategory(osmRef: String, _ category: String) async {
        guard requireOnline() else { return }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable {
            let legIndex: Int
            let osmRef: String
            let category: String
        }
        struct Response: Decodable {
            let plan: TripPlan
        }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/ideas/category",
                body: Body(legIndex: legIndex, osmRef: osmRef, category: category),
            )
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// How much an idea matters (ideas plan, stage 3), wherever it is:
    /// on the list or already on a day.
    /// `onLeg` names another leg than the one on screen: a stop on the
    /// way of a journey, changed from the itinerary.
    func setPriority(osmRef: String, _ priority: TripIdeaPriority, onLeg: Int? = nil) async {
        guard requireOnline() else { return }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable {
            let legIndex: Int
            let osmRef: String
            let priority: String
        }
        struct Response: Decodable {
            let plan: TripPlan
        }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/ideas/priority",
                body: Body(legIndex: onLeg ?? legIndex, osmRef: osmRef, priority: priority.rawValue),
            )
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// "Reihenfolge vorschlagen" (ideas plan, stage 4): the server orders
    /// the ideas on the day on screen and writes the order. Nothing is
    /// dropped; what would make an overfull day fit comes back in
    /// `orderAdvice` for the day screen to mark.
    ///
    /// `blockIds` orders only those windows of the day, the rest stays as
    /// it is: one excursion, or every destination of a chain.
    func orderDay(blockIds: [String]? = nil) async {
        guard requireOnline() else { return }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable {
            let legIndex: Int
            let blockIds: [String]?
        }
        struct Response: Decodable {
            let plan: TripPlan
            let overrunMinutes: Int
            let toDrop: [String]
        }
        let day = dayIndex
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/days/\(day)/order",
                body: Body(legIndex: legIndex, blockIds: blockIds),
            )
            plan = response.plan
            orderAdvice = TripOrderAdvice(
                legIndex: legIndex, dayIndex: day,
                overrunMinutes: response.overrunMinutes, toDrop: response.toDrop,
            )
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    // MARK: - On the road (reise-planen-und-unterwegs.md, stage 5)

    static func dayKey(_ legIndex: Int, _ dayIndex: Int) -> String { "\(legIndex)-\(dayIndex)" }

    func diary(dayIndex: Int) -> TripDayDiary? { diaries[Self.dayKey(legIndex, dayIndex)] }

    func stayForecast(dayIndex: Int) -> TripDayForecast? { stayForecasts[Self.dayKey(legIndex, dayIndex)] }

    /// Weather and photos of a day of the stay on screen. Quiet on
    /// failure: the day reads the same without them.
    func loadDiary(dayIndex: Int) async {
        let leg = legIndex
        guard let diary: TripDayDiary = try? await APIClient.shared.get(
            "/trip-planner/plans/\(planId)/legs/\(leg)/days/\(dayIndex)/diary") else { return }
        diaries[Self.dayKey(leg, dayIndex)] = diary
    }

    /// The forecast of one day of the stay, for its header. Only asked
    /// for days the forecast reaches; quiet when there is none.
    func loadStayForecast(dayIndex: Int) async {
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            let utcOffsetMinutes: Int
        }
        let leg = legIndex
        guard let forecast: TripDayForecast = try? await APIClient.shared.post(
            "/trip-planner/plans/\(planId)/weather",
            body: Body(legIndex: leg, dayIndex: dayIndex, utcOffsetMinutes: TimeZone.current.secondsFromGMT() / 60),
        ), forecast.available else { return }
        stayForecasts[Self.dayKey(leg, dayIndex)] = forecast
    }

    /// "Neu ordnen" on the running day: only what is still open is
    /// ordered, starting now; what no longer fits comes back with the
    /// day it would go to instead.
    func reorderFromNow(dayIndex: Int, nowMinutes: Int) async {
        guard requireOnline() else { return }
        struct Body: Encodable {
            let legIndex: Int
            let fromMinutes: Int
        }
        struct Elsewhere: Decodable {
            let osmRef: String
            let dayIndex: Int?
            let blockId: String?
        }
        struct Response: Decodable {
            let plan: TripPlan
            let overrunMinutes: Int
            let toDrop: [String]
            let elsewhere: [Elsewhere]?
        }
        let leg = legIndex
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/days/\(dayIndex)/order",
                body: Body(legIndex: leg, fromMinutes: max(0, min(24 * 60 - 1, nowMinutes))),
            )
            plan = response.plan
            reorderAdvice = response.overrunMinutes > 0
                ? TripReorderAdvice(
                    legIndex: leg, dayIndex: dayIndex, overrunMinutes: response.overrunMinutes,
                    moves: (response.elsewhere ?? response.toDrop.map { Elsewhere(osmRef: $0, dayIndex: nil, blockId: nil) })
                        .map { TripReorderAdvice.Move(osmRef: $0.osmRef, dayIndex: $0.dayIndex, blockId: $0.blockId) },
                )
                : nil
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Takes an unplanned stay onto the day as the done stop it was,
    /// into the excursion or the part at the quarters it names.
    func adoptStay(_ stay: TripDiaryStay, dayIndex: Int, blockId: String) async {
        guard requireOnline() else { return }
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            let blockId: String
        }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/visits/\(stay.visitId)/adopt",
                body: Body(legIndex: legIndex, dayIndex: dayIndex, blockId: blockId))
            plan = response.plan
            errorMessage = nil
            await loadDiary(dayIndex: dayIndex)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Takes an unplanned stay out of the diary.
    func removeStay(_ stay: TripDiaryStay, dayIndex: Int) async {
        guard requireOnline() else { return }
        do {
            let response: TripPlanResponse = try await APIClient.shared.delete(
                "/trip-planner/plans/\(planId)/visits/\(stay.visitId)")
            plan = response.plan
            errorMessage = nil
            await loadDiary(dayIndex: dayIndex)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// The way between two places in every mode, for the sheet "Weg";
    /// with a check, the arrival against the spot's hours and booked time.
    /// Nil when it could not be asked; the sheet then says so.
    func way(_ request: TripWayRequest) async -> TripWayResponse? {
        struct Check: Encodable {
            let planId: Int
            let legIndex: Int
            let dayIndex: Int
            let osmRef: String
            let departMinutes: Int
        }
        struct Body: Encodable {
            let from: TripCoordinate
            let to: TripCoordinate
            let check: Check?
        }
        let check = request.check.map {
            Check(planId: planId, legIndex: legIndex, dayIndex: $0.dayIndex, osmRef: $0.osmRef,
                  departMinutes: $0.departMinutes)
        }
        do {
            let response: TripWayResponse = try await APIClient.shared.post(
                "/trip-planner/routing/way",
                body: Body(from: request.from.coordinate, to: request.to.coordinate, check: check))
            return response
        } catch {
            return nil
        }
    }

    /// The ways of one day along the streets, for its map. Kept by day
    /// and order, so a reorder asks again and nothing else does; the
    /// server only routes the segments it has not seen.
    func dayWays(dayIndex: Int) -> [TripDayWay]? {
        guard let key = dayWaysKey(dayIndex) else { return nil }
        return dayWaysByKey[key]
    }

    func loadDayWays(dayIndex: Int) async {
        guard let key = dayWaysKey(dayIndex), dayWaysByKey[key] == nil else { return }
        let leg = legIndex
        guard let response: TripDayWaysResponse = try? await APIClient.shared.get(
            "/trip-planner/plans/\(planId)/legs/\(leg)/days/\(dayIndex)/ways") else { return }
        dayWaysByKey[key] = response.ways
    }

    private func dayWaysKey(_ dayIndex: Int) -> String? {
        guard let day = leg?.days.first(where: { $0.dayIndex == dayIndex }) else { return nil }
        let stops = TripStayPlan.stops(of: day)
        return "\(Self.dayKey(legIndex, dayIndex))|\(stops.map(\.osmRef))|\(stops.map { $0.wayMode ?? "" })"
    }

    /// Keep a mode for one segment of a day; nil goes back to the stay's.
    func setSegmentMode(_ mode: TripTransportMode?, fromRef: String, toRef: String,
                        from: TripCoordinate, to: TripCoordinate) async {
        guard requireOnline() else { return }
        struct Body: Encodable {
            let fromRef: String
            let toRef: String
            let mode: String?
            let from: TripCoordinate
            let to: TripCoordinate
        }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/segments",
                body: Body(fromRef: fromRef, toRef: toRef, mode: mode?.rawValue, from: from, to: to))
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// A break ("Mittag", "Kaffee") on the day on screen, at the end of its line.
    func addBreak(label: String, minutes: Int) async {
        guard requireOnline() else { return }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable {
            let legIndex: Int
            let label: String
            let minutes: Int
        }
        struct Response: Decodable { let plan: TripPlan }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/days/\(dayIndex)/breaks",
                body: Body(legIndex: legIndex, label: label, minutes: minutes),
            )
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    func removeBreak(_ brk: TripDayBreak) async {
        guard requireOnline() else { return }
        struct Response: Decodable { let plan: TripPlan }
        do {
            let response: Response = try await APIClient.shared.delete(
                "/trip-planner/plans/\(planId)/days/\(dayIndex)/breaks/\(brk.id)?legIndex=\(legIndex)",
            )
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Put a hard time on the day on screen (§4.4).
    ///
    /// The frame, not the content: the server re-frames the day around
    /// it and re-plans, so what comes back is a day whose blocks have
    /// the minutes the train left them.
    func addFixpoint(_ draft: TripFixpointSheet.Draft, legIndex: Int? = nil) async {
        guard requireOnline() else { return }
        let legIndex = legIndex ?? self.legIndex
        guard let plan, plan.legs.contains(where: { $0.position == legIndex }) else { return }
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            let label: String
            let at: String
            let kind: String
            let travelMinutes: Int
            let durationMinutes: Int
            /// Both or neither: the server refuses half a coordinate,
            /// and rightly — a latitude alone is not a place with a gap
            /// in it (§4.4).
            let lat: Double?
            let lon: Double?
            /// The spot this appointment is for (§4.4): the plan puts it
            /// at this hour and nowhere else.
            let spotRef: String?
            /// Why it has that hour (stage 3); only with `spotRef`.
            let pinReason: String?
            /// The fixed time this one replaces, when it was changed.
            let replaces: Int?
        }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/fixpoints",
                body: Body(
                    legIndex: legIndex,
                    dayIndex: draft.dayIndex ?? dayIndex,
                    label: draft.label,
                    at: TripClock.format(draft.minutesOfDay),
                    kind: draft.kind,
                    travelMinutes: draft.travelMinutes,
                    // A departure is an instant; only an appointment
                    // occupies time (§4.4).
                    durationMinutes: draft.kind == "departure" ? 0 : draft.durationMinutes,
                    lat: draft.place?.latitude,
                    lon: draft.place?.longitude,
                    spotRef: draft.spotRef,
                    pinReason: draft.spotRef == nil ? nil : draft.pinReason?.rawValue,
                    replaces: draft.replaces,
                ),
            )
            apply(response)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Tie an appointment already on the day to a spot of the trip, or
    /// untie it with nil (§4.4). The server re-plans: the spot moves to
    /// the appointment's hour and leaves every other day — or, untied,
    /// becomes an ordinary candidate again.
    func setFixpointSpot(_ fixpoint: TripFixpoint, spotRef: String?) async {
        guard requireOnline() else { return }
        struct Body: Encodable {
            let fixpointId: Int
            let spotRef: String?

            // Encoded as an explicit null: leaving the key out would
            // not say "untie".
            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(fixpointId, forKey: .fixpointId)
                try container.encode(spotRef, forKey: .spotRef)
            }

            enum CodingKeys: String, CodingKey { case fixpointId, spotRef }
        }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/fixpoints/spot",
                body: Body(fixpointId: fixpoint.rowId, spotRef: spotRef),
            )
            apply(response)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// The booked visit that holds this stop at its hour, if any: on the
    /// given day, or on any day of the leg (a spot is on one day only).
    func visit(holding stop: TripStop, onDay dayIndex: Int? = nil) -> TripFixpoint? {
        let days = leg?.days.filter { dayIndex == nil || $0.dayIndex == dayIndex } ?? []
        for day in days {
            if let fix = day.fixpoints.first(where: { $0.isVisit && $0.spotRef == stop.osmRef }) { return fix }
        }
        return nil
    }

    /// Send this day somewhere else, or call it home (§4.5).
    ///
    /// `nil` clears it. The server re-plans either way: a day whose
    /// destination moved but whose spots did not is a day that no
    /// longer adds up — the pool it was built from is the wrong city's.
    /// Nil when it was saved, otherwise what went wrong — the sheet
    /// shows it itself, the banner would sit behind it.
    @discardableResult
    func setDayAnchor(_ draft: TripDayAnchorSheet.Draft?) async -> String? {
        guard offlineSince == nil else { return Self.offlineText }
        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            /// Both or neither — the server refuses half a coordinate.
            let lat: Double?
            let lon: Double?
            let label: String?
            /// The hours the traveller named, as HH:MM. Omitted when
            /// they named none, and then the planner keeps estimating.
            let departAt: String?
            let returnAt: String?
            /// How far to look around the destination. Omitted when the
            /// traveller left it at the ordinary answer, so the server
            /// keeps deciding it (§4.5).
            let radiusM: Int?
        }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/days/anchor",
                body: Body(
                    legIndex: legIndex,
                    dayIndex: dayIndex,
                    lat: draft?.place.latitude,
                    lon: draft?.place.longitude,
                    label: draft?.place.name,
                    departAt: draft?.departMinutes.map(TripClock.format),
                    returnAt: draft?.returnMinutes.map(TripClock.format),
                    radiusM: draft?.radiusM,
                ),
            )
            apply(response)
            return nil
        } catch {
            return TripErrorText.describe(error)
        }
    }

    /// What the excursion sheet hands back for a time window.
    struct ExcursionDraft {
        let place: TripPlace
        let departMinutes: Int
        let returnMinutes: Int
        let radiusM: Int?
        /// The excursion to go on from, without the way back in between
        /// (Mock 18); its return is then this one's departure.
        var from: String? = nil
    }

    /// A day trip with a time window on a day (Anton, 11.11.: as many
    /// as fit). `replaceDayTrip` turns the day's whole-day trip into
    /// this one; its spots move into the window.
    /// Nil when it was saved, otherwise what went wrong, for the sheet.
    func addExcursion(_ draft: ExcursionDraft, dayIndex: Int, replaceDayTrip: Bool = false) async -> String? {
        guard offlineSince == nil else { return Self.offlineText }
        struct Body: Encodable {
            let lat: Double
            let lon: Double
            let label: String?
            let radiusM: Int?
            let departAt: String
            let returnAt: String
            let replaceDayTrip: Bool?
            let from: String?
        }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/legs/\(legIndex)/days/\(dayIndex)/excursions",
                body: Body(lat: draft.place.latitude, lon: draft.place.longitude, label: draft.place.name,
                           radiusM: draft.radiusM, departAt: TripClock.format(draft.departMinutes),
                           returnAt: TripClock.format(draft.returnMinutes),
                           replaceDayTrip: replaceDayTrip ? true : nil, from: draft.from),
            )
            apply(response)
            return nil
        } catch {
            return TripErrorText.describe(error)
        }
    }

    /// New hours or a new place for an excursion; the day is cut again.
    func updateExcursion(_ excursion: TripExcursion, _ draft: ExcursionDraft, dayIndex: Int) async -> String? {
        guard offlineSince == nil else { return Self.offlineText }
        struct Body: Encodable {
            let lat: Double
            let lon: Double
            let label: String?
            let radiusM: Int?
            let departAt: String
            let returnAt: String
        }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.patch(
                "/trip-planner/plans/\(planId)/legs/\(legIndex)/days/\(dayIndex)/excursions/\(excursion.id)",
                body: Body(lat: draft.place.latitude, lon: draft.place.longitude, label: draft.place.name,
                           radiusM: draft.radiusM, departAt: TripClock.format(draft.departMinutes),
                           returnAt: TripClock.format(draft.returnMinutes)),
            )
            apply(response)
            return nil
        } catch {
            return TripErrorText.describe(error)
        }
    }

    /// Go on from `before` to `excursion` without the way back to the
    /// quarters in between, or with `nil` go back there first (Mock 18).
    func linkExcursion(_ excursion: TripExcursion, after before: TripExcursion?, dayIndex: Int) async -> String? {
        guard offlineSince == nil else { return Self.offlineText }
        struct Body: Encodable {
            let from: String?
            enum CodingKeys: String, CodingKey { case from }
            // An explicit null unlinks; an absent key would change nothing.
            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(from, forKey: .from)
            }
        }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.patch(
                "/trip-planner/plans/\(planId)/legs/\(legIndex)/days/\(dayIndex)/excursions/\(excursion.id)",
                body: Body(from: before?.id),
            )
            apply(response)
            return nil
        } catch {
            return TripErrorText.describe(error)
        }
    }

    /// An excursion, or with `nil` the day's whole-day trip, goes to
    /// another day of the stay and takes its spots along.
    func moveExcursion(_ excursion: TripExcursion?, from dayIndex: Int, to toDayIndex: Int) async {
        guard requireOnline() else { return }
        struct Body: Encodable {
            let excursionId: String?
            let toDayIndex: Int
        }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/legs/\(legIndex)/days/\(dayIndex)/move-excursion",
                body: Body(excursionId: excursion?.id, toDayIndex: toDayIndex),
            )
            apply(response)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Take an excursion off the day; its spots go back to the ideas.
    func removeExcursion(_ excursion: TripExcursion, dayIndex: Int) async {
        guard requireOnline() else { return }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.delete(
                "/trip-planner/plans/\(planId)/legs/\(legIndex)/days/\(dayIndex)/excursions/\(excursion.id)",
            )
            apply(response)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Take one off again. The day gets its minutes back, so the server
    /// plans it again — a block still shortened for a train nobody
    /// catches would be wrong in the quietest possible way.
    func removeFixpoint(_ fixpoint: TripFixpoint) async {
        guard requireOnline() else { return }
        struct Body: Encodable { let fixpointId: Int }
        isSavingFixpoint = true
        defer { isSavingFixpoint = false }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/fixpoints/remove",
                body: Body(fixpointId: fixpoint.rowId),
            )
            apply(response)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Take a planned spot off the day and put it back in the pool
    /// (§8.4) — "nicht heute Nachmittag", as opposed to hiding, which
    /// says "nicht auf dieser Reise".
    ///
    /// It comes back with the boost §5 gives a displaced spot, and the
    /// day is not re-planned around the gap: taking one spot out is not
    /// asking for the afternoon to be rearranged.
    func returnToPool(_ stop: TripStop) async {
        guard requireOnline() else { return }
        struct Body: Encodable { let stopId: Int }
        struct Response: Decodable {
            let plan: TripPlan
            let name: String?
        }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/stops/to-pool", body: Body(stopId: stop.rowId))
            plan = response.plan
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Turn a spot down for the whole trip (§5, §20.5).
    ///
    /// Not the same gesture as putting one back in the pool: this one
    /// says "and not next time either", which is the only way to stop
    /// the search proposing a place that is simply not wanted. It is
    /// reversible — `hiddenSpots` lists what a trip has turned down and
    /// `unhide` brings one back.
    func hide(osmRef: String) async {
        guard requireOnline() else { return }
        struct Body: Encodable { let osmRef: String }
        struct Response: Decodable {
            let plan: TripPlan
            let hidden: [TripHiddenSpot]
            let wasPlanned: Bool
        }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/spots/hide", body: Body(osmRef: osmRef))
            plan = response.plan
            hiddenSpots = response.hidden
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    // MARK: - The collection and this trip (§20.3)

    /// „Ihr habt vier Ideen für Lissabon gesammelt."
    ///
    /// A question, not a handover. An idea from last year is not
    /// automatically the wish of this trip, so this only asks what lies
    /// in a leg — and what the trip already has is **marked** rather
    /// than dropped from the list: seeing that it is there is the
    /// answer to the same question.
    func loadIdeasForPlan() async {
        isLoadingPlanIdeas = true
        defer { isLoadingPlanIdeas = false }
        do {
            let response: TripIdeasForPlanResponse = try await APIClient.shared.get(
                "/trip-planner/plans/\(planId)/ideas")
            planIdeas = response.ideas
            errorMessage = nil
        } catch {
            errorMessage = "Die Ideen ließen sich nicht abfragen."
        }
    }

    /// The same question, asked quietly on the day screen: no error
    /// line when it cannot be answered, because it is an offer and the
    /// day is not about it.
    func loadIdeasOfferQuietly() async {
        do {
            let response: TripIdeasForPlanResponse = try await APIClient.shared.get(
                "/trip-planner/plans/\(planId)/ideas")
            planIdeas = response.ideas
            didLoadPlanIdeas = true
        } catch {
            // Silent on purpose.
        }
    }

    /// The ideas that lie in a leg and are not in the trip yet.
    var pendingIdeas: [TripIdeaForPlan] {
        planIdeas.filter { !$0.alreadyInTrip }
    }

    /// „Ihr habt vier Ideen für Lissabon gesammelt." — or nil when there
    /// is nothing new to say, or the same offer was waved away already.
    var ideasOffer: String? {
        _ = ideasOfferDismissals
        let pending = pendingIdeas
        guard ideasOfferMemory.shouldOffer(planId: planId, pendingCount: pending.count) else { return nil }
        return TripIdeasOffer.sentence(pending: pending) { legIndex in
            plan?.legs.first { $0.position == legIndex }?.displayTitle ?? "Aufenthalt \(legIndex + 1)"
        }
    }

    /// "Später": this many stay quiet; one more asks again.
    func dismissIdeasOffer() {
        ideasOfferMemory.dismiss(planId: planId, pendingCount: pendingIdeas.count)
        ideasOfferDismissals += 1
    }

    /// Take one idea into this trip's pool (§20.3).
    ///
    /// It goes the way a find goes (§9.2): right leg by position,
    /// duplicates merged, provenance kept — so the five rules live in
    /// one place rather than two. **The idea stays in the collection**:
    /// it is not consumed, only used.
    func takeIdea(_ idea: TripIdeaForPlan) async {
        guard requireOnline() else { return }
        struct Body: Encodable { let id: Int }
        do {
            let _: [String: String?] = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/ideas/take", body: Body(id: idea.id))
            errorMessage = nil
            // Both lists moved: the trip has a pool entry more, and the
            // idea is now marked as already here.
            await load()
            await loadIdeasForPlan()
        } catch {
            errorMessage = "\(idea.displayName) ließ sich nicht übernehmen."
        }
    }

    /// „Beim nächsten Mal" — what this trip did not use goes back into
    /// the collection (§20.3).
    ///
    /// The honest place for a spot nobody got to: better than a pool
    /// that disappears with the trip it hung off.
    func keepForNextTime(osmRefs: [String]) async {
        guard requireOnline() else { return }
        guard !osmRefs.isEmpty else { return }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable { let osmRefs: [String] }
        do {
            let response: TripKeptForNextTimeResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/pool/to-ideas", body: Body(osmRefs: osmRefs))
            keptForNextTime = response.sentence
            errorMessage = nil
        } catch {
            errorMessage = "Das ließ sich nicht für andere Reisen merken."
        }
    }

    /// Take the "no" back. The spot may be proposed again from the next
    /// re-plan on; nothing is put on a day here.
    func unhide(osmRef: String) async {
        guard requireOnline() else { return }
        struct Body: Encodable { let osmRef: String }
        struct Response: Decodable { let hidden: [TripHiddenSpot] }
        do {
            let response: Response = try await APIClient.shared.post(
                "/trip-planner/plans/\(planId)/spots/unhide", body: Body(osmRef: osmRef))
            hiddenSpots = response.hidden
            errorMessage = nil
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// What this trip has turned down. Silent on failure: an empty list
    /// is what the screen shows anyway, and a banner over a settings
    /// page because a side list could not be fetched helps nobody.
    func loadHiddenSpots() async {
        struct Response: Decodable { let hidden: [TripHiddenSpot] }
        do {
            let response: Response = try await APIClient.shared.get(
                "/trip-planner/plans/\(planId)/hidden")
            hiddenSpots = response.hidden
        } catch {
            hiddenSpots = []
        }
    }

    /// "Umplanen" — the big button of §8.5.
    ///
    /// Everything it needs beyond the plan is *where* and *when*: the
    /// position comes from CoreLocation, and which block the group is
    /// in, plus how much of it is left, come from the day's own frame
    /// (§4.1). None of it is guessed — if the day carries no block
    /// times, or the clock is outside them, or there is no fix, the
    /// button says why instead of redistributing around a made-up
    /// position. A rearranged afternoon built on a guess is worse than
    /// no rearrangement.
    /// - Parameter locationProvider: injectable for tests. Built here
    ///   rather than as a default argument because default arguments are
    ///   evaluated outside the actor, and `TripLocationProvider` is
    ///   main-actor isolated.
    /// - Parameter arrivedLate: the group only just got here (§5): the
    ///   blocks the day ran past never happened, and their stops go
    ///   back to the candidates instead of standing as a morning that
    ///   did not take place.
    func redistributeNow(
        arrivedLate: Bool = false,
        now: Date = Date(),
        locationProvider: TripLocationProvider? = nil,
    ) async {
        guard requireOnline() else { return }
        guard let plan, let day else { return }
        redistributeBlockedReason = nil

        let minutes = TripDayTimeline.minutesOfDay(now)
        guard let block = TripDayTimeline.block(in: day, at: minutes) else {
            redistributeBlockedReason = day.blocks.contains(where: { $0.startMinutes != nil })
                ? "Gerade läuft kein Block dieses Tages — umplanen lohnt erst, wenn ihr unterwegs seid."
                : "Für diesen Tag sind keine Blockzeiten gespeichert."
            return
        }

        isRedistributing = true
        defer { isRedistributing = false }

        // Only now, so a day with no running block never asks for a fix.
        let provider = locationProvider
            ?? TripLocationProvider(accuracy: kCLLocationAccuracyNearestTenMeters)
        guard let location = await provider.currentLocation() else {
            redistributeBlockedReason =
                "Ohne Standort lässt sich nicht umplanen — der Plan müsste raten, wo ihr seid."
            return
        }

        struct Body: Encodable {
            let legIndex: Int
            let dayIndex: Int
            let currentBlockId: String
            let remainingMinutes: Int
            let position: TripCoordinate
            let arrivedLate: Bool
        }
        do {
            let response: RedistributeResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(plan.id)/redistribute",
                body: Body(
                    legIndex: legIndex,
                    dayIndex: dayIndex,
                    currentBlockId: block.id,
                    remainingMinutes: TripDayTimeline.remainingMinutes(of: block, at: minutes),
                    position: TripCoordinate(
                        lat: location.coordinate.latitude,
                        lon: location.coordinate.longitude,
                    ),
                    arrivedLate: arrivedLate,
                ),
            )
            apply(TripPlanResponse(plan: response.plan, droppedBlocks: nil))
            displaced = response.displaced
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// Drag a spot into another block or day (§8.4).
    @discardableResult
    func move(_ stop: TripStop, toDayIndex: Int, toBlockId: String, position: Int? = nil) async -> Bool {
        guard let plan, requireOnline() else { return false }
        busyRequests += 1
        defer { busyRequests -= 1 }
        struct Body: Encodable {
            let stopId: Int
            let legIndex: Int
            let toDayIndex: Int
            let toBlockId: String
            let toPosition: Int?
        }
        do {
            let response: MoveStopResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(plan.id)/stops/move",
                body: Body(
                    stopId: stop.rowId,
                    legIndex: legIndex,
                    toDayIndex: toDayIndex,
                    toBlockId: toBlockId,
                    toPosition: position,
                ),
            )
            apply(TripPlanResponse(plan: response.plan, droppedBlocks: nil))
            overfullBlockIds = Set(response.overfullBlockIds)
            return true
        } catch {
            errorMessage = TripErrorText.describe(error)
            return false
        }
    }

    /// Pin a spot, or release it (§8.4).
    func setPinned(_ stop: TripStop, _ pinned: Bool) async {
        guard requireOnline() else { return }
        guard let plan else { return }
        struct Body: Encodable {
            let stopId: Int
            let pinned: Bool
        }
        do {
            let response: TripPlanResponse = try await APIClient.shared.post(
                "/trip-planner/plans/\(plan.id)/stops/pin",
                body: Body(stopId: stop.rowId, pinned: pinned),
            )
            apply(response)
        } catch {
            errorMessage = TripErrorText.describe(error)
        }
    }

    /// A write needs the server. Offline, the banner said so and every
    /// control kept working — and failing without a word. Now the
    /// refusal is the same sentence, said at the tap.
    static let offlineText = "Offline – ändern geht erst wieder mit Verbindung. Gezeigt wird der Stand auf dem Gerät."

    private func requireOnline() -> Bool {
        guard offlineSince != nil else { return true }
        errorMessage = Self.offlineText
        return false
    }

    func toggleReasons(for osmRef: String) {
        if expandedReasons.contains(osmRef) {
            expandedReasons.remove(osmRef)
        } else {
            expandedReasons.insert(osmRef)
        }
    }

    /// Why a stop is in the plan (§8.3). The stop carries its reasons
    /// since the server copies them off the pool entry on placement; a
    /// plan from an older server still has them only on the pool, so
    /// that is the fallback — and an unexplained spot honestly has no
    /// line rather than a made-up one (§15.3).
    func reasons(for stop: TripStop) -> [String] {
        if let own = stop.reasons, !own.isEmpty { return own }
        return leg?.ideas.first { $0.osmRef == stop.osmRef }?.reasons ?? []
    }

    /// Take a plan an endpoint just returned.
    ///
    /// The screens that change the *shape* of a trip — its cities —
    /// live outside this view model but have to leave it holding the
    /// new plan, or the day behind them would still show the old one.
    func replace(with response: TripPlanResponse) {
        apply(response)
    }

    private func apply(_ response: TripPlanResponse) {
        plan = response.plan
        // Both describe the last action, not the plan: a red block and a
        // "back in the pool" list must not outlive the change that
        // produced them. Callers that still have something to say set
        // them again right after.
        overfullBlockIds = []
        displaced = []
        // A plan can come back with fewer legs or days than the screen
        // was showing — clamp rather than leave the view pointing at
        // something that no longer exists.
        if let plan {
            // A trip that is running opens on the day you are actually
            // on. That is what "starting a trip" amounts to here: there
            // is no button, because a button has to be pressed on the
            // one morning nobody has their phone out (§8.5).
            if !hasPositioned, let position = plan.position(on: now()) {
                legIndex = position.legIndex
                dayIndex = position.dayIndex
            }
            hasPositioned = true
            legIndex = min(legIndex, max(0, plan.legs.count - 1))
            if let leg = plan.legs.first(where: { $0.position == legIndex }) {
                dayIndex = min(dayIndex, max(0, leg.days.count - 1))
            }
        }
        errorMessage = nil
    }
}
