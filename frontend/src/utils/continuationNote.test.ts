import { describe, it, expect } from 'vitest'
import { continuationNote } from './continuationNote'
import { continuationQuestion } from './proposalEffects'

describe('continuationNote', () => {
  it('turns the question the app asks after a card into a short status line', () => {
    const question = continuationQuestion('Album „Sommer“ mit 3 Fotos angelegt.', 'eine Collage aus dem Album machen')
    expect(continuationNote(question)).toBe('Weiter nach „Ausführen“: eine Collage aus dem Album machen')
  })

  it('says the approved program runs, not the instruction to run it', () => {
    const question = continuationQuestion(
      'Programm freigegeben, der Assistent führt es jetzt aus',
      'das freigegebene Programm ausführen und die Aufgabe abschließen',
    )
    expect(continuationNote(question)).toBe('Programm freigegeben – der Assistent führt es aus')
  })

  it('leaves a question the user wrote alone', () => {
    expect(continuationNote('Mach jetzt weiter: die Fotos taggen')).toBeNull()
    expect(continuationNote('Welche Rechnungen kamen im Mai?')).toBeNull()
  })
})
