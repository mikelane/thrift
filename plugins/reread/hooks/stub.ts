import type { BuiltinToolResults } from 'claude-code'

import type { Savings } from './decision-record'

const encoder = new TextEncoder()

export const utf8Bytes = (text: string): number => encoder.encode(text).length

export const lineByteLengths = (text: string): number[] => text.split('\n').map(line => utf8Bytes(line) + 1)

// Read's own `text` result with the note as its content: the engine checks a resolved result against Read's output schema, and
// `file_unchanged` is not one of its variants.
export const stubResult = (filePath: string, note: string): Extract<BuiltinToolResults['Read'], { type: 'text' }> => ({
  type: 'text',
  file: { filePath, content: note, numLines: 1, startLine: 1, totalLines: 1 },
})

export const stubContextLine = (filePath: string, turn: number, lines: number): string =>
  `reread: ${filePath} is unchanged since you read it at turn ${turn} (same content, ${lines} ${lines === 1 ? 'line' : 'lines'}). ` +
  'Its contents are earlier in this conversation. Read it again only if you need it in full.'

// The stub's cost is its result as JSON: the note travels inside it, and a hook cannot see how core renders the result.
export const savingsOf = (grossBytes: number, result: ReturnType<typeof stubResult>): Savings => ({
  grossBytes,
  stubBytes: utf8Bytes(JSON.stringify(result)),
})

// A stub is only worth sending when it is smaller than the text the model would otherwise read.
export const stubIsSmaller = ({ grossBytes, stubBytes }: Savings): boolean => stubBytes < grossBytes
