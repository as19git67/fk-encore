import FKPhotosLib
import SwiftUI
import WidgetKit

/// The Live Activity for a running trip day (#768 §1). The content
/// itself is computed in the package (`TripDayActivityContent`,
/// `TripDayActivityManager`); this only lays it out for the Lock
/// Screen and the Dynamic Island.
struct TripDayLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TripDayActivityAttributes.self) { context in
            TripDayLockScreenView(attributes: context.attributes, state: context.state)
                .activityBackgroundTint(Color.clear)
                .widgetURL(AppDeepLink.url(for: .tripDay(planId: context.attributes.planId)))
        } dynamicIsland: { context in
            // Narrow on purpose (Anton, 1.12.): the compact island said
            // "map" and a cut-off "Ausflug nach…" across the whole width.
            // Now it says what comes next and when — an icon for what it
            // is, a clock time for when — and the names wait for the
            // expanded view, where there is room for them.
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    TripIslandHere(state: state)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    TripIslandTime(state: state)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    TripIslandDetails(state: state)
                }
            } compactLeading: {
                TripIslandIcon(state: state)
            } compactTrailing: {
                TripIslandCompactTime(state: state)
            } minimal: {
                TripIslandIcon(state: state)
            }
            .widgetURL(AppDeepLink.url(for: .tripDay(planId: context.attributes.planId)))
            .keylineTint(.accentColor)
        }
    }
}

/// What the one time on the compact island is: the next fixed time, the
/// next spot's start, or — with neither — the end of the block.
private enum TripIslandSlot {
    case fixed(minutes: Int, label: String?)
    case spot(minutes: Int, name: String?)
    case blockEnd(minutes: Int)

    init?(_ state: TripDayActivityAttributes.ContentState) {
        if let next = state.nextUp {
            switch next.kind {
            case .fixed: self = .fixed(minutes: next.minutes, label: next.name)
            case .spot: self = .spot(minutes: next.minutes, name: next.name)
            }
        } else if let end = state.blockEndMinutes {
            self = .blockEnd(minutes: end)
        } else {
            return nil
        }
    }

    var minutes: Int {
        switch self {
        case .fixed(let m, _), .spot(let m, _), .blockEnd(let m): return m
        }
    }

    var symbol: String {
        switch self {
        case .fixed: return "pin.fill"
        case .spot: return "mappin.and.ellipse"
        case .blockEnd: return "flag.checkered"
        }
    }

    /// The word over the time in the expanded island.
    var caption: String {
        switch self {
        case .fixed: return "Termin"
        case .spot: return "Nächster Spot"
        case .blockEnd: return "Ende"
        }
    }
}

/// The compact leading / minimal icon: what the time beside it is for.
private struct TripIslandIcon: View {
    let state: TripDayActivityAttributes.ContentState

    var body: some View {
        Image(systemName: TripIslandSlot(state)?.symbol ?? "map")
            .foregroundStyle(state.overrunMinutes > 0 ? Color.orange : Color.accentColor)
    }
}

/// The compact trailing time: "14:30", orange while the block runs late.
private struct TripIslandCompactTime: View {
    let state: TripDayActivityAttributes.ContentState

    var body: some View {
        if let slot = TripIslandSlot(state) {
            Text(TripClock.format(slot.minutes))
                .font(.caption2.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(state.overrunMinutes > 0 ? Color.orange : Color.primary)
        }
    }
}

/// Expanded, left: where the group is.
private struct TripIslandHere: View {
    let state: TripDayActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(state.currentStopName == nil ? "Jetzt" : (state.stopConfirmed ? "Hier" : "Laut Plan"))
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(state.currentStopName ?? "Unterwegs")
                .font(.subheadline.weight(.semibold))
                .lineLimit(2)
        }
        .padding(.leading, 4)
    }
}

/// Expanded, right: the next time, large.
private struct TripIslandTime: View {
    let state: TripDayActivityAttributes.ContentState

    var body: some View {
        if let slot = TripIslandSlot(state) {
            VStack(alignment: .trailing, spacing: 2) {
                Text(slot.caption)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(TripClock.format(slot.minutes))
                    .font(.title3.weight(.semibold))
                    .monospacedDigit()
            }
            .padding(.trailing, 4)
        }
    }
}

/// Expanded, below: what comes next by name, the fixed time, the block.
private struct TripIslandDetails: View {
    let state: TripDayActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let next = state.nextStopName {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.forward.circle")
                        .foregroundStyle(.secondary)
                    Text("Weiter zu \(next)").lineLimit(1)
                    if let eta = state.nextStopEtaMinutes {
                        Spacer(minLength: 4)
                        Text(TripClock.format(eta)).monospacedDigit().foregroundStyle(.secondary)
                    }
                }
                .font(.caption)
            }
            if let fixed = state.nextFixedMinutes {
                HStack(spacing: 4) {
                    Image(systemName: "pin.fill")
                        .foregroundStyle(.secondary)
                    Text(state.nextFixedLabel ?? "Fester Termin").lineLimit(1)
                    Spacer(minLength: 4)
                    Text(TripClock.format(fixed)).monospacedDigit().foregroundStyle(.secondary)
                }
                .font(.caption)
            }
            HStack(spacing: 4) {
                if let label = state.blockLabel {
                    Text(label).lineLimit(1)
                }
                if let end = state.blockEndMinutes {
                    Text("bis \(TripClock.format(end))").monospacedDigit()
                }
                if state.overrunMinutes > 0 {
                    Text("· \(state.overrunMinutes) Min. später").foregroundStyle(.orange)
                }
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
            if let light = state.lightHintText {
                Text(light).font(.caption2).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
    }
}

private struct TripDayLockScreenView: View {
    let attributes: TripDayActivityAttributes
    let state: TripDayActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Label(attributes.dayTitle, systemImage: "map")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                if let endMinutes = state.blockEndMinutes {
                    Text("bis \(TripClock.format(endMinutes))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            if let label = state.blockLabel {
                Text(label).font(.headline)
            }
            TripDayStopLine(state: state)
            if state.overrunMinutes > 0 {
                Text("\(state.overrunMinutes) Min. später als geplant")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
            if let lightHint = state.lightHintText {
                Text(lightHint).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding()
    }
}

/// "Im Museum" / "Auf dem Weg zu Aussichtspunkt" / "Unterwegs" — the one
/// line both presentations share.
private struct TripDayStopLine: View {
    let state: TripDayActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 4) {
            if let current = state.currentStopName {
                // "Hier" from a geofence, not a tick: a green check read
                // as "erledigt" (Anton, 28.11.), which it never meant.
                Image(systemName: state.stopConfirmed ? "location.circle.fill" : "mappin.circle")
                    .foregroundStyle(state.stopConfirmed ? Color.accentColor : .secondary)
                Text(current).font(.subheadline).lineLimit(1)
            } else {
                Text("Unterwegs").font(.subheadline).foregroundStyle(.secondary)
            }
            if let next = state.nextStopName {
                Text("· weiter zu \(next)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }
}
