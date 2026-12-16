import { describe, expect, it } from 'vitest'
import {
  findTemplate,
  guidePath,
  isTemplatePath,
  MAX_OPEN,
  matchByHeadings,
  namedTemplate,
  openParts,
  templatesFolder,
} from './template'

// Shaped like a DM's Person template: an infobox callout of fields, then headings.
const PERSON = `---
tags: NPC
template: Person
---

> [!infobox|right]+
> # Name
> ![[Image Title]]
> ### Basic Info
> **Race:**
> **Occupation:**
> **Voice:**

### Description

### Personality

### Backstory
Where were they born?

### Connections
`

// Shaped like a guild template: fields up top, rules between bold headings.
const GUILD = `**Type:**
**Headquarters:**

---

### **Overview**



---

### **Goals & Functions**

---

### **Structure**
`

const SHOP = `# Shop
## Owner Information

## Inventory
### Goods
|**Item**|**Cost**|
|---|---|
|Rope|1 gp|
`

const templates = [
  { name: 'Person', text: PERSON },
  { name: 'Guild', text: GUILD },
  { name: 'Shop', text: SHOP },
]

describe('templatesFolder', () => {
  it("reads the core Templates plugin's folder", () => {
    expect(templatesFolder('{"folder":"Templates"}')).toBe('Templates')
    expect(templatesFolder('{"folder":"/Meta/Templates/"}')).toBe('Meta/Templates')
  })

  it.each([null, '', 'not json', '{}', '{"folder":""}', '{"folder":3}'])('falls back to Templates for %j', (settings) => {
    expect(templatesFolder(settings)).toBe('Templates')
  })
})

describe('guides and templates in the vault', () => {
  it("puts a template's guide in the Guides folder inside the templates folder", () => {
    expect(guidePath('Templates', 'Person')).toBe('Templates/Guides/Person.md')
  })

  it('counts notes in the templates folder as templates, but not guides', () => {
    expect(isTemplatePath('Templates', 'Templates/Person.md')).toBe(true)
    expect(isTemplatePath('Templates', 'Templates/Shops/Tavern.md')).toBe(true)
    expect(isTemplatePath('Templates', 'Templates/Guides/Person.md')).toBe(false)
    expect(isTemplatePath('Templates', 'People/Borin.md')).toBe(false)
    expect(isTemplatePath('Templates', 'Templates/map.canvas')).toBe(false)
    expect(isTemplatePath('Templates', 'TemplatesOld/Person.md')).toBe(false)
  })

  it('finds a template by name, ignoring case', () => {
    expect(findTemplate(templates, 'person')?.name).toBe('Person')
    expect(findTemplate(templates, 'Tavern')).toBeNull()
  })
})

describe('namedTemplate', () => {
  it.each([
    ['template: Person', 'Person'],
    ['template: "Person"', 'Person'],
    ["template: 'Shop - Tavern'", 'Shop - Tavern'],
    ['template: "[[Person]]"', 'Person'],
    ['template: "[[Templates/Person|the person one]]"', 'Person'],
    ['template: Templates/Person.md', 'Person'],
  ])('reads %j as %j', (line, name) => {
    expect(namedTemplate(`---\ntags: NPC\n${line}\n---\n# Borin\n`)).toBe(name)
  })

  it.each([
    ['no frontmatter', '# Borin\ntemplate: Person\n'],
    ['no template field', '---\ntags: NPC\n---\n# Borin\n'],
    ['an empty field', '---\ntemplate:\n---\n'],
    ['the field only in the body', '---\ntags: NPC\n---\ntemplate: Person\n'],
  ])('is null with %s', (_, note) => {
    expect(namedTemplate(note)).toBeNull()
  })
})

