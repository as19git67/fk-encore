import SwiftUI
import UIKit

/// What a place is, with where that was read (candidate ranking,
/// stage 4): a Wikivoyage line, the lead of the Wikipedia article, or a
/// summary of the place's own website that the server checked against
/// a quote from the page. The source is always said on screen.
struct TripSpotDescription: Codable, Equatable, Sendable {
    let text: String
    /// "wikivoyage", "wikipedia" or "website".
    let source: String
    let url: String?

    /// The line under the text: whose words these are.
    var sourceLabel: String {
        switch source {
        case "wikivoyage": return "Aus Wikivoyage (CC BY-SA)"
        case "wikipedia":  return "Aus Wikipedia (CC BY-SA)"
        case "website":    return "Zusammengefasst von der Website des Orts"
        default:           return "Quelle"
        }
    }

    /// Under the short sentence: "aus Wikivoyage", as in the mock.
    var shortSourceLabel: String {
        switch source {
        case "wikivoyage": return "aus Wikivoyage"
        case "wikipedia":  return "aus Wikipedia"
        case "website":    return "von der Website des Orts"
        default:           return ""
        }
    }

    var link: URL? { url.flatMap(URL.init(string:)) }
}

/// The description as a list section: the text, and its source as a
/// link underneath.
struct TripSpotDescriptionSection: View {
    let description: TripSpotDescription

    var body: some View {
        Section {
            // Long press selects a word with handles, as in Safari and
            // Notes; the menu then copies the selection.
            Text(description.text)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        } header: {
            Text("Beschreibung")
        } footer: {
            if let link = description.link {
                Link(description.sourceLabel, destination: link)
            } else {
                Text(description.sourceLabel)
            }
        }
    }
}

/// "Beschreibung kopieren" in a spot's "⋯": the whole text at once, for
/// where selecting it by hand is fiddly. The same entry on every kind of
/// spot (CLAUDE.md, "Aktionen an Spots in der iOS-App").
enum TripSpotCopy {
    /// The description, else the short sentence; nil where there is
    /// neither.
    static func text(description: TripSpotDescription?, summary: String?) -> String? {
        let text = description?.text ?? summary
        guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    /// The menu entry; dimmed where the spot has nothing to copy, so the
    /// menu stays the same in every state.
    static func action(description: TripSpotDescription?, summary: String?) -> TripPinSheetAction {
        let text = text(description: description, summary: summary)
        return TripPinSheetAction(id: "copyDescription", title: "Beschreibung kopieren",
                                  systemImage: "doc.on.doc", closes: false, group: .share,
                                  disabled: text == nil) {
            if let text { UIPasteboard.general.string = text }
        }
    }
}
