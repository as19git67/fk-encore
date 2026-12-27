import Foundation
import F4milCore

/// The REST side of the assistant: everything but the stream. Thin on
/// purpose — the backend was built for a second client already
/// (documentation/plans/assistent-ios.md, "What is there"); this maps its
/// endpoints one to one onto `APIClient`.
public struct AssistantAPI: Sendable {
    let client: APIClient

    public init(client: APIClient = .shared) {
        self.client = client
    }

    /// The server the app talks to; the web app lives under `/app` on it.
    public func serverURL() async -> URL {
        await client.baseURL
    }

    // MARK: - Conversations

    public func conversations() async throws -> [ConversationSummary] {
        let reply: ConversationList = try await client.get("/assistant/conversations")
        return reply.conversations
    }

    /// A new conversation, with the objects it is about as its working set
    /// (a selection of photos, the documents a reply is for).
    public func createConversation(context: [ContextRef] = []) async throws -> ConversationSummary {
        if context.isEmpty {
            return try await client.post("/assistant/conversations", body: EmptyBody())
        }
        return try await client.post(
            "/assistant/conversations",
            body: CreateConversationBody(context: Array(context.prefix(ContextRef.maxItems)))
        )
    }

    public func conversation(_ id: Int) async throws -> ConversationDetail {
        try await client.get("/assistant/conversations/\(id)")
    }

    public func deleteConversation(_ id: Int) async throws {
        let _: Deleted = try await client.delete("/assistant/conversations/\(id)")
    }

    // MARK: - Turns

    /// Starts a turn; it returns at once and the answer comes over the
    /// stream of `turnId`. A refusal (empty question, model gate, rate
    /// limit) is this call's error.
    public func startTurn(conversation id: Int, message: String, turnId: String) async throws {
        let _: TurnStarted = try await client.post(
            "/assistant/conversations/\(id)/turns",
            body: StartTurnBody(message: message, turnId: turnId)
        )
    }

    /// False when the turn had already finished.
    public func cancelTurn(_ turnId: String) async throws -> Bool {
        let reply: Cancelled = try await client.post("/assistant/turns/\(turnId)/cancel", body: EmptyBody())
        return reply.cancelled
    }

    /// The socket that watches a turn. `resume` once the turn was started
    /// and the first socket dropped: the server then refuses an unknown turn
    /// at once instead of waiting for a question that never comes.
    public func streamRequest(turnId: String, resume: Bool) async -> URLRequest {
        await client.webSocketRequest(
            path: "/assistant/turns/\(turnId)/stream",
            query: resume ? ["resume": "true"] : nil
        )
    }

    public func modelGate() async throws -> ModelGate {
        try await client.get("/assistant/model-gate")
    }

    // MARK: - Proposals (stage 4)

    /// Runs a proposed action as the user. A failure of the action itself
    /// comes back as the proposal with `error` set and still pending; the
    /// body is an empty object because the endpoint reads `edits` from it
    /// and Encore parses the body on every call.
    public func executeProposal(_ id: Int) async throws -> Proposal {
        try await client.post("/assistant/proposals/\(id)/execute", body: EmptyBody())
    }

    public func discardProposal(_ id: Int) async throws -> Proposal {
        try await client.post("/assistant/proposals/\(id)/discard", body: EmptyBody())
    }

    /// Takes back a write that ran at once; refused (with `error` set) when the note was changed since.
    public func undoProposal(_ id: Int) async throws -> Proposal {
        try await client.post("/assistant/proposals/\(id)/undo", body: EmptyBody())
    }

    // MARK: - Files behind the rows

    /// The PDF of a document, for the preview.
    public func documentFile(id: Int) async throws -> Data {
        try await client.downloadData("/documents/\(id)/file")
    }

    /// A file the API serves behind the user's token at an arbitrary path,
    /// e.g. a card's `result_download` (a report's or a letter's PDF).
    public func file(at path: String) async throws -> Data {
        try await client.downloadData(path)
    }

    /// The small image for a row: a photo scaled to `width`, a document's first page.
    public func thumbnail(_ thumbnail: DisplayThumbnail, width: Int) async throws -> Data {
        switch thumbnail.kind {
        case "photo":
            guard let filename = thumbnail.filename, !filename.isEmpty else { throw APIError.invalidResponse }
            return try await client.downloadData("/photos/file/\(filename)", query: ["w": String(width)])
        case "document":
            return try await client.downloadData("/documents/\(thumbnail.id)/thumbnail")
        default:
            throw APIError.invalidResponse
        }
    }

    // MARK: - Actions on a result's photos and documents

    /// Id, file and date of photos by id, in the order asked for; ids the
    /// user may not see (or that are gone) drop out. Asked in batches, so a
    /// result of 2000 ids does not make one endless URL.
    public func photos(ids: [Int]) async throws -> [AssistantPhoto] {
        var found: [Int: AssistantPhoto] = [:]
        var start = 0
        while start < ids.count {
            let batch = Array(ids[start..<min(start + Self.detailsBatch, ids.count)])
            start += Self.detailsBatch
            let reply: PhotoDetails = try await client.get(
                "/photos/details",
                query: ["ids": batch.map(String.init).joined(separator: ",")]
            )
            for photo in reply.photos {
                found[photo.id] = AssistantPhoto(id: photo.id, filename: photo.filename, takenAt: photo.taken_at)
            }
        }
        return ids.compactMap { found[$0] }
    }