describe('matchByHeadings', () => {
  it("matches a note to the template whose headings it shares, emphasis and case aside", () => {
    const note = '# Borin\n### description\nA smith.\n### Personality\n### Backstory\n### Connections\n'
    expect(matchByHeadings(note, templates)?.name).toBe('Person')
    expect(matchByHeadings('### Overview\nText\n### Goals & Functions\n### Structure\n', templates)?.name).toBe('Guild')
  })

  it('matches nothing when too few headings are shared', () => {
    expect(matchByHeadings('# Borin\n### Description\nA smith.\n', templates)).toBeNull()
    expect(matchByHeadings('Just a paragraph.\n', templates)).toBeNull()
  })

  it('matches nothing when two templates fit equally well', () => {
    const twins = [
      { name: 'A', text: '## One\n## Two\n' },
      { name: 'B', text: '## One\n## Two\n' },
    ]
    expect(matchByHeadings('## One\n## Two\n', twins)).toBeNull()
  })
})

describe('openParts', () => {
  it('lists the empty headings and fields of a note fresh from its template, in order', () => {
    expect(openParts(PERSON, PERSON)).toEqual([
      '**Race:**',
      '**Occupation:**',
      '**Voice:**',
      '### Description',
      '### Personality',
      '### Backstory',
      '### Connections',
    ])
  })

  it("leaves alone what the DM wrote, and keeps the template's placeholder text open", () => {
    const note = PERSON.replace('**Race:**\n', '**Race:** Dwarf\n')
      .replace('### Description\n', '### Description\nBroad and soot-stained.\n')
      .replace('### Connections\n', '### Connections\n- [[Mara]], his sister\n')
    expect(openParts(note, PERSON)).toEqual(['**Occupation:**', '**Voice:**', '### Personality', '### Backstory'])
  })

  it('treats a placeholder as written when there is no template to compare with', () => {
    expect(openParts(PERSON, null)).not.toContain('### Backstory')
    expect(openParts(PERSON, null)).toContain('### Description')
  })

  it('sees past rules, blank lines and bold headings, and reads **Label**: as a field', () => {
    expect(openParts(GUILD, GUILD)).toEqual([
      '**Type:**',
      '**Headquarters:**',
      '### **Overview**',
      '### **Goals & Functions**',
      '### **Structure**',
    ])
    expect(openParts('**Motto**: \n**Founded**: Long ago\n', null)).toEqual(['**Motto:**'])
  })

  it('keeps each placeholder of a repeated heading or field, and says which section each is under', () => {
    const template = [
      '## Act I',
      '**Name:** Villain',
      '### Summary',
      'What happens first.',
      '## Act II',
      '**Name:** Ally',
      '### Summary',
      'What happens next.',
      '',
    ].join('\n')

    expect(openParts(template, template)).toEqual([
      '**Name:** (under Act I)',
      '### Summary (under Act I)',
      '**Name:** (under Act II)',
      '### Summary (under Act II)',
    ])

    const written = template.replace('What happens first.', 'The heist.').replace('Villain', 'Odile')
    expect(openParts(written, template)).toEqual(['**Name:** (under Act II)', '### Summary (under Act II)'])
  })

  it('skips a heading straight above a deeper one, and a table under a heading is written', () => {
    expect(openParts(SHOP, SHOP)).toEqual(['## Owner Information'])
  })

  it('ignores the frontmatter, code blocks and bold words in sentences', () => {
    const note = '---\ntitle: **Not:**\n---\n```\n## Not a heading\n**Nor:**\n```\nThe **bold** smith.\n## Real\n'
    expect(openParts(note, null)).toEqual(['## Real'])
  })

  it('lists nothing for a note with everything filled', () => {
    expect(openParts('# Borin\nA smith.\n## Kin\nMara.\n**Race:** Dwarf\n', null)).toEqual([])
  })

  it(`stops at ${MAX_OPEN}`, () => {
    const note = Array.from({ length: MAX_OPEN + 5 }, (_, i) => `## Part ${i}\n`).join('')
    expect(openParts(note, null)).toHaveLength(MAX_OPEN)
  })
})
