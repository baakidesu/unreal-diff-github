/**
 * Parser for the text ("T3D") form of an Unreal Engine Blueprint, as written
 * by the engine's own object exporter or by the editor's "Copy nodes".
 *
 * Only what is needed to draw and compare Blueprint graphs is read: graphs,
 * nodes, their positions and their pins (with defaults and links).
 */

export type PinDirection = 'input' | 'output'

export interface IBlueprintLink {
  /** Object name of the node the pin is connected to */
  readonly node: string
  /** PinId (guid) of the pin on that node */
  readonly pinId: string
}

export interface IBlueprintPin {
  readonly id: string
  readonly name: string
  readonly friendlyName: string
  readonly direction: PinDirection
  readonly category: string
  readonly subCategory: string
  /** Short name of PinSubCategoryObject (struct, class, enum), if any */
  readonly subObject: string
  readonly container: string
  readonly isReference: boolean
  readonly defaultValue: string
  readonly hidden: boolean
  readonly links: ReadonlyArray<IBlueprintLink>
}

export interface IBlueprintNode {
  /** Object name, e.g. K2Node_CallFunction_12 */
  readonly name: string
  /** Short class name, e.g. K2Node_CallFunction */
  readonly className: string
  readonly graph: string
  readonly guid: string
  readonly x: number
  readonly y: number
  /** Only comment boxes have an explicit size */
  readonly width?: number
  readonly height?: number
  readonly comment: string
  readonly title: string
  readonly subtitle: string
  readonly pins: ReadonlyArray<IBlueprintPin>
  readonly isComment: boolean
  readonly commentColor?: string
}

export interface IBlueprintGraph {
  readonly name: string
  readonly nodes: ReadonlyArray<IBlueprintNode>
}

export interface IBlueprintVariable {
  readonly name: string
  readonly guid: string
  readonly friendlyName: string
  /** Pin type fields, so pinColor() can colour the variable like a pin */
  readonly category: string
  readonly subCategory: string
  readonly subObject: string
  readonly container: string
  /** Readable type: `Vector`, `Array of Actor`, `Map of Name to Float`... */
  readonly typeName: string
  /** The variable's category in the My Blueprint panel */
  readonly group: string
  readonly defaultValue: string
  readonly flags: number
}

export interface IBlueprint {
  readonly graphs: ReadonlyArray<IBlueprintGraph>
  readonly variables: ReadonlyArray<IBlueprintVariable>
}

interface IMutableNode {
  name: string
  className: string
  graph: string
  props: Map<string, string>
  pinTexts: string[]
}

interface IFrame {
  kind: 'graph' | 'node' | 'other'
  name: string
  node?: IMutableNode
}

/**
 * Properties of a Blueprint that list the graphs a user edits. A Blueprint
 * that was compiled also carries graphs the compiler made for itself
 * (`ExecuteUbergraph_*`, `*_MERGED`, one per event, `EdGraph_0`...), which
 * are left out by only keeping the graphs named here.
 */
const declaredGraphProperty = /^(?:UbergraphPages|FunctionGraphs|MacroGraphs|DelegateSignatureGraphs)\(\d+\)=(.*)$/

/** `"/Script/Engine.EdGraph'EventGraph'"` or a full object path -> `EventGraph` */
function graphReferenceName(value: string): string {
  const v = unquote(value)
  const inner = /'([^']*)'/.exec(v)
  const target = inner ? inner[1] : v
  const afterColon = target.substring(target.lastIndexOf(':') + 1)
  return afterColon.substring(afterColon.lastIndexOf('.') + 1)
}

/** Splits `a=b,c=(d,e),f="g,h"` on the top level commas only */
export function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let inQuote = false
  let start = 0

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuote) {
      if (ch === '\\') {
        i++
      } else if (ch === '"') {
        inQuote = false
      }
      continue
    }
    if (ch === '"') {
      inQuote = true
    } else if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
    } else if (ch === ',' && depth === 0) {
      parts.push(text.substring(start, i))
      start = i + 1
    }
  }
  const last = text.substring(start)
  if (last.trim().length > 0) {
    parts.push(last)
  }
  return parts
}

