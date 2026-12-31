/**
 * Conversation node that puts a read-aloud control after every durable
 * assistant message, including interim assistant updates. The built-in
 * read-aloud UI only decorates the closing assistant message at the turn tail.
 */

/** Chat renderer key for the per-message read-aloud control. */
export const READ_ALOUD_NODE_KIND = 'ds-vox-read'

/** Data carried from the Conversation definition to the renderer. */
export interface ReadAloudNodeData {
  readonly messageId: string
  readonly seq: number
  readonly turn: number
  readonly step: number
}

function readableAssistantText(event: any): boolean {
  const content = event?.data?.message?.content
  return Array.isArray(content) && content.some((block: any) =>
    block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
}

function rowData(event: any): ReadAloudNodeData | undefined {
  const messageId = event?.data?.message?.id
  if (typeof messageId !== 'string' || messageId === '' || !readableAssistantText(event)) return undefined
  return {
    messageId,
    seq: Number(event.seq),
    turn: Number(event.data.turn),
    step: Number(event.data.step),
  }
}

/** Definition registered with the Client Conversation engine for this plugin. */
export const readAloudRowDefinition = {
  kind: READ_ALOUD_NODE_KIND,
  target: 'chat',
  match(event: any): { id: string; role: 'start' } | null {
    if (event?.type !== 'assistant/message') return null
    const data = rowData(event)
    return data === undefined ? null : { id: data.messageId, role: 'start' }
  },
  start(_context: any, match: any): ReadAloudNodeData {
    const data = rowData(match.event)
    if (data === undefined) throw new Error('ds-vox read-aloud row requires a readable assistant message')
    return data
  },
  update(context: any, _match?: any): ReadAloudNodeData {
    return context.state
  },
  buildViewNode(context: any): any {
    const start = context.start ?? context.matches[0]
    const data: ReadAloudNodeData | undefined = context.state ?? (start === undefined ? undefined : rowData(start.event))
    if (data === undefined || start === undefined) return null
    return {
      key: context.key,
      kind: READ_ALOUD_NODE_KIND,
      id: context.id,
      target: 'chat',
      // Directly after the assistant message, before any following tool row.
      anchorSeq: data.seq + 0.05,
      location: start.location,
      visibility: 'visible',
      // Assistant replies stand outside the collapsible process run; the row
      // must do the same or it would disappear when the tool process is folded.
      groupTree: 'turn',
      data,
    }
  },
}
