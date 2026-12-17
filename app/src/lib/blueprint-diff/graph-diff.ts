import {
  IBlueprint,
  IBlueprintGraph,
  IBlueprintNode,
  IBlueprintPin,
  IBlueprintVariable,
} from './t3d-parser'

export type ChangeStatus = 'added' | 'removed' | 'modified' | 'moved' | 'same'

export interface IDiffNode {
  /** The newer version of the node, or the older one if it was removed */
  readonly node: IBlueprintNode
  readonly previous?: IBlueprintNode
  readonly status: ChangeStatus
  /** Human readable list of what changed, empty for unchanged nodes */
  readonly changes: ReadonlyArray<string>
}

export interface IDiffEdge {
  readonly fromNode: string
  readonly fromPin: string
  readonly toNode: string
  readonly toPin: string
  readonly status: 'added' | 'removed' | 'same'
}

export interface IGraphDiff {
  readonly name: string
  readonly status: ChangeStatus
  readonly nodes: ReadonlyArray<IDiffNode>
  readonly edges: ReadonlyArray<IDiffEdge>
  readonly counts: {
    readonly added: number
    readonly removed: number
    readonly modified: number
    readonly moved: number
  }
}

export type VariableStatus = 'added' | 'removed' | 'modified' | 'renamed' | 'same'

export interface IVariableDiff {
  /** The newer version of the variable, or the older one if it was removed */
  readonly variable: IBlueprintVariable
  readonly previous?: IBlueprintVariable
  readonly status: VariableStatus
  /** What changed: `Type: Bool → Int`, `Default: 1 → 2`... */
  readonly changes: ReadonlyArray<string>
}

export interface IBlueprintDiff {
  readonly graphs: ReadonlyArray<IGraphDiff>
  readonly variables: ReadonlyArray<IVariableDiff>
}

const cpfEdit = 1
const cpfNet = 0x20
const cpfDisableEditOnInstance = 0x40
const cpfBlueprintReadOnly = 0x80

function flagNotes(flags: number): string[] {
  const notes: string[] = []
  if ((flags & cpfEdit) !== 0 && (flags & cpfDisableEditOnInstance) === 0) {
    notes.push('Instance editable')
  }
  if ((flags & cpfBlueprintReadOnly) !== 0) {
    notes.push('Read only')
  }
  if ((flags & cpfNet) !== 0) {
    notes.push('Replicated')
  }
  return notes
}

function compareVariables(
  before: IBlueprintVariable,
  after: IBlueprintVariable
): { status: VariableStatus; changes: string[] } {
  const changes: string[] = []
  if (before.name !== after.name) {
    changes.push(`Renamed: ${before.name} → ${after.name}`)
  }
  if (before.typeName !== after.typeName) {
    changes.push(`Type: ${before.typeName} → ${after.typeName}`)
  }
  if (before.group !== after.group) {
    changes.push(`Category: ${before.group || '(none)'} → ${after.group || '(none)'}`)
  }
  if (before.defaultValue !== after.defaultValue) {
    changes.push(
      `Default: ${before.defaultValue || '(none)'} → ${after.defaultValue || '(none)'}`
    )
  }
  if (before.flags !== after.flags) {
    const a = flagNotes(before.flags)
    const b = flagNotes(after.flags)
    const added = b.filter(n => !a.includes(n)).map(n => `+${n}`)
    const removed = a.filter(n => !b.includes(n)).map(n => `-${n}`)
    const notes = [...added, ...removed]
    if (notes.length > 0) {
      changes.push(`Flags: ${notes.join(', ')}`)
    }
  }
  const renamed = before.name !== after.name
  return {
    status: changes.length === 0 ? 'same' : renamed ? 'renamed' : 'modified',
    changes,
  }
}