function unquote(value: string): string {
  const v = value.trim()
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.substring(1, v.length - 1).replace(/\\"/g, '"')
  }
  return v
}

/** `/Script/Engine.Vector` or `/Script/CoreUObject.Class'/Script/Engine.Actor'` -> `Vector`/`Actor` */
export function shortObjectName(path: string): string {
  const v = unquote(path)
  if (v === 'None' || v === '') {
    return ''
  }
  const inner = /'([^']*)'/.exec(v)
  const target = inner ? inner[1] : v
  const afterDot = target.substring(target.lastIndexOf('.') + 1)
  const afterSlash = afterDot.substring(afterDot.lastIndexOf('/') + 1)
  return afterSlash.replace(/_C$/, '')
}

function getAttr(parts: ReadonlyArray<string>, key: string): string {
  const prefix = key + '='
  for (const p of parts) {
    const t = p.trimStart()
    if (t.startsWith(prefix)) {
      return t.substring(prefix.length)
    }
  }
  return ''
}

function parseLinks(value: string): IBlueprintLink[] {
  const inner = value.trim().replace(/^\(/, '').replace(/\)$/, '')
  const links: IBlueprintLink[] = []
  for (const part of splitTopLevel(inner)) {
    const m = /^\s*(\S+)\s+([0-9A-Fa-f]{32})\s*$/.exec(part)
    if (m) {
      links.push({ node: unquote(m[1]), pinId: m[2].toUpperCase() })
    }
  }
  return links
}

function parsePin(text: string): IBlueprintPin | null {
  const parts = splitTopLevel(text)
  const id = getAttr(parts, 'PinId').trim().toUpperCase()
  const name = unquote(getAttr(parts, 'PinName'))
  if (id === '' && name === '') {
    return null
  }

  const friendlyRaw = getAttr(parts, 'PinFriendlyName')
  let friendlyName = ''
  const loc = /^(?:NSLOCTEXT|LOCTEXT)\((?:"[^"]*",\s*){2}"((?:[^"\\]|\\.)*)"\)/.exec(
    friendlyRaw.trim()
  )
  if (loc) {
    friendlyName = loc[1]
  } else if (friendlyRaw.trim().startsWith('"')) {
    friendlyName = unquote(friendlyRaw)
  }

  const dirRaw = unquote(getAttr(parts, 'Direction'))
  const direction: PinDirection =
    dirRaw === 'EGPD_Output' ? 'output' : 'input'

  const defaultObject = shortObjectName(getAttr(parts, 'DefaultObject'))
  const defaultText = unquote(getAttr(parts, 'DefaultTextValue'))
  const defaultValue =
    unquote(getAttr(parts, 'DefaultValue')) || defaultText || defaultObject

  return {
    id,
    name,
    friendlyName,
    direction,
    category: unquote(getAttr(parts, 'PinType.PinCategory')),
    subCategory: unquote(getAttr(parts, 'PinType.PinSubCategory')),
    subObject: shortObjectName(getAttr(parts, 'PinType.PinSubCategoryObject')),
    container: getAttr(parts, 'PinType.ContainerType').trim(),
    isReference: getAttr(parts, 'PinType.bIsReference').trim() === 'True',
    defaultValue,
    hidden: getAttr(parts, 'bHidden').trim() === 'True',
    links: parseLinks(getAttr(parts, 'LinkedTo')),
  }
}

const headerClass = /\bClass=("[^"]*"|\S+)/
const headerName = /\bName=("[^"]*"|[^\s]+)/

function classShortName(classPath: string): string {
  const v = unquote(classPath)
  return v.substring(v.lastIndexOf('.') + 1)
}

function isNodeClass(shortName: string): boolean {
  return (
    shortName.startsWith('K2Node_') ||
    shortName.startsWith('EdGraphNode') ||
    shortName.startsWith('MaterialGraphNode') ||
    shortName.startsWith('AnimGraphNode_') ||
    shortName.startsWith('AnimStateNode') ||
    shortName.startsWith('AnimStateTransitionNode')
  )
}

function isGraphClass(shortName: string): boolean {
  return shortName.endsWith('Graph') && !shortName.includes('Node')
}

function prettify(identifier: string): string {
  return identifier
    .replace(/^K2_/, '')
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\bB (?=[A-Z])/g, '')
    .trim()
}

function memberName(value: string | undefined): string {
  if (value === undefined) {
    return ''
  }
  const m = /MemberName="([^"]*)"/.exec(value)
  return m ? m[1] : ''
}

