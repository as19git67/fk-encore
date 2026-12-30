# Belege zur vermieteten Immobilie (Anlage V)

Status: stage 1 implemented. The plan is in English, like the other tax plans.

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
2. **Rent from the bookings:** incoming rent on an account as a source for
   Zeile 13 where no Mietverwaltung sends a statement; the bookings tagged
   with the property.
3. **Property details for the Vordruck:** address, share of ownership,
   purchase date and building value for the AfA (Zeile 33 ff.), "an
   Angehörige vermietet" per property instead of per return; a page to manage
   the properties outside the Beleg dialog.
