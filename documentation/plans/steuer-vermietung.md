# Belege zur vermieteten Immobilie (Anlage V)

Status: all stages implemented. The plan is in English, like the other tax plans.

## Problem

The classifier already knew rented properties: the taxonomy has
"Kapitalanlage Immobilie" with WEG-Jahresabrechnung, Wirtschaftsplan/Hausgeld,
Sondereigentumsverwaltung, Grundsteuer, Darlehen and Handwerker, and such
documents land under the tax sections `anlage-v` and `werbungskosten-v`. But no
evidence kind (`tax-evidence-kinds.ts`) belonged to those sections. So the
reading step read no amount from them, the worksheet showed no Anlage V value,
the check after the walk had nothing to judge, and the walk's block
"Vermietung" asked three yes/no questions and fed nothing. The catalogue had
Anlage V fields with scope `property`, but the app knew no property, so every
such value would have stood on "Objekt nicht zugeordnet".

## Decisions (30.12.2026, Anton: "Ja und auch implementieren")

- **The rented property is an entry of its own** (`tax_property`): a name per
  property, one Anlage V each. A Beleg is assigned in the Beleg dialog
  (`document_tax_property`). With exactly one property no assignment is
  needed; with several, an unassigned Beleg stays on "Objekt nicht
  zugeordnet" and the check says so — never guessed.
- **Six evidence kinds** for the Anlage V:
  - `weg_jahresabrechnung` — the WEG's annual statement (Einzelabrechnung):
    umlagefähige costs (Zeile 73), nicht umlagefähige costs (Zeile 76), the
    year's spending out of the Erhaltungsrücklage (Erhaltungsaufwand, Zeile
    55). The Zuführung to the Rücklage is read but feeds no field: it becomes
    deductible only once the community spends it.
  - `mietabrechnung` — the statement of the Miet- or
    Sondereigentumsverwaltung (SEV): Kaltmiete (Zeile 13), the tenant's
    Nebenkostenvorauszahlungen (Umlagen, Zeile 20), the manager's fee (Zeile
    76). The Hausgeld passed on to the WEG is read but not counted again.
  - `grundsteuerbescheid` — Grundsteuer and the other Grundbesitzabgaben.
  - `darlehen_zinsbescheinigung` — interest (Zeile 46); the Tilgung is read
    and never counted.
  - `erhaltungsrechnung` — an invoice for repairs on the rented property
    (Erhaltungsaufwand, the whole amount with material), with the hint on
    anschaffungsnahe Herstellungskosten (15 % within three years).
  - `gebaeudeversicherung` — Wohngebäude or Haus- und Grundbesitzerhaftpflicht,
    unless the WEG insures the building.
- **The Wirtschaftsplan is no Beleg.** It is the forecast for the coming year;
  the classifier already makes it a Bezug, and the WEG kind's description
  says so to the model. What counts is the Jahresabrechnung.
- **The WEG statement's values follow the statement,** not the Hausgeld paid
  in the year. Strictly by § 11 EStG one would take the advance payments of
  the year plus last year's Nachzahlung; the statement is what the Finanzamt
  usually accepts and what the user holds. A walk question can correct it
  later.
- § 35a does not apply to a rented property: the landlord deducts the costs
  as Werbungskosten instead. The existing `nebenkostenabrechnung` kind stays
  for the user's own home.

## Stages

1. **Properties, kinds, form, check** (implemented):
   - migration 0346 (`tax_property`, `document_tax_property`);
   - endpoints in `documents/tax-properties.ts` (`/documents/tax/properties`,
     `POST /documents/:id/tax/property`);
   - the six kinds in `tax-evidence-kinds.ts`;
   - catalogue field `werbungskosten_v.umgelegte_kosten` (Zeile 73);
   - values grouped per property in `currentOwners`
     (`documents/tax-form-values.ts`), labelled with the property's name;
   - the check names "Objekt nicht zugeordnet";
   - the walk's block "Vermietung" proposes its gate from these Belege;
   - field "Objekt" in the Beleg dialog, with "Neues Objekt …".
