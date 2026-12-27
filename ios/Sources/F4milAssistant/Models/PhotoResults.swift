import Foundation

/// A photo of an answer as the list knows it: enough to draw its thumbnail
/// and to open it full screen at once, before its details are loaded.
public struct AssistantPhoto: Hashable, Sendable, Identifiable {
    public let id: Int
    /// The file the thumbnail and the full image are loaded from; nil for an
    /// id the block holds beyond its rows until it has been looked up.
    public let filename: String?
    public let takenAt: String?

    public init(id: Int, filename: String?, takenAt: String? = nil) {
        self.id = id
        self.filename = filename
        self.takenAt = takenAt
    }

    /// The photo a row of a `photos` block stands for.
    init?(row: ResultRow) {
        guard let id = row.id, id > 0 else { return nil }
        let filename = row.display?.thumbnail?.filename ?? row.fields["filename"]?.stringValue
        self.init(id: id, filename: filename?.isEmpty == false ? filename : nil, takenAt: row.fields["taken_at"]?.stringValue)
    }

    var thumbnail: DisplayThumbnail? {
        filename.map { DisplayThumbnail(kind: "photo", id: id, filename: $0) }
    }
}

/// Which photos an answer names: the Markdown links to a photo the answer
/// writes (`[das beste](foto:123)`, `[…](/fotos/galerie?photoId=123)`), in
/// the order it names them. The web reads plain mentions too ("Foto 123",
/// `mentionedIds` in utils/assistantLinks.ts); the phone takes the links,
/// which is how the prompt asks the model to name an item.
public enum AnswerLinks {
    private static let itemLink = try! NSRegularExpression(
        pattern: #"\]\(\s*(?:foto|photo|bild)\s*:\s*#?(\d+)\s*\)"#,
        options: [.caseInsensitive]
    )
    private static let pageLink = try! NSRegularExpression(
        pattern: #"\]\(/fotos/galerie\?(?:[^)\s]*&)?photoId=(\d+)[^)\s]*\)"#,
        options: []
    )

    public static func photoIds(in text: String) -> [Int] {
        let range = NSRange(text.startIndex..., in: text)
        var hits: [(at: Int, id: Int)] = []
        for regex in [itemLink, pageLink] {
            for match in regex.matches(in: text, range: range) {
                guard let idRange = Range(match.range(at: 1), in: text), let id = Int(text[idRange]), id > 0 else { continue }
                hits.append((match.range.location, id))
            }
        }
        var seen = Set<Int>()
        return hits.sorted { $0.at < $1.at }.map(\.id).filter { seen.insert($0).inserted }
    }
}

/// What a photo list under an answer shows and what its actions work on —
/// the rules of `AssistantBlock.vue`, without a view, so they are testable.
public struct PhotoBlockModel: Equatable, Sendable {
    /// Thumbnails per page; "Weitere zeigen" adds the next page.
    public static let page = 60

    /// The block's rows as photos, in the block's order.
    public let rows: [AssistantPhoto]
    /// Every id of the result (the block's `ids`), else the rows'.
    public let resultIds: [Int]
    /// The photos the answer names, those the block holds plus those loaded by id.
    public let picks: [AssistantPhoto]

    public init(block: ResultBlock, picks: [AssistantPhoto] = []) {
        var held = Set<Int>()
        // A grouped list may hold a photo twice; the grid shows it once.
        rows = block.rows.compactMap(AssistantPhoto.init(row:)).filter { held.insert($0.id).inserted }
        resultIds = block.resultIds
        self.picks = picks
    }

    /// Only the picks show until the reader asks for every hit.
    public func picksOnly(allHits: Bool) -> Bool {
        !picks.isEmpty && !allHits
    }

    /// Every photo in the order shown: the picks lead, the hits follow without repeating them.
    public func ordered(allHits: Bool) -> [AssistantPhoto] {
        if picksOnly(allHits: allHits) { return picks }
        guard !picks.isEmpty else { return rows }
        let picked = Set(picks.map(\.id))
        return picks + rows.filter { !picked.contains($0.id) }
    }

