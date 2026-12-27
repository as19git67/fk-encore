import SwiftUI

/// A photo list under an answer, as on the web (`AssistantBlock.vue`):
/// thumbnails in a grid, a page at a time; a tap shows the photo full
/// screen in the app's viewer, walking the list's photos; the tick in the
/// corner takes a photo out of the actions below. When the answer names
/// photos, only those show until "Alle Treffer".
struct PhotoBlockView: View {
    let block: ResultBlock
    /// The photos the answer names, in its order; may lie beyond the block's rows.
    let pickIds: [Int]
    let opener: RowOpener

    @State private var loadedPicks: [AssistantPhoto] = []
    @State private var allHits = false
    @State private var pages = 1
    @State private var deselected: Set<Int> = []

    private var model: PhotoBlockModel { PhotoBlockModel(block: block, picks: loadedPicks) }

    private let columns = [GridItem(.adaptive(minimum: 76, maximum: 120), spacing: 3)]

    var body: some View {
        let model = self.model
        let picksOnly = model.picksOnly(allHits: allHits)
        let shown = model.shown(allHits: allHits, pages: pages)
        let ordered = model.ordered(allHits: allHits)
        let actionIds = model.actionIds(allHits: allHits, deselected: deselected)
        VStack(alignment: .leading, spacing: 0) {
            header(model: model, picksOnly: picksOnly)
            Divider()
            if shown.isEmpty {
                Text(pickIds.isEmpty ? "Keine Fotos" : "Fotos werden geladen …")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(12)
            } else {
                LazyVGrid(columns: columns, spacing: 3) {
                    ForEach(shown) { photo in
                        cell(photo, ordered: ordered, highlighted: !picksOnly && model.picks.contains(photo))
                    }
                }
                .padding(6)
            }
            let more = model.more(allHits: allHits, pages: pages)
            if more > 0 {
                Button("Weitere \(min(more, PhotoBlockModel.page)) zeigen") { pages += 1 }
                    .font(.footnote)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
            }
            if !deselected.isEmpty {
                HStack(spacing: 8) {
                    Text("\(deselected.count) abgewählt")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Button("Alle wieder mitnehmen") { deselected = [] }
                        .font(.footnote)
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            }
            BlockActionsView(kind: "photos", ids: actionIds, photos: ordered, opener: opener)
        }
        .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 12))
        .task(id: pickIds) { await loadPicks() }
        // Switching between the picks and every hit starts the deselection over.
        .onChange(of: allHits) { _, _ in deselected = [] }
    }

    @ViewBuilder
    private func header(model: PhotoBlockModel, picksOnly: Bool) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(picksOnly ? (model.picks.count == 1 ? "Ausgewähltes Foto" : "Ausgewählte Fotos") : block.heading)
                .font(.subheadline.weight(.semibold))
            let total = max(block.total ?? 0, model.resultIds.count)
            if picksOnly, total > model.picks.count {
                Text("\(model.picks.count) aus \(total)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if !picksOnly, total > model.rows.count, !model.rows.isEmpty {
                Text("\(model.rows.count) von \(total)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if !model.picks.isEmpty, !model.rows.isEmpty {
                Button(allHits ? "Nur Auswahl" : "Alle Treffer") { allHits.toggle() }
                    .font(.caption)
            }
            if let route = block.route {
                Button("Liste", systemImage: "arrow.up.right.square") {
                    opener.open(route: route)
                }
                .font(.caption)
                .labelStyle(.titleAndIcon)
                .accessibilityLabel("In der Liste öffnen")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private func cell(_ photo: AssistantPhoto, ordered: [AssistantPhoto], highlighted: Bool) -> some View {
        let out = deselected.contains(photo.id)
        return Button {
            opener.openPhotos(ordered, at: ordered.firstIndex(of: photo) ?? 0)
        } label: {
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let thumbnail = photo.thumbnail {
                        ThumbnailImage(thumbnail: thumbnail)
                    } else {
                        Color(.secondarySystemFill)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay {
                    if highlighted {
                        RoundedRectangle(cornerRadius: 6).strokeBorder(Color.accentColor, lineWidth: 3)
                    }
                }
                .opacity(out ? 0.4 : 1)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Foto \(photo.takenAt.map(Self.day) ?? String(photo.id)) groß ansehen")
        .overlay(alignment: .topTrailing) {
            Button {
                if out { deselected.remove(photo.id) } else { deselected.insert(photo.id) }
            } label: {
                Image(systemName: out ? "circle" : "checkmark")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Color.white)
                    .frame(width: 24, height: 24)
                    .background(Circle().fill(out ? Color.black.opacity(0.45) : Color.accentColor))
                    .padding(4)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(out ? "Foto wieder mitnehmen" : "Foto abwählen")
        }
    }

    /// "2025-06-14T…" → "14.06.2025", for the label a screen reader reads.
    static func day(_ iso: String) -> String {
        let parts = iso.prefix(10).split(separator: "-")
        guard parts.count == 3 else { return String(iso.prefix(10)) }
        return "\(parts[2]).\(parts[1]).\(parts[0])"
    }

    /// The named photos as photos: from the rows where the block holds them,
    /// else looked up by id. One the user may not see is left out.
    private func loadPicks() async {
        guard !pickIds.isEmpty else {
            loadedPicks = []
            return
        }
        let held = Dictionary(PhotoBlockModel(block: block).rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let missing = pickIds.filter { held[$0] == nil }
        var fetched: [Int: AssistantPhoto] = [:]
        if !missing.isEmpty, let photos = try? await opener.api.photos(ids: missing) {
            for photo in photos { fetched[photo.id] = photo }
        }
        loadedPicks = pickIds.compactMap { held[$0] ?? fetched[$0] }
    }
}
