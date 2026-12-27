import SwiftUI
import UIKit

/// What the reader can do with the photos or documents of one answer, at
/// once and without a selection mode (`AssistantBlockActions.vue`): put them
/// into an album, the basket or a Sammelmappe, play them, download or share
/// them, mark them as favourites or hide them. The set is what the list
/// stands for — the photos the answer named, else every hit — without the
/// ones the reader ticked off. Nothing here writes on its own: every
/// action is a tap, and the sheets ask where.
struct BlockActionsView: View {
    /// `photos` or `documents`.
    let kind: String
    /// The ids the actions work on, in the answer's order.
    let ids: [Int]
    /// The photos the list knows with their files, for the viewer and the share sheet.
    var photos: [AssistantPhoto] = []
    let opener: RowOpener

    @State private var albumOpen = false
    @State private var fileOpen = false
    @State private var shareItems: ShareItems?
    @State private var busy = false
    /// What the last action did, or why it failed; read out by VoiceOver.
    @State private var status = ""

    private var actions: [BlockAction] {
        BlockAction.available(kind: kind, count: ids.count, viewer: opener.host.photoViewer != nil, has: opener.host.hasPermission)
    }

    private var what: String { countLabel(ids.count, kind: kind) }

    var body: some View {
        let actions = self.actions
        if !actions.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Divider()
                HStack(spacing: 8) {
                    Text("\(what):")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if actions.contains(.album) {
                        Button("Album", systemImage: "rectangle.stack.badge.plus") { albumOpen = true }
                    }
                    if actions.contains(.file) {
                        Button("Ablegen", systemImage: "tray.and.arrow.down") { fileOpen = true }
                    }
                    let more = actions.filter { $0 != .album && $0 != .file }
                    if !more.isEmpty {
                        Menu {
                            ForEach(more, id: \.self) { action in
                                menuItem(action)
                            }
                        } label: {
                            Label("Mehr", systemImage: "ellipsis.circle")
                        }
                        .accessibilityLabel("Weitere Aktionen für \(what)")
                    }
                    Spacer(minLength: 0)
                    if busy { ProgressView().controlSize(.small) }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(busy)
                if !status.isEmpty {
                    Text(status)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.updatesFrequently)
                }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
            .sheet(isPresented: $albumOpen) {
                AlbumPickerSheet(photoIds: ids, api: opener.api, mayCreate: opener.host.hasPermission("albums.manage")) { message in
                    status = message
                }
            }
            .sheet(isPresented: $fileOpen) {
                FileSheet(members: ids.map { MemberRef(entityType: kind == "photos" ? "photo" : "document", id: $0) }, api: opener.api) { message in
                    status = message
                }
            }
            .sheet(item: $shareItems) { items in
                ActivitySheet(items: items.urls)
                    .ignoresSafeArea()
                    .onDisappear { items.cleanUp() }
            }
        }
    }

    @ViewBuilder
    private func menuItem(_ action: BlockAction) -> some View {
        switch action {
        case .slideshow:
            Button("Diashow", systemImage: "play.rectangle") { playSlideshow() }
        case .download:
            Button(ids.count > BlockAction.maxDownload ? "Die ersten \(BlockAction.maxDownload) als ZIP" : "Als ZIP herunterladen",
                   systemImage: "arrow.down.doc") {
                Task { await download() }
            }
        case .share:
            Button("Teilen", systemImage: "square.and.arrow.up") { Task { await share() } }
        case .favorite:
            Button("Als Favorit markieren", systemImage: "heart") { Task { await curate("favorite") } }
        case .hide:
            Button("Ausblenden", systemImage: "hand.thumbsdown") { Task { await curate("hidden") } }
        case .album, .file:
            EmptyView()
        }
    }

    /// The photos of the set, with the files the list knows.
    private var setPhotos: [AssistantPhoto] {
        let known = Dictionary(photos.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return ids.map { known[$0] ?? AssistantPhoto(id: $0, filename: nil) }
    }

    private func playSlideshow() {
        opener.openPhotos(setPhotos, at: 0, play: true)
    }

    private func download() async {
        busy = true
        status = "ZIP wird erstellt …"
        defer { busy = false }
        do {
            let data = try await opener.api.photosZip(ids: ids)
            let count = min(ids.count, BlockAction.maxDownload)
            let url = try ShareItems.write(data, name: "Fotos (\(count)).zip")
            shareItems = ShareItems(urls: [url])
            status = ids.count > BlockAction.maxDownload
                ? "Die ersten \(BlockAction.maxDownload) Fotos als ZIP bereit."
                : "\(what) als ZIP bereit."
        } catch {
            status = "Herunterladen fehlgeschlagen: \(error.localizedDescription)"
        }
    }

    /// The originals, one by one, into the share sheet.
    private func share() async {
        busy = true
        status = "Fotos werden geladen …"
        defer { busy = false }
        do {
            var photos = setPhotos
            let unknown = photos.filter { $0.filename == nil }.map(\.id)
            if !unknown.isEmpty {
                let fetched = try await opener.api.photos(ids: unknown)
                let found = Dictionary(fetched.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                photos = photos.compactMap { $0.filename == nil ? found[$0.id] : $0 }
            }
            var urls: [URL] = []
            for photo in photos {
                guard let filename = photo.filename else { continue }
                let data = try await opener.api.photoFile(filename: filename)
                urls.append(try ShareItems.write(data, name: filename))
            }
            status = ""
            if !urls.isEmpty { shareItems = ShareItems(urls: urls) }
        } catch {
            status = "Teilen fehlgeschlagen: \(error.localizedDescription)"
        }
    }

    /// Favourite or hide, one photo after another like the gallery's
    /// selection; stops at the first failure.
    private func curate(_ target: String) async {
        busy = true
        defer { busy = false }
        let verb = target == "favorite" ? "als Favorit markiert" : "ausgeblendet"
        var done = 0
        do {
            for id in ids {
                status = "\(done) von \(ids.count) \(verb) …"
                try await opener.api.setCuration(photo: id, status: target)
                done += 1
            }
            status = "\(what) \(verb)."
        } catch {
            status = "Nach \(done) von \(ids.count) abgebrochen: \(error.localizedDescription)"
        }
    }
}

/// Files handed to the share sheet; removed again once it is closed.
struct ShareItems: Identifiable {
    let id = UUID()
    let urls: [URL]

    /// A file in a fresh temporary folder, under its own name.
    static func write(_ data: Data, name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("assistant-share-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let safe = name.replacingOccurrences(of: "/", with: "_")
        let url = folder.appendingPathComponent(safe.isEmpty ? "Datei" : safe)
        try data.write(to: url, options: .atomic)
        return url
    }

    func cleanUp() {
        for url in urls {
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
        }
    }
}

/// The system share sheet.
struct ActivitySheet: UIViewControllerRepresentable {
    let items: [URL]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// "Album": the photos into an existing album, or into a new one.
struct AlbumPickerSheet: View {
    let photoIds: [Int]
    let api: AssistantAPI
    /// `albums.manage`: the server creates albums only for it.
    let mayCreate: Bool
    let done: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var albums: [AlbumChoice] = []
    @State private var loading = true
    @State private var saving = false
    @State private var search = ""
    @State private var newName = ""
    @State private var error: String?

    private var what: String { countLabel(photoIds.count, kind: "photos") }

    private var fitting: [AlbumChoice] {
        let term = search.trimmingCharacters(in: .whitespaces)
        let base = term.isEmpty ? albums : albums.filter { $0.name.localizedCaseInsensitiveContains(term) }
        return base.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Text(error).foregroundStyle(.red).font(.footnote)
                }
                if mayCreate {
                    Section("Neues Album") {
                        HStack {
                            TextField("Name", text: $newName)
                                .submitLabel(.done)
                                .onSubmit { Task { await create() } }
                            Button("Anlegen") { Task { await create() } }
                                .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                        }
                    }
                }
                Section("Bestehendes Album") {
                    if loading {
                        ProgressView().frame(maxWidth: .infinity)
                    } else if fitting.isEmpty {
                        Text("Keine Alben").foregroundStyle(.secondary)
                    }
                    ForEach(fitting) { album in
                        Button(album.name) { Task { await add(to: album.id, name: album.name) } }
                            .disabled(saving)
                    }
                }
            }
            .searchable(text: $search, prompt: "Album suchen")
            .navigationTitle("\(what) in ein Album")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Abbrechen") { dismiss() }
                }
            }
            .overlay { if saving { ProgressView() } }
        }
        .presentationDetents([.medium, .large])
        .task {
            do { albums = try await api.albums() } catch { self.error = error.localizedDescription }
            loading = false
        }
    }

    private func add(to id: Int, name: String) async {
        saving = true
        defer { saving = false }
        do {
            try await api.addToAlbum(id, photoIds: photoIds)
            done("\(what) in „\(name)“ gelegt.")
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func create() async {
        let name = newName.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let id = try await api.createAlbum(name: name)
            try await api.addToAlbum(id, photoIds: photoIds)
            done("Album „\(name)“ mit \(what) angelegt.")
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// "Ablegen" (`AddToCollectionDialog.vue`): the basket first, then the
/// Sammelmappen that take these things, and a new one on the spot.
struct FileSheet: View {
    let members: [MemberRef]
    let api: AssistantAPI
    let done: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var collections: [CollectionChoice] = []
    @State private var loading = true
    @State private var saving = false
    @State private var search = ""
    @State private var newName = ""
    @State private var error: String?

    private var type: String { members.first?.entity_type ?? "photo" }
    private var what: String { countLabel(members.count, kind: type == "photo" ? "photos" : "documents") }

    private var fitting: [CollectionChoice] {
        let term = search.trimmingCharacters(in: .whitespaces)
        return collections
            .filter { $0.takes(type) }
            .filter { term.isEmpty || $0.name.localizedCaseInsensitiveContains(term) }
            .sorted { ($0.favourite ?? false) && !($1.favourite ?? false) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Text(error).foregroundStyle(.red).font(.footnote)
                }
                Section {
                    Button {
                        Task { await run("Basket") { try await api.addToBasket(members) } }
                    } label: {
                        Label("In den Basket", systemImage: "basket")
                    }
                    .disabled(saving)
                }
                Section("Neue Sammelmappe") {
                    HStack {
                        TextField("Name", text: $newName)
                            .submitLabel(.done)
                            .onSubmit { Task { await create() } }
                        Button("Anlegen") { Task { await create() } }
                            .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                    }
                }
                Section("Sammelmappen") {
                    if loading {
                        ProgressView().frame(maxWidth: .infinity)
                    } else if fitting.isEmpty {
                        Text("Keine passende Sammelmappe").foregroundStyle(.secondary)
                    }
                    ForEach(fitting) { collection in
                        Button {
                            Task { await run(collection.name) { try await api.addToCollection(collection.id, members: members) } }
                        } label: {
                            HStack {
                                Text(collection.name).foregroundStyle(.primary)
                                Spacer()
                                if collection.favourite == true {
                                    Image(systemName: "star.fill").font(.caption).foregroundStyle(.yellow)
                                }
                            }
                        }
                        .disabled(saving)
                    }
                }
            }
            .searchable(text: $search, prompt: "Sammelmappe suchen")
            .navigationTitle("\(what) ablegen")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Abbrechen") { dismiss() }
                }
            }
            .overlay { if saving { ProgressView() } }
        }
        .presentationDetents([.medium, .large])
        .task {
            do { collections = try await api.collections() } catch { self.error = error.localizedDescription }
            loading = false
        }
    }

    private func run(_ place: String, _ work: () async throws -> Void) async {
        saving = true
        defer { saving = false }
        do {
            try await work()
            done("\(what) in „\(place)“ abgelegt.")
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func create() async {
        let name = newName.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, !saving else { return }
        // Things of one kind make a folder of that kind, as on the web.
        await run(name) { try await api.createCollection(name: name, entityType: type, members: members) }
    }
}
