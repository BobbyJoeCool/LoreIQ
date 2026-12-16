// Picking the template a note came from, when neither its frontmatter nor its headings say.

import { type App, SuggestModal } from 'obsidian'
import type { TemplateNote } from './template'

/** A list of the vault's templates; choosing one calls `onChoose`. */
export class TemplatePicker extends SuggestModal<TemplateNote> {
  private readonly templates: TemplateNote[]
  private readonly onChoose: (template: TemplateNote) => void

  constructor(app: App, templates: TemplateNote[], onChoose: (template: TemplateNote) => void) {
    super(app)
    this.templates = templates
    this.onChoose = onChoose
    this.setPlaceholder('Which template is this note from?')
  }

  getSuggestions(query: string): TemplateNote[] {
    const wanted = query.trim().toLowerCase()
    return this.templates.filter((t) => t.name.toLowerCase().includes(wanted))
  }

  renderSuggestion(template: TemplateNote, el: HTMLElement): void {
    el.setText(template.name)
  }

  onChooseSuggestion(template: TemplateNote): void {
    this.onChoose(template)
  }
}
