/** The continuation of a program card (`SCRIPT_CONTINUATION` on the server). */
const SCRIPT_CONTINUATION = 'das freigegebene Programm ausführen und die Aufgabe abschließen'

const CONTINUATION_PATTERN = /^Die Karte ist ausgeführt(?:: [\s\S]*?)?\. Mach jetzt weiter: ([\s\S]+)$/

/**
 * What the chat shows in place of a question the app asked itself after a
 * card ran: the sentence goes to the model as it is (the server finds the
 * card by its words), but to the user it read like an instruction they never
 * gave. A short status line says what happens instead; null for a question
 * the user wrote.
 */
export function continuationNote(question: string): string | null {
  const match = CONTINUATION_PATTERN.exec(question.trim())
  if (!match) return null
  const next = (match[1] ?? '').trim().replace(/[.\s]+$/, '')
  if (next === SCRIPT_CONTINUATION) return 'Programm freigegeben – der Assistent führt es aus'
  return `Weiter nach „Ausführen“: ${next}`
}
