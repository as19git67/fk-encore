import F4milAssistant
import SwiftUI

/// The photos of an assistant answer full screen: the app's own viewer
/// (`PhotoFullscreenView`), so zoom, details, favourite, hide, share and the
/// slideshow work as everywhere else; only the list it walks is the
/// answer's. "Diashow" opens the slideshow player instead.
///
/// The answer holds ids, the viewer needs whole photos. The photos around
/// the tapped one come first, in one small request, so the photo is on
/// screen at once; the rest follow in batches behind it, and the page stays
/// on the photo the user is looking at while the list grows. Photos the user
/// may not see (or that are gone) drop out.
struct AssistantPhotoViewer: View {
    let photos: [AssistantPhoto]
    let start: Int
    let play: Bool

    @Environment(\.dismiss) private var dismiss
    @State private var loaded: [PhotoWithCuration] = []
    @State private var index = 0
    @State private var ready = false
    @State private var error: String?
    @State private var progress = 0

    /// Photos loaded around the tapped one before the viewer opens, each way.
    static let around = 10
    static let batch = 100

    var body: some View {
        Group {
            if ready, !loaded.isEmpty {
                if play {
                    PhotoSlideshowView(photos: loaded, title: "Assistent")
                } else {
                    NavigationStack {
                        PhotoFullscreenView(photos: loaded, currentIndex: $index)
                    }
                }
            } else {
                waiting
            }
        }
        .task { await load() }
    }

    private var waiting: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            VStack(spacing: 12) {
                if let error {
                    Image(systemName: "exclamationmark.triangle")
                    Text(error).multilineTextAlignment(.center)
                } else if ready {
                    Text("Diese Fotos sind nicht mehr da.")
                } else {
                    ProgressView()
                    if play, photos.count > Self.batch {
                        Text("Fotos werden geladen … \(progress) von \(photos.count)")
                            .font(.footnote)
                            .monospacedDigit()
                    }
                }
            }
            .foregroundStyle(.white)
            .tint(.white)
            .padding()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(12)
                    .background(Circle().fill(Color.white.opacity(0.15)))
            }
            .accessibilityLabel("Schließen")
            .padding()
        }
    }

    private func load() async {
        let ids = photos.map(\.id)
        guard !ids.isEmpty else {
            ready = true
            return
        }
        let at = min(max(start, 0), ids.count - 1)
        do {
            if play {
                // The player takes its photos once: all of them first.
                var all: [PhotoWithCuration] = []
                for chunk in Self.chunks(ids, of: Self.batch) {
                    all += try await PhotoFetch.byIds(chunk)
                    progress = min(ids.count, progress + chunk.count)
                }
                loaded = all
                ready = true
                return
            }
            // The tapped photo and its neighbours: on screen after one request.
            let window = Array(ids[max(0, at - Self.around)...min(ids.count - 1, at + Self.around)])
            let first = try await PhotoFetch.byIds(window)
            show(merging: first, in: ids, keeping: ids[at])
            ready = true
            // Then the rest, so paging walks the whole answer.
            let seen = Set(window)
            let rest = ids.filter { !seen.contains($0) }
            for chunk in Self.chunks(rest, of: Self.batch) {
                guard let more = try? await PhotoFetch.byIds(chunk) else { continue }
                show(merging: more, in: ids, keeping: currentId ?? ids[at])
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private var currentId: Int? {
        loaded.indices.contains(index) ? loaded[index].id : nil
    }

    /// The loaded photos in the answer's order, the page on `keep` — or the
    /// nearest loaded photo when `keep` itself was not returned.
    private func show(merging fresh: [PhotoWithCuration], in ids: [Int], keeping keep: Int) {
        var byId = Dictionary(loaded.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for photo in fresh { byId[photo.id] = photo }
        let next = ids.compactMap { byId[$0] }
        let target = next.firstIndex { $0.id == keep }
            ?? Self.nearest(to: keep, in: ids, loaded: Set(next.map(\.id))).flatMap { id in next.firstIndex { $0.id == id } }
            ?? 0
        loaded = next
        index = target
    }

    /// The first loaded id after `id` in the answer's order, else the last one before it.
    static func nearest(to id: Int, in ids: [Int], loaded: Set<Int>) -> Int? {
        guard let at = ids.firstIndex(of: id) else { return nil }
        return ids[at...].first(where: loaded.contains) ?? ids[..<at].last(where: loaded.contains)
    }

    static func chunks(_ ids: [Int], of size: Int) -> [[Int]] {
        stride(from: 0, to: ids.count, by: size).map { Array(ids[$0..<min($0 + size, ids.count)]) }
    }
}
