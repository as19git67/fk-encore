import type { Area } from "./index";

export const HOME_AREA: Area = {
  id: "home",
  description:
    "Haus: the handbook of the house — technical systems (heating, water softener, ventilation, taps), their guides, items in place, spare parts with stock, dated notes, and maintenance readings such as water hardness or system pressure.",
  tools: [
    "list_home_systems",
    "home_system_detail",
    "find_home_part",
    "add_home_note",
    "adjust_part_stock",
    "create_guide",
    "update_home_system",
    "update_part",
    "add_item",
    "update_item",
  ],
  borrows: ["latest_readings", "record_meter_reading", "create_meter"],
  rules: [
    "A how-to answer comes from the guides of home_system_detail; repeat their steps and warnings, never add steps of your own. Without a guide, say there is none.",
    "Find a system or a part by its name first (list_home_systems q, find_home_part q); never guess an id. Two candidates: ask which one.",
    "Building up the handbook: a further guide is create_guide; data of a system (manufacturer, model, location, installed_on) update_home_system; one unit in place (an aerator of one tap with thread and wrench size) add_item, changed with update_item; a spare part's data or which systems it fits update_part; a new measuring point (\"Wasserhärte\", \"Anlagendruck\") create_meter with kind level. These take the name of the system, part or item; two candidates: ask which one.",
    "A maintenance value (\"Härte 6,5\", \"Druck 1,4 bar\") is a reading: home_system_detail names the system's meters, then record_meter_reading. \"Salz nachgefüllt\", \"Filter gewechselt\" is a note (add_home_note). Taking out or buying a spare part changes its stock (adjust_part_stock).",
  ],
  examples: [
    '"Wie entkalke ich den Perlator in der Küche?" → list_home_systems(q = "Perlator") → home_system_detail(system_id) → the steps of the guide.',
    '"Habe gerade Salz in die Enthärtung gefüllt, Härte jetzt 6,5" → list_home_systems(q = "Enthärtung") → home_system_detail(system_id) → add_home_note(body = "Salz nachgefüllt") and record_meter_reading(meter_id = the hardness meter, value = 6.5).',
    '"Welche Ersatzteile sind aufgebraucht?" → find_home_part(empty = true).',
  ],
  keywords:
    "haus(?!\\p{L})|hausanlage|therme|enthärt|wasserenthärt|perlator|armatur|ersatzteile?|"
    + "wartung|anleitung|bedienungsanleitung|entkalk|salz|wasserhärte|härte|anlagendruck|lagerort|"
    + "home system|spare parts?|maintenance|softener",
};
