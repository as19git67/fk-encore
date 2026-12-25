import type { Area } from "./index";

export const PHOTOS_AREA: Area = {
  id: "photos",
  description: "Fotos: photos by date, place, person, quality and favourites, search by content, a photo's details, albums and their shares, people, recaps, comments and activity, collages, photo books.",
  tools: [
    "list_photos",
    "photo_details",
    "search_photos",
    "list_recaps",
    "list_albums",
    "list_album_shares",
    "photo_comments",
    "photo_activity",
    "list_persons",
    "create_album",
    "add_photos_to_album",
    "set_photo_favorite",
    "create_photo_collage",
    "create_photo_book",
  ],
  rules: [
    "Photos (list_photos, search_photos) appear as a grid of pictures right below your answer. Never list them in your text — no ids, no table, no list of dates or places; say in a sentence or two how many there are and what they show (period, place), and leave the pictures to the grid.",
    'Hidden photos (ausgeblendet) are what the user put out of sight: every photo tool leaves them out of results, counts and new albums, and that is what you answer with. Set hidden = "include" (also the hidden ones) or hidden = "only" (just the hidden ones) only when the user asks for hidden photos in so many words ("auch die ausgeblendeten", "meine ausgeblendeten Fotos"), and keep it on the follow-up calls of that request. Never mention that hidden photos exist unless asked.',
    'A photo book (Fotobuch) is create_photo_book: from the photos of the previous answer (from_previous_result = true), from photo_ids or from an album (album_id). The narrowing the user asks for goes into its own arguments (max_photos, quality_min, aesthetic_min, without_recognisable_faces, weights) — never narrow with list_photos first just to shorten the book; the book keeps the best by itself.',
    'A place, a period, a person or "die besten" is list_photos with its filters; search_photos is only for what is in the picture ("Strand", "Hund", "Sonnenuntergang"). Questions about a photo\'s metadata (where, when, who, which keywords, how good) → photo_details(ids).',
  ],
  examples: [
    '"Leg ein Album mit allen Favoriten von 2025 an." → create_album(name = "Favoriten 2025", photos = {favorite: true, date_from: "2025-01-01", date_to: "2025-12-31"}) → say the album is proposed with the count the tool printed and waits for "Ausführen".',
    'After an answer listing photos: "Nur die aus München, und mach daraus ein Album." → list_photos(from_previous_result = true, place = "München") → create_album(name = …, from_previous_result = true) → say what was proposed.',
    '"Zeige mir die 20 besten Fotos aus Beispielland." → list_photos(place = "Beispielland", rank_by = "quality", direction = "desc", limit = 20) → say how many photos from there are and that the best are shown; "die besten" is rank_by = "quality", not favorite = true, and a place is list_photos(place), never search_photos.',
    '"Die 20 Fotos mit der besten Ästhetik aus dem Album aus Beispielland im März." → list_albums(place = "Beispielland", month = 3) → list_photos(album_ids = [its id], rank_by = "aesthetics", direction = "desc", limit = 20).',
    '"Zeige mir 50 Fotos, bei denen die Beschreibung einen Inhalt hat." → list_photos(has_description = true, limit = 50).',
    'After an answer listing photos: "Mach daraus ein Fotobuch mit höchstens 80 Bildern, mehr Landschaft und ohne erkennbare Gesichter." → create_photo_book(title = …, from_previous_result = true, max_photos = 80, weights = {landscape: 1}, without_recognisable_faces = true) → say the book is proposed and waits for "Ausführen".',
    '"Für Lena und Max je Jahr die 5 besten Bilder, nicht zu ähnlich, ins Album Lieblingsbilder." → list_persons → list_albums(q = "Lieblingsbilder") → list_photos(person_ids = [both ids], rank_by = "quality", direction = "desc", group_by = "person", then_by = "year", per_group = 5, distinct = true) → add_photos_to_album(album_id = the album\'s id, from_previous_result = true). A loop over persons or years is one list call, never one per person or year.',
    '"Von jedem Tag der Reise nach Beispielstadt im Jahr 2025 die 10 besten, nicht ähnlichen Fotos ins neue Album Beispielstadt." → list_photos(place = "Beispielstadt", date_from = "2025-01-01", date_to = "2025-12-31", rank_by = "quality", direction = "desc", group_by = "day", per_group = 10, distinct = true) → create_album(name = "Beispielstadt", from_previous_result = true). "Jeder Tag" is group_by = "day": the one call goes through the days itself.',
    '"Fotos aus Beispielland, auf denen Lena nicht drauf ist." → list_persons → list_photos(place = "Beispielland", without_person_ids = [the id of Lena]). "ohne Lena", "nicht mit Lena", "wo Lena fehlt" is without_person_ids, never person_ids; "Lena und Max zusammen" is person_ids = [both ids] with person_match = "all"; "mit Lena, aber ohne Max" is person_ids = [Lena] and without_person_ids = [Max].',
    'After an answer listing albums: "Geh die Alben einzeln durch, in welchen davon ist Lena drauf?" → list_persons → list_photos(person_ids = [the id of Lena], albums_from_previous_result = true, group_by = "album", per_group = 1) → name the albums with photos of her and the albums the tool printed as without any match. Going through albums one by one is this one call, never one call per album and never "cannot filter by album"; one album ("Ist Lena im Album Sommer?") is list_albums(q = "Sommer") → list_photos(person_ids = [the id of Lena], album_ids = [its id]).',
    '"Jedes Album seit 2005 mit Lena: aus jedem die 5 % besten, nicht ähnlichen Fotos ins Album beste Lena." → list_persons → list_albums(date_from = "2005-01-01", date_to = today) → list_photos(person_ids = [her id], albums_from_previous_result = true) → list_photos(albums_from_previous_result = true, rank_by = "quality", direction = "desc", group_by = "album", per_group_percent = 5, distinct = true, collect = true) → create_album(name = "beste Lena", from_collected = true). The person only chooses the albums; the pick is among all their photos (no person_ids, no from_previous_result). A loop in parts (year by year): each pick with collect = true, then one write with from_collected = true. "Nur wenn gut genug" adds quality_min (or aesthetics_min) to the pick: an album without a photo at that floor gives none.',
    '"Welches Bild von Erika hat je Monat die wenigsten Likes?" → list_persons → list_photos(person_ids = [the id of Erika], rank_by = "favorites_count", direction = "asc", group_by = "month"); "die wenigsten", "die am seltensten …", "das älteste" need direction = "asc" in the call — rank_by alone orders from the most, and the first row of each group would then be the one with the most.',
  ],
  keywords:
    "foto|bild|album|alben|collage|fotobuch|favorit|ausgeblendet|kommentar|kommentiert|like|person|aufgenommen|bibliothek|rückblick|"
    + "photo|picture|image|favourite|favorite|comment|recap|photo book",
};