/** Variables are matched by VarGuid (so a rename is not remove + add), else by name */
export function diffVariables(
  before: ReadonlyArray<IBlueprintVariable> | undefined,
  after: ReadonlyArray<IBlueprintVariable> | undefined
): IVariableDiff[] {
  const zero = /^0*$/
  const key = (v: IBlueprintVariable) => (zero.test(v.guid) ? `name:${v.name}` : v.guid)
  const beforeMap = new Map((before ?? []).map(v => [key(v), v]))
  const result: IVariableDiff[] = []
  const matched = new Set<string>()

  for (const variable of after ?? []) {
    const k = key(variable)
    const old = beforeMap.get(k)
    if (old === undefined) {
      result.push({ variable, status: 'added', changes: [] })
    } else {
      matched.add(k)
      const { status, changes } = compareVariables(old, variable)
      result.push({ variable, previous: old, status, changes })
    }
  }
  for (const [k, variable] of beforeMap) {
    if (!matched.has(k)) {
      result.push({ variable, status: 'removed', changes: [] })
    }
  }
  return result
}

/** Stable identity of a node across two versions of a Blueprint */
export function nodeKey(node: IBlueprintNode): string {
  return node.guid !== '' ? node.guid : `name:${node.name}`
}

function pinKey(pin: IBlueprintPin): string {
  return `${pin.direction}:${pin.name}`
}

function pinLabel(pin: IBlueprintPin): string {
  return pin.friendlyName !== '' ? pin.friendlyName : pin.name
}

interface IEdgeRecord {
  readonly fromKey: string
  readonly fromPin: string
  readonly toKey: string
  readonly toPin: string
}

/** Edges as (output pin -> input pin), identified by node key and pin name */
function collectEdges(graph: IBlueprintGraph): Map<string, IEdgeRecord> {
  const byName = new Map<string, IBlueprintNode>()
  for (const n of graph.nodes) {
    byName.set(n.name, n)
  }

  const edges = new Map<string, IEdgeRecord>()
  for (const node of graph.nodes) {
    for (const pin of node.pins) {
      if (pin.direction !== 'output') {
        continue
      }
      for (const link of pin.links) {
        const target = byName.get(link.node)
        if (target === undefined) {
          continue
        }
        const targetPin = target.pins.find(p => p.id === link.pinId)
        const toPin = targetPin?.name ?? link.pinId
        const record: IEdgeRecord = {
          fromKey: nodeKey(node),
          fromPin: pin.name,
          toKey: nodeKey(target),
          toPin,
        }
        edges.set(
          `${record.fromKey}|${record.fromPin}|${record.toKey}|${record.toPin}`,
          record
        )
      }
    }
  }
  return edges
}

function compareNodes(
  before: IBlueprintNode,
  after: IBlueprintNode
): { status: ChangeStatus; changes: string[] } {
  const changes: string[] = []

  if (before.title !== after.title) {
    changes.push(`Name: ${before.title} → ${after.title}`)
  }
  if (before.comment !== after.comment) {
    changes.push('Node comment changed')
  }
  if (after.isComment && (before.width !== after.width || before.height !== after.height)) {
    changes.push('Comment box resized')
  }

  const beforePins = new Map(before.pins.map(p => [pinKey(p), p]))
  const afterPins = new Map(after.pins.map(p => [pinKey(p), p]))

  for (const [key, pin] of afterPins) {
    const old = beforePins.get(key)
    if (old === undefined) {
      if (!pin.hidden) {
        changes.push(`Pin added: ${pinLabel(pin)}`)
      }
      continue
    }
    if (old.defaultValue !== pin.defaultValue) {
      changes.push(
        `${pinLabel(pin)}: "${old.defaultValue}" → "${pin.defaultValue}"`
      )
    }
    if (
      old.category !== pin.category ||
      old.subCategory !== pin.subCategory ||
      old.subObject !== pin.subObject ||
      old.container !== pin.container
    ) {
      changes.push(
        `${pinLabel(pin)} type: ${pinTypeName(old)} → ${pinTypeName(pin)}`
      )
    }
  }
  for (const [key, pin] of beforePins) {
    if (!afterPins.has(key) && !pin.hidden) {
      changes.push(`Pin removed: ${pinLabel(pin)}`)
    }
  }

  if (changes.length > 0) {
    return { status: 'modified', changes }
  }
  if (before.x !== after.x || before.y !== after.y) {
    return { status: 'moved', changes: ['Moved'] }
  }
  return { status: 'same', changes: [] }
}