2. **Rent from the bookings** (implemented, 30.12.2026: "Mit den
   offenen Punkten weitermachen"):
   - a property names the tags of its incoming rent (`booking_tags`, migration
     0349); the incoming bookings of the year that carry all of them ("Miete"
     and the property, 31.12.2026), on accounts the caller may
     read, are the rent (`taggedBookings` in `documents/tax-properties.ts`);
   - the lease's monthly Kaltmiete and Nebenkosten-Vorauszahlung split every
     payment into Zeile 13 and Zeile 20 (`rentFromBookings` in
     `documents/tax-property-income.ts`); without both amounts everything is
     rent and a note says the Umlagen are not split;
   - a statement of the Mietverwaltung for the property and year wins: the
     bookings are then not counted, a note says so (never twice);
   - outgoing bookings with the tag are not deducted: a refund to the tenant
     belongs in Zeile 21, a note names them;
   - without `finance.view` the bookings stay out.
3. **Property details for the Vordruck** (implemented, same day):
   - migration 0347: address (Zeilen 4/5), purchase or completion date, year
     of completion, the building's cost, an own AfA rate, the booking tag
     with the lease's split, "an Angehörige vermietet";
   - the AfA (Zeile 33, `buildingAfa`): linear at the rate of § 7 Abs. 4
     EStG by the year of completion (2.5 % before 1925, 3 % from 2023, else
     2 %) or the user's own rate, months from the month of purchase in the
     first year, never beyond the building's cost; without cost, date or
     rate no AfA (never guessed);
   - a property let to relatives puts its rent and Umlagen into Zeilen 19
     and 22, with the hint on the 50 %/66 % rule;
   - the worksheet labels a property with its address and shows these values
     as "Objektangaben" and "Aus Buchungen" beside the Belege, with a link to
     the page;
   - page Finanzen › Steuer › Vermietete Objekte (`TaxPropertiesView.vue`,
     `PATCH /documents/tax/properties/:id` takes every detail).
4. **Details from existing documents** (implemented, 31.12.2026): filed tax
   returns, purchase contracts, leases and building insurances already name
   most of stage 3; the user confirms instead of typing.
   - `property_facts` job (`documents/property-facts-job.ts`): one reading per
     document in `document_property_reading` (migration 0348), one entry per
     property, since a return can hold several Anlagen V. A return is cut into
     one window per form ("Angeschafft am" / "Fertig gestellt am"); the model
     reads, `checkFacts` keeps only what the text prints
     (`documents/property-facts.ts`). Queued when a property is created, after
     classify for owners of a property, and by the button. A Bescheid is no
     source. A changed category that makes a document another kind has it read
     again (`rereadAfterCategoryChange`, also caught up by the button), and
     until then its old reading proposes nothing;
   - the building's cost is not on the Anlage V: it is AfA / rate, from full
     years of linear AfA in euros only (not the first year, not before 2002).
     The printed AfA is rounded to the euro, so years within that rounding
     count as one value;
   - proposals (`documents/property-proposals.ts`) only for empty fields, each
     option with its documents. Where documents disagree nothing is
     preselected unless one value has more than twice the documents of the
     next; the rent follows the latest lease; a tenant with the name of a
     Bezugsperson is a hint only;
   - a fifth kind, `unterlage`: any other paper with a clue like "Baujahr"
     or "Kaufpreisaufteilung" that lies in a category of rented property or
     names the street of one (`namesStreet`) — Grundsteuererklärung,
     Energieausweis, Exposé, valuation. Of a long contract the beginning is
     read and the passages around the clues, not the beginning alone;
   - a reading belongs to the property with its address or the one the
     document is assigned to. A street without its house number takes the only
     house on that street; otherwise the user picks among the addresses, once:
     the pick is stored at once (`document_street`, migration 0350, "" for
     none of them) and can be changed in the dialog. A street without its
     number is proposed in full, never replaced by another street;
   - readings without an address that are not counted are listed with "Gehört
     dazu", which assigns the document;
   - what the AfA needs and has no proposal is named with its reason
     (`gapsFor`): nothing read, no legible year, an AfA without its rate (the
     year of completion gives it), turned down before;
   - the rent's booking tag (`rentTags`) is found in two years of incoming
     bookings: those with a sum a lease names, the tenant's name or the
     property's street, in at least three months; of their tags the one other
     income does not carry is suggested, or two together where each alone lets
     in other income or both fit equally. A tag named after the property counts
     by itself, "Miete" only for the only property. Where two fit equally the
     user picks; untagged rent is named in a note, never tagged by the app;
   - a field without an answer is named above the buttons, since it stays empty
     when the rest is accepted;
   - "Aus Belegen vorschlagen" on the property, and part of "Noch offen" on
     the tax page: the walk shows the properties after the Belege
     (`TaxPropertyProposalsDialog.vue`). No detail is stored before
     "Übernehmen"; "Nicht übernehmen" is remembered
     (`tax_property_dismissal`).
   - Limits: checkboxes ("linear", "wie Vorjahr") depend on what OCR keeps of
     them; handwritten returns are read as well as OCR reads them.

Not done: the share of ownership (the 2025 Anlage V has no line for it; a
co-owned property is entered with the user's share of the cost), Zeile 34
for partly rented buildings, Sonder-AfA (§ 7b) and the five-year spread of
large repairs (Zeile 57).
