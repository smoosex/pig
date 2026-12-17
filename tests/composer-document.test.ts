import { describe, expect, test } from 'bun:test'
import { composerUserMessage, restoredPromptToComposerDocument, serializeComposerDocument, textToComposerDocument, trimComposer } from '../src/renderer/src/components/composer/document'
import { filterSlashCommands, slashQuery } from '../src/renderer/src/components/composer/commands'
import { createInlinePastedTextDisplayMetadata } from '../src/shared/pasted-text'
import { parseExpandedSkillPrompt } from '../src/shared/skill-mentions'
import type { SlashCommand } from '../src/shared/api'

describe('composer document protocol', () => {
  test('preserves blank lines and literal backslash sequences in edited queue text', () => {
    const text = '第一段\n\n第二段 \\n 不换行\n'
    expect(serializeComposerDocument(textToComposerDocument(text))).toEqual({ text, attachments: [], mentions: [], skillMentions: [] })
  })

  test('round-trips clipboard line endings as LF', () => {
    expect(serializeComposerDocument(textToComposerDocument('a\r\nb\rc')).text).toBe('a\nb\nc')
    expect(serializeComposerDocument(textToComposerDocument('a\r\n\r\nb\n')).text).toBe('a\n\nb\n')
  })

  test('serializes hard breaks as newlines before assigning pasted-text offsets', () => {
    const document = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '开头🐷' }, { type: 'hardBreak' }, { type: 'text', text: '下一行' }] },
        { type: 'paragraph', content: [
          { type: 'pastedText', attrs: { id: 'paste-1', text: 'A\nB', filename: 'pasted.txt' } },
          { type: 'text', text: '末尾' }
        ] }
      ]
    }
    const serialized = serializeComposerDocument(document)
    expect(serialized.text).toBe('开头🐷\n下一行\nA\nB末尾')
    const attachment = serialized.attachments[0]
    expect(attachment).toEqual({ id: 'paste-1', text: 'A\nB', byteSize: 3, start: 9, end: 12, filename: 'pasted.txt' })
    expect(serialized.text.slice(attachment.start, attachment.end)).toBe(attachment.text)
    const message = composerUserMessage(serialized.text, [], serialized.attachments)
    expect(message.pastedText?.body).toBe(serialized.text)
    expect(message.pastedText?.segments?.map((segment) => segment.type)).toEqual(['text', 'attachment', 'text'])
    expect(message.pastedText?.attachments[0].text).toBe('A\nB')
  })

  test('restores forked pasted text as an attachment without changing the prompt', () => {
    const text = '问题\n\n完整粘贴内容'
    const document = restoredPromptToComposerDocument(text, [{
      id: 'paste-1',
      text: '完整粘贴内容',
      byteSize: 18,
      start: 4,
      end: text.length
    }])
    expect(serializeComposerDocument(document)).toEqual({
      text,
      attachments: [{
        id: 'paste-1',
        text: '完整粘贴内容',
        byteSize: 18,
        start: 4,
        end: text.length
      }],
      mentions: [],
      skillMentions: []
    })
  })

  test('serializes file chips as @path and restores them as chips', () => {
    const document = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [
        { type: 'text', text: '  看 ' },
        { type: 'fileMention', attrs: { path: 'my file.md' } },
        { type: 'text', text: ' ' }
      ] }]
    }
    const serialized = serializeComposerDocument(document)
    expect(serialized).toEqual({ text: '  看 @"my file.md" ', attachments: [], mentions: [{ path: 'my file.md', start: 4, end: 17 }], skillMentions: [] })
    const trimmed = trimComposer(serialized)
    expect(trimmed).toEqual({ text: '看 @"my file.md"', attachments: [], mentions: [{ path: 'my file.md', start: 2, end: 15 }], skillMentions: [] })
    expect(serializeComposerDocument(restoredPromptToComposerDocument(trimmed.text, [], trimmed.mentions))).toEqual(trimmed)
    expect(composerUserMessage(trimmed.text, [], [], trimmed.mentions).pastedText?.segments?.map((segment) => segment.type)).toEqual(['text', 'file'])
  })

  test('serializes skill chips as /skill:name and restores them alongside file mentions', () => {
    const document = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [
        { type: 'skillMention', attrs: { name: 'diffs', description: 'Render diffs' } },
        { type: 'text', text: ' 看下 ' },
        { type: 'fileMention', attrs: { path: 'src/a.ts' } },
        { type: 'text', text: ' ' }
      ] }]
    }
    const serialized = serializeComposerDocument(document)
    expect(serialized).toEqual({
      text: '/skill:diffs 看下 @src/a.ts ',
      attachments: [],
      mentions: [{ path: 'src/a.ts', start: 16, end: 25 }],
      skillMentions: [{ name: 'diffs', start: 0, end: 12 }]
    })
    const trimmed = trimComposer(serialized)
    expect(trimmed).toEqual({
      text: '/skill:diffs 看下 @src/a.ts',
      attachments: [],
      mentions: [{ path: 'src/a.ts', start: 16, end: 25 }],
      skillMentions: [{ name: 'diffs', start: 0, end: 12 }]
    })
    expect(
      serializeComposerDocument(
        restoredPromptToComposerDocument(trimmed.text, [], trimmed.mentions, trimmed.skillMentions)
      )
    ).toEqual(trimmed)
    const msg = composerUserMessage(trimmed.text, [], [], trimmed.mentions, trimmed.skillMentions)
    expect(msg.pastedText?.segments?.map((segment) => segment.type)).toEqual(['skill', 'text', 'file'])
  })

  test('serializes external skill chips using their custom /<name> command without polluting Pi skillMentions', () => {
    const document = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [
        { type: 'text', text: '  ' },
        { type: 'skillMention', attrs: { name: 'grill-me', command: '/grill-me', provider: 'agy' } },
        { type: 'text', text: ' check ' },
        { type: 'fileMention', attrs: { path: 'src/index.ts' } },
        { type: 'text', text: '  ' }
      ] }]
    }
    const serialized = serializeComposerDocument(document)
    expect(serialized.skillMentions).toEqual([])
    expect(serialized.externalSkillMentions).toEqual([
      { name: 'grill-me', command: '/grill-me', provider: 'agy', start: 2, end: 11 }
    ])
    const trimmed = trimComposer(serialized)
    expect(trimmed.text).toBe('/grill-me check @src/index.ts')
    expect(trimmed.externalSkillMentions).toEqual([
      { name: 'grill-me', command: '/grill-me', provider: 'agy', start: 0, end: 9 }
    ])
    const display = createInlinePastedTextDisplayMetadata(
      trimmed.text,
      trimmed.attachments,
      trimmed.mentions,
      trimmed.externalSkillMentions
    )
    expect(display.segments).toEqual([
      { type: 'skill', name: 'grill-me', text: '/grill-me', command: '/grill-me', provider: 'agy' },
      { type: 'text', text: ' check ' },
      { type: 'file', path: 'src/index.ts', text: '@src/index.ts' }
    ])
  })

  test('parses expanded skill prompts even with nested </skill> inside SKILL.md or multi-paragraph args', () => {
    const expanded = [
      '<skill name="agy-customizations" location="/repo/.agents/skills/agy/SKILL.md">',
      'References are relative to /repo/.agents/skills/agy.',
      '',
      'Example block:',
      '<skill>',
      'nested example',
      '</skill>',
      '',
      'More instructions',
      '</skill>',
      '',
      '第一段请求',
      '',
      '第二段请求'
    ].join('\n')
    expect(parseExpandedSkillPrompt(expanded)).toEqual({
      name: 'agy-customizations',
      location: '/repo/.agents/skills/agy/SKILL.md',
      body: [
        'References are relative to /repo/.agents/skills/agy.',
        '',
        'Example block:',
        '<skill>',
        'nested example',
        '</skill>',
        '',
        'More instructions'
      ].join('\n'),
      userMessage: '第一段请求\n\n第二段请求'
    })
  })

  test('trimming keeps whitespace that belongs to a pasted range', () => {
    const serialized = { text: ' \n  A ', attachments: [{ id: 'p', text: '  A ', byteSize: 4, start: 2, end: 6 }], mentions: [], skillMentions: [] }
    expect(trimComposer(serialized)).toEqual({ text: '  A ', attachments: [{ id: 'p', text: '  A ', byteSize: 4, start: 0, end: 4 }], mentions: [], skillMentions: [] })
  })

  test('restores prompts without attachments as ordinary text', () => {
    expect(restoredPromptToComposerDocument('a\r\nb')).toEqual(textToComposerDocument('a\nb'))
    expect(restoredPromptToComposerDocument('')).toEqual(textToComposerDocument(''))
  })

  test('sorts restored attachment ranges and fills their byte sizes', () => {
    const document = restoredPromptToComposerDocument('A--B', [
      { id: 'second', text: 'B', start: 3, end: 4 },
      { id: 'first', text: 'A', start: 0, end: 1 }
    ])
    expect(serializeComposerDocument(document)).toEqual({
      text: 'A--B',
      attachments: [
        { id: 'first', text: 'A', byteSize: 1, start: 0, end: 1 },
        { id: 'second', text: 'B', byteSize: 1, start: 3, end: 4 }
      ],
      mentions: [],
      skillMentions: []
    })
    expect(() => restoredPromptToComposerDocument('AAAA', [
      { id: 'first', text: 'AA', start: 0, end: 2 },
      { id: 'second', text: 'AA', start: 1, end: 3 }
    ])).toThrow(Error)
  })

  test('rejects restored attachment metadata that does not match the prompt', () => {
    expect(() => restoredPromptToComposerDocument('原始内容', [{
      id: 'paste-1', text: '错误内容', start: 0, end: 4
    }])).toThrow(Error)
  })

  test('keeps image-only prompts valid without inventing an empty text block', () => {
    const message = composerUserMessage('', [{ mimeType: 'image/png', data: 'base64' }], [])
    expect(message.content).toEqual([{ type: 'image', mimeType: 'image/png', data: 'base64' }])
    expect(message.pastedText).toBeUndefined()
  })
})

describe('composer commands', () => {
  test('only treats a single initial command token as a suggestion query', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/ex')).toBe('ex')
    for (const text of ['hello /ex', '/ex\n', '/export file.html', '/ex\t']) expect(slashQuery(text)).toBeNull()
  })

  test('sorts within command source groups without mutating the catalog', () => {
    const commands = [
      { name: 'export', source: 'skill' },
      { name: 'next', source: 'prompt' },
      { name: 'export', source: 'prompt' },
      { name: 'clear', source: 'prompt' }
    ] as SlashCommand[]
    expect(filterSlashCommands(commands, 'ex')).toEqual([commands[2], commands[1], commands[0]])
    expect(commands[0].source).toBe('skill')
  })
})