export function pinTypeName(pin: IBlueprintPin): string {
  const base = pin.subObject !== '' ? pin.subObject : pin.category
  return pin.container !== '' && pin.container !== 'None'
    ? `${pin.container} of ${base}`
    : base
}

function diffGraph(
  name: string,
  before: IBlueprintGraph | undefined,
  after: IBlueprintGraph | undefined
): IGraphDiff {
  const nodes: IDiffNode[] = []
  const beforeNodes = new Map((before?.nodes ?? []).map(n => [nodeKey(n), n]))
  const afterNodes = new Map((after?.nodes ?? []).map(n => [nodeKey(n), n]))

  for (const [key, node] of afterNodes) {
    const old = beforeNodes.get(key)
    if (old === undefined) {
      nodes.push({ node, status: 'added', changes: [] })
    } else {
      const { status, changes } = compareNodes(old, node)
      nodes.push({ node, previous: old, status, changes })
    }
  }
  for (const [key, node] of beforeNodes) {
    if (!afterNodes.has(key)) {
      nodes.push({ node, status: 'removed', changes: [] })
    }
  }

  const beforeEdges = before ? collectEdges(before) : new Map()
  const afterEdges = after ? collectEdges(after) : new Map()
  const edges: IDiffEdge[] = []
  const nodeIndex = new Map(nodes.map((n, i) => [nodeKey(n.node), i]))

  const markConnectionChange = (key: string, pin: string, text: string) => {
    const i = nodeIndex.get(key)
    if (i === undefined) {
      return
    }
    const existing = nodes[i]
    if (existing.status === 'added' || existing.status === 'removed') {
      return
    }
    nodes[i] = {
      ...existing,
      status: 'modified',
      changes: [...existing.changes, `${text}: ${pin}`],
    }
  }

  const toEdge = (r: IEdgeRecord, status: IDiffEdge['status']): IDiffEdge => ({
    fromNode: r.fromKey,
    fromPin: r.fromPin,
    toNode: r.toKey,
    toPin: r.toPin,
    status,
  })

  for (const [key, record] of afterEdges) {
    if (beforeEdges.has(key)) {
      edges.push(toEdge(record, 'same'))
    } else {
      edges.push(toEdge(record, 'added'))
      markConnectionChange(record.fromKey, record.fromPin, 'Connected')
      markConnectionChange(record.toKey, record.toPin, 'Connected')
    }
  }
  for (const [key, record] of beforeEdges) {
    if (!afterEdges.has(key)) {
      edges.push(toEdge(record, 'removed'))
      markConnectionChange(record.fromKey, record.fromPin, 'Disconnected')
      markConnectionChange(record.toKey, record.toPin, 'Disconnected')
    }
  }

  const counts = { added: 0, removed: 0, modified: 0, moved: 0 }
  for (const n of nodes) {
    if (n.status !== 'same') {
      counts[n.status]++
    }
  }

  const status: ChangeStatus =
    before === undefined
      ? 'added'
      : after === undefined
      ? 'removed'
      : counts.added + counts.removed + counts.modified > 0
      ? 'modified'
      : counts.moved > 0
      ? 'moved'
      : 'same'

  return { name, status, nodes, edges, counts }
}

/** Compares two versions of a Blueprint graph by graph. Either side may be missing. */
export function diffBlueprints(
  before: IBlueprint | undefined,
  after: IBlueprint | undefined
): IBlueprintDiff {
  const beforeGraphs = new Map((before?.graphs ?? []).map(g => [g.name, g]))
  const afterGraphs = new Map((after?.graphs ?? []).map(g => [g.name, g]))

  const names = [...afterGraphs.keys()]
  for (const name of beforeGraphs.keys()) {
    if (!afterGraphs.has(name)) {
      names.push(name)
    }
  }

  return {
    graphs: names.map(name =>
      diffGraph(name, beforeGraphs.get(name), afterGraphs.get(name))
    ),
    variables: diffVariables(before?.variables, after?.variables),
  }
}