    static let detailsBatch = 100

    /// The full-size file of a photo, for the share sheet.
    public func photoFile(filename: String) async throws -> Data {
        try await client.downloadData("/photos/file/\(filename)")
    }

    /// The originals of up to 500 photos as one ZIP.
    public func photosZip(ids: [Int]) async throws -> Data {
        try await client.postForData("/collections/photo-download", body: IdsBody(ids: Array(ids.prefix(BlockAction.maxDownload))))
    }

    /// Favourite or hide one photo (`visible`, `favorite`, `hidden`).
    public func setCuration(photo id: Int, status: String) async throws {
        let _: Ignored = try await client.patch("/photos/\(id)/curation", body: CurationBody(status: status))
    }

    public func albums() async throws -> [AlbumChoice] {
        let reply: AlbumList = try await client.get("/albums")
        return reply.albums
    }

    /// A new album; its id.
    public func createAlbum(name: String) async throws -> Int {
        let reply: Created = try await client.post("/albums", body: CreateAlbumBody(name: name, description: nil))
        return reply.id
    }

    public func addToAlbum(_ albumId: Int, photoIds: [Int]) async throws {
        let _: Ignored = try await client.post(
            "/albums/photos/batch",
            body: AlbumBatchBody(albumIds: [albumId], photoIds: photoIds, action: "add")
        )
    }

    /// The Sammelmappen the user may file into, last opened first.
    public func collections() async throws -> [CollectionChoice] {
        let reply: CollectionList = try await client.get("/collections", query: ["sort": "last_opened"])
        return reply.items
    }

    public func addToBasket(_ members: [MemberRef]) async throws {
        let _: Ignored = try await client.post("/collections/basket/members", body: MembersBody(members: members))
    }

    public func addToCollection(_ id: Int, members: [MemberRef]) async throws {
        let _: Ignored = try await client.post("/collections/\(id)/members", body: MembersBody(members: members))
    }

    /// A new Sammelmappe holding `members`; typed when they are all of one kind.
    public func createCollection(name: String, entityType: String?, members: [MemberRef]) async throws {
        let _: Ignored = try await client.post(
            "/collections",
            body: CreateCollectionBody(name: name, entity_type: entityType, members: members)
        )
    }

    // MARK: - Wire shapes

    private struct ConversationList: Decodable { let conversations: [ConversationSummary] }
    private struct Deleted: Decodable { let deleted: Bool }
    private struct Cancelled: Decodable { let cancelled: Bool }
    private struct TurnStarted: Decodable { let turnId: String }
    private struct StartTurnBody: Encodable { let message: String; let turnId: String }
    private struct CreateConversationBody: Encodable { let context: [ContextRef] }
    struct EmptyBody: Encodable {}
    /// A reply whose fields the app does not read.
    private struct Ignored: Decodable {}
    private struct Created: Decodable { let id: Int }
    private struct IdsBody: Encodable { let ids: [Int] }
    private struct CurationBody: Encodable { let status: String }
    private struct AlbumList: Decodable { let albums: [AlbumChoice] }
    private struct CreateAlbumBody: Encodable { let name: String; let description: String? }
    private struct AlbumBatchBody: Encodable { let albumIds: [Int]; let photoIds: [Int]; let action: String }
    private struct CollectionList: Decodable { let items: [CollectionChoice] }
    private struct MembersBody: Encodable { let members: [MemberRef] }
    private struct CreateCollectionBody: Encodable { let name: String; let entity_type: String?; let members: [MemberRef] }
    private struct PhotoDetails: Decodable {
        struct Photo: Decodable { let id: Int; let filename: String; let taken_at: String? }
        let photos: [Photo]
    }
}

/// An album to add photos to.
public struct AlbumChoice: Decodable, Hashable, Identifiable, Sendable {
    public let id: Int
    public let name: String
}

/// A Sammelmappe to file into (`CollectionSummary`, only what the sheet reads).
public struct CollectionChoice: Decodable, Hashable, Identifiable, Sendable {
    public let id: Int
    public let name: String
    /// The one type it holds (`photo`, `document`, …), or nil for any.
    public let entity_type: String?
    /// `manual` or `rule`; a rule collection fills itself and takes nothing by hand.
    public let kind: String?
    public let favourite: Bool?
    public let archived_at: String?

    /// Whether things of `type` can be put in by hand.
    public func takes(_ type: String) -> Bool {
        kind != "rule" && archived_at == nil && (entity_type == nil || entity_type == type)
    }
}

/// One thing in a basket or a Sammelmappe.
public struct MemberRef: Encodable, Hashable, Sendable {
    public let entity_type: String
    public let entity_id: Int

    public init(entityType: String, id: Int) {
        self.entity_type = entityType
        self.entity_id = id
    }
}

/// The id a client picks for a turn before posting it, so it can watch the
/// stream under that id (`TURN_ID_RE` in assistant/live.ts: 8–64 of
/// `[A-Za-z0-9_-]`).
public enum TurnID {
    public static func make() -> String {
        UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    public static func isValid(_ id: String) -> Bool {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_-"))
        return (8...64).contains(id.count)
            && id.unicodeScalars.allSatisfy { $0.isASCII && allowed.contains($0) }
    }
}