function memberParent(value: string | undefined): string {
  if (value === undefined) {
    return ''
  }
  const m = /MemberParent=("[^"]*"|[^,)]*)/.exec(value)
  return m ? shortObjectName(m[1]) : ''
}

function locText(value: string | undefined): string {
  if (value === undefined) {
    return ''
  }
  const invariant = /^INVTEXT\("((?:[^"\\]|\\.)*)"\)/.exec(value.trim())
  if (invariant) {
    return invariant[1]
  }
  const loc = /^(?:NSLOCTEXT|LOCTEXT)\((?:"[^"]*",\s*){2}"((?:[^"\\]|\\.)*)"\)/.exec(
    value.trim()
  )
  return loc ? loc[1] : unquote(value)
}

const operatorSymbols: Record<string, string> = {
  Add: '+',
  Subtract: '-',
  Multiply: '*',
  Divide: '/',
  Percent: '%',
  Greater: '>',
  GreaterEqual: '>=',
  Less: '<',
  LessEqual: '<=',
  EqualEqual: '==',
  NotEqual: '!=',
  BooleanAND: 'AND',
  BooleanOR: 'OR',
  BooleanXOR: 'XOR',
  BooleanNAND: 'NAND',
  BooleanNOR: 'NOR',
  Not_PreBool: 'NOT',
  Not_Int: 'Bitwise NOT',
  And_IntInt: 'Bitwise AND',
  Or_IntInt: 'Bitwise OR',
}

/** `Multiply_VectorVector` -> `*`, the way the editor draws operator nodes */
export function operatorTitle(functionName: string): string | null {
  const exact = operatorSymbols[functionName]
  if (exact !== undefined) {
    return exact
  }
  const m = /^([A-Za-z]+?)_[A-Za-z0-9]+$/.exec(functionName)
  if (m !== null && Object.prototype.hasOwnProperty.call(operatorSymbols, m[1])) {
    return operatorSymbols[m[1]]
  }
  return null
}

/** The text shown in a node's header, close to what the Blueprint editor shows */
export function describeNode(
  className: string,
  props: ReadonlyMap<string, string>
): { title: string; subtitle: string } {
  const get = (key: string) => props.get(key)
  const fn = memberName(get('FunctionReference'))
  const owner = memberParent(get('FunctionReference'))

  switch (className) {
    case 'K2Node_PromotableOperator':
    case 'K2Node_CommutativeAssociativeBinaryOperator':
      return { title: operatorTitle(fn) ?? prettify(fn || 'Operator'), subtitle: '' }
    case 'K2Node_CallFunction':
    case 'K2Node_CallArrayFunction':
    case 'K2Node_CallDataTableFunction':
      if (owner === 'KismetMathLibrary' && operatorTitle(fn) !== null) {
        return { title: operatorTitle(fn) ?? '', subtitle: '' }
      }
      return {
        title: prettify(fn || 'Call Function'),
        subtitle: owner !== '' ? `Target is ${prettify(owner)}` : '',
      }
    case 'K2Node_CallParentFunction':
      return { title: `Parent: ${prettify(fn)}`, subtitle: '' }
    case 'K2Node_Event': {
      const e = memberName(get('EventReference'))
      return {
        title: `Event ${prettify(e.replace(/^Receive/, ''))}`,
        subtitle: '',
      }
    }
    case 'K2Node_CustomEvent':
      return {
        title: unquote(get('CustomFunctionName') ?? 'Custom Event'),
        subtitle: 'Custom Event',
      }
    case 'K2Node_FunctionEntry':
      return {
        title: prettify(memberName(get('FunctionReference'))) || 'Function Entry',
        subtitle: 'Function Entry',
      }
    case 'K2Node_FunctionResult':
      return { title: 'Return Node', subtitle: '' }
    case 'K2Node_VariableGet':
      return {
        title: memberName(get('VariableReference')) || 'Get',
        subtitle: '',
      }
    case 'K2Node_VariableSet':
      return {
        title: `Set ${memberName(get('VariableReference'))}`.trim(),
        subtitle: '',
      }
    case 'K2Node_IfThenElse':
      return { title: 'Branch', subtitle: '' }
    case 'K2Node_ExecutionSequence':
      return { title: 'Sequence', subtitle: '' }
    case 'K2Node_Knot':
      return { title: 'Reroute', subtitle: '' }
    case 'K2Node_Self':
      return { title: 'Self', subtitle: '' }
    case 'K2Node_DynamicCast': {
      const t = shortObjectName(get('TargetType') ?? '')
      return { title: `Cast To ${t}`.trim(), subtitle: '' }
    }
    case 'K2Node_MacroInstance': {
      const m = /MacroGraph=("[^"]*"|[^,)]*)/.exec(get('MacroGraphReference') ?? '')
      const name = m ? shortObjectName(m[1]) : ''
      return { title: prettify(name) || 'Macro', subtitle: 'Macro' }
    }
    case 'K2Node_Composite':
      return { title: 'Collapsed Graph', subtitle: '' }
    case 'K2Node_Tunnel':
      return { title: 'Tunnel', subtitle: '' }
    case 'K2Node_Select':
      return { title: 'Select', subtitle: '' }
    case 'K2Node_Timeline':
      return {
        title: unquote(get('TimelineName') ?? 'Timeline'),
        subtitle: 'Timeline',
      }
    case 'K2Node_SpawnActorFromClass':
      return { title: 'Spawn Actor from Class', subtitle: '' }
    case 'K2Node_MakeStruct':
      return {
        title: `Make ${shortObjectName(get('StructType') ?? '')}`.trim(),
        subtitle: '',
      }
    case 'K2Node_BreakStruct':
      return {
        title: `Break ${shortObjectName(get('StructType') ?? '')}`.trim(),
        subtitle: '',
      }
    case 'K2Node_AddDelegate':
      return { title: `Bind Event to ${prettify(memberName(get('DelegateReference')))}`, subtitle: '' }
    case 'K2Node_ComponentBoundEvent':
      return {
        title: `${prettify(unquote(get('DelegatePropertyName') ?? ''))} (${unquote(
          get('ComponentPropertyName') ?? ''
        )})`,
        subtitle: 'Component Bound Event',
      }
    case 'K2Node_InputAction':
      return {
        title: `InputAction ${memberName(get('InputActionName')) || unquote(get('InputActionName') ?? '')}`.trim(),
        subtitle: '',
      }
    case 'K2Node_EnhancedInputAction':
      return { title: 'Enhanced Input Action', subtitle: '' }
    default:
      return { title: prettify(className.replace(/^K2Node_/, '')), subtitle: '' }
  }
}

function readInnerAttrs(value: string): string[] {
  const v = value.trim()
  return splitTopLevel(
    v.startsWith('(') && v.endsWith(')') ? v.substring(1, v.length - 1) : v
  )
}

/** Parses the inside of `NewVariables(n)=( ... )` */
export function parseVariable(text: string): IBlueprintVariable | null {
  const parts = splitTopLevel(text)
  const name = unquote(getAttr(parts, 'VarName'))
  if (name === '') {
    return null
  }
  const type = readInnerAttrs(getAttr(parts, 'VarType'))
  const category = unquote(getAttr(type, 'PinCategory'))
  const subCategory = unquote(getAttr(type, 'PinSubCategory'))
  const subObject = shortObjectName(getAttr(type, 'PinSubCategoryObject'))
  const containerRaw = unquote(getAttr(type, 'ContainerType'))
  const container = containerRaw === 'None' ? '' : containerRaw
  const base = subObject !== '' ? subObject : subCategory !== '' && category === 'byte' ? subCategory : category

  let typeName = base
  if (container === 'Map') {
    const value = readInnerAttrs(getAttr(type, 'PinValueType'))
    const valueName =
      shortObjectName(getAttr(value, 'TerminalSubCategoryObject')) ||
      unquote(getAttr(value, 'TerminalCategory'))
    typeName = `Map of ${base} to ${valueName}`
  } else if (container !== '') {
    typeName = `${container} of ${base}`
  }

  const friendly = getAttr(parts, 'FriendlyName')
  const flags = Number(getAttr(parts, 'PropertyFlags').trim())
  return {
    name,
    guid: getAttr(parts, 'VarGuid').trim().toUpperCase(),
    friendlyName: friendly === '' ? '' : locText(friendly),
    category,
    subCategory,
    subObject,
    container,
    typeName,
    group: locText(getAttr(parts, 'Category') || undefined),
    defaultValue: unquote(getAttr(parts, 'DefaultValue')),
    flags: Number.isFinite(flags) ? flags : 0,
  }
}

function toNumber(value: string | undefined): number {
  if (value === undefined) {
    return 0
  }
  const n = Number(value.trim())
  return Number.isFinite(n) ? n : 0
}

function colorToCss(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined
  }
  const read = (c: string) => {
    const m = new RegExp(`${c}=(-?[0-9.]+)`).exec(value)
    return m ? Math.max(0, Math.min(1, Number(m[1]))) : 0
  }
  const to255 = (n: number) => Math.round(Math.pow(n, 1 / 2.2) * 255)
  return `rgb(${to255(read('R'))}, ${to255(read('G'))}, ${to255(read('B'))})`
}

function finishNode(raw: IMutableNode): IBlueprintNode {
  const pins: IBlueprintPin[] = []
  for (const text of raw.pinTexts) {
    const pin = parsePin(text)
    if (pin !== null) {
      pins.push(pin)
    }
  }
  const isComment = raw.className === 'EdGraphNode_Comment'
  const { title, subtitle } = isComment
    ? { title: '', subtitle: '' }
    : describeNode(raw.className, raw.props)

  const nodeComment = locText(raw.props.get('NodeComment'))

  return {
    name: raw.name,
    className: raw.className,
    graph: raw.graph,
    guid: (raw.props.get('NodeGuid') ?? '').trim().toUpperCase(),
    x: toNumber(raw.props.get('NodePosX')),
    y: toNumber(raw.props.get('NodePosY')),
    width: isComment ? toNumber(raw.props.get('NodeWidth')) : undefined,
    height: isComment ? toNumber(raw.props.get('NodeHeight')) : undefined,
    comment: nodeComment,
    title,
    subtitle,
    pins,
    isComment,
    commentColor: isComment ? colorToCss(raw.props.get('CommentColor')) : undefined,
  }
}

/** Reads every graph and node out of the text export of a Blueprint */
export function parseBlueprintText(text: string): IBlueprint {
  const graphOrder: string[] = []
  const graphNodes = new Map<string, Map<string, IMutableNode>>()
  /** The graph a graph was found in, e.g. the graph of a collapsed node */
  const graphParent = new Map<string, string>()
  const declaredGraphs = new Set<string>()
  const variables: IBlueprintVariable[] = []
  const stack: IFrame[] = []

  const ensureGraph = (name: string, parent?: string) => {
    let nodes = graphNodes.get(name)
    if (nodes === undefined) {
      nodes = new Map()
      graphNodes.set(name, nodes)
      graphOrder.push(name)
      if (parent !== undefined && parent !== name) {
        graphParent.set(name, parent)
      }
    }
    return nodes
  }

  const currentGraph = (): string | undefined => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].kind === 'graph') {
        return stack[i].name
      }
    }
    return undefined
  }

  // Text copied out of the editor has nodes at the top level, without a graph
  const fallbackGraph = 'Selection'

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') {
      continue
    }

    if (line.startsWith('Begin Object')) {
      const classMatch = headerClass.exec(line)
      const nameMatch = headerName.exec(line)
      const name = nameMatch ? unquote(nameMatch[1]) : ''
      const shortClass = classMatch ? classShortName(classMatch[1]) : ''

      if (shortClass !== '' && isGraphClass(shortClass)) {
        ensureGraph(name, currentGraph())
        stack.push({ kind: 'graph', name })
      } else if (shortClass !== '' && isNodeClass(shortClass)) {
        const graph = currentGraph() ?? fallbackGraph
        const nodes = ensureGraph(graph)
        let node = nodes.get(name)
        if (node === undefined) {
          node = {
            name,
            className: shortClass,
            graph,
            props: new Map(),
            pinTexts: [],
          }
          nodes.set(name, node)
        }
        stack.push({ kind: 'node', name, node })
      } else if (shortClass === '' && name !== '') {
        // The definition pass only repeats the name of what was declared
        const graph = currentGraph()
        const known = graph !== undefined ? graphNodes.get(graph)?.get(name) : undefined
        if (known !== undefined) {
          stack.push({ kind: 'node', name, node: known })
        } else if (graphNodes.has(name)) {
          stack.push({ kind: 'graph', name })
        } else {
          stack.push({ kind: 'other', name })
        }
      } else {
        stack.push({ kind: 'other', name })
      }
      continue
    }

    if (line.startsWith('End Object')) {
      stack.pop()
      continue
    }

    const declared = declaredGraphProperty.exec(line)
    if (declared) {
      declaredGraphs.add(graphReferenceName(declared[1]))
      continue
    }

    const variable = /^NewVariables\(\d+\)=\((.*)\)\s*$/.exec(line)
    if (variable) {
      const parsed = parseVariable(variable[1])
      if (parsed !== null) {
        variables.push(parsed)
      }
      continue
    }

    const top = stack[stack.length - 1]
    if (top === undefined || top.kind !== 'node' || top.node === undefined) {
      continue
    }

    const pin = /^CustomProperties Pin \((.*)\)\s*$/.exec(line)
    if (pin) {
      top.node.pinTexts.push(pin[1])
      continue
    }

    const eq = line.indexOf('=')
    if (eq > 0 && !line.startsWith('CustomProperties')) {
      top.node.props.set(line.substring(0, eq), line.substring(eq + 1))
    }
  }

  const isUserGraph = (name: string): boolean => {
    if (declaredGraphs.size === 0) {
      // Copied nodes, or an asset that does not list its graphs
      return true
    }
    const seen = new Set<string>()
    let g: string | undefined = name
    while (g !== undefined && !seen.has(g)) {
      if (declaredGraphs.has(g)) {
        return true
      }
      seen.add(g)
      g = graphParent.get(g)
    }
    return false
  }

  // A node pasted without any wrapping graph is parsed top level
  const graphs: IBlueprintGraph[] = graphOrder
    .filter(isUserGraph)
    .map(name => ({
      name,
      nodes: [...(graphNodes.get(name)?.values() ?? [])].map(finishNode),
    }))
    .filter(g => g.nodes.length > 0)

  return { graphs, variables }
}