    /// The photos drawn for `pages` pages.
    public func shown(allHits: Bool, pages: Int) -> [AssistantPhoto] {
        let all = ordered(allHits: allHits)
        if picksOnly(allHits: allHits) { return all }
        return Array(all.prefix(max(Self.page * max(pages, 1), picks.count)))
    }

    /// Rows held beyond those drawn: "Weitere zeigen" draws them.
    public func more(allHits: Bool, pages: Int) -> Int {
        if picksOnly(allHits: allHits) { return 0 }
        return max(0, ordered(allHits: allHits).count - shown(allHits: allHits, pages: pages).count)
    }

    /// What the actions work on: the picks, else every hit of the result,
    /// without the photos the reader took out.
    public func actionIds(allHits: Bool, deselected: Set<Int>) -> [Int] {
        let base = picksOnly(allHits: allHits) ? picks.map(\.id) : resultIds
        return base.filter { !deselected.contains($0) }
    }
}

/// One thing a photo or document list offers on the whole result.
public enum BlockAction: String, CaseIterable, Sendable {
    case album, file, slideshow, download, share, favorite, hide

    /// The share sheet takes the originals one by one; more would stall the phone.
    public static let maxShare = 30
    /// The server zips at most this many (`MAX_DOWNLOAD_PHOTOS` in collections/photo-download.ts).
    public static let maxDownload = 500

    /// The actions of a list of `kind`, for someone with these permissions;
    /// `viewer` says whether the app can show photos full screen.
    public static func available(kind: String, count: Int, viewer: Bool, has: (String) -> Bool) -> [BlockAction] {
        guard count > 0 else { return [] }
        switch kind {
        case "photos":
            var out: [BlockAction] = []
            if has("photos.upload") { out.append(.album) }
            out.append(.file)
            if viewer, count > 1 { out.append(.slideshow) }
            out.append(.download)
            if count <= maxShare { out.append(.share) }
            if has("photos.delete") { out += [.favorite, .hide] }
            return out
        case "documents", "document":
            return [.file]
        default:
            return []
        }
    }
}

/// "20 Fotos" / "1 Dokument".
public func countLabel(_ count: Int, kind: String) -> String {
    if kind == "photos" { return "\(count) \(count == 1 ? "Foto" : "Fotos")" }
    return "\(count) \(count == 1 ? "Dokument" : "Dokumente")"
}

/// Which photo list shows the photos an answer names (`picksOf` in
/// AssistantMessage.vue).
public enum AnswerPhotoPicks {
    /// The tool of the list made up for photos an answer names without a list of its own.
    static let answerTool = "answer"

    /// The blocks to show: an answer that names photos keeps only the photo
    /// lists holding one of them, and gets a list of its own when none has
    /// rows (a program went through the photos and returned no list).
    public static func blocks(_ blocks: [ResultBlock], named: [Int]) -> [ResultBlock] {
        guard !named.isEmpty else { return blocks }
        let hasPhotoRows = blocks.contains { $0.kind == "photos" && !$0.rows.isEmpty }
        var out = blocks.filter { $0.kind != "photos" || !picks(of: $0, in: blocks, named: named).isEmpty }
        if !hasPhotoRows {
            out.append(ResultBlock(kind: "photos", tool: answerTool, rows: [], total: named.count))
        }
        return out
    }

    /// The named photos one list shows first. The last photo list with rows
    /// takes all of them (a named photo may lie beyond its first hits; it is
    /// loaded by id), every other only those it holds.
    public static func picks(of block: ResultBlock, in blocks: [ResultBlock], named: [Int]) -> [Int] {
        guard block.kind == "photos", !named.isEmpty else { return [] }
        if block.tool == answerTool, block.rows.isEmpty { return named }
        if let last = blocks.last(where: { $0.kind == "photos" && !$0.rows.isEmpty }), last == block { return named }
        let held = Set(block.rows.compactMap(\.id))
        return named.filter { held.contains($0) }
    }
}

extension ResultBlock {
    /// Every id of the result the block shows: the block's `ids`, else its
    /// rows' — unique, in order. What the actions under the list work on.
    public var resultIds: [Int] {
        let all = self.ids?.isEmpty == false ? self.ids! : rows.compactMap(\.id)
        var seen = Set<Int>()
        return all.filter { $0 > 0 && seen.insert($0).inserted }
    }
}
