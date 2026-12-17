import { IBlueprintNode, IBlueprintPin } from './t3d-parser'

export const headerHeight = 26
export const subtitleHeight = 12
export const rowHeight = 22
export const pinRadius = 5
export const rerouteSize = 16
const bodyPadding = 8
const charWidth = 6.6

export interface INodeLayout {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly inputs: ReadonlyArray<IBlueprintPin>
  readonly outputs: ReadonlyArray<IBlueprintPin>
  readonly headerHeight: number
  /** Reroute node: drawn as a dot, its pins sit at its centre */
  readonly reroute: boolean
}

export function pinLabel(pin: IBlueprintPin): string {
  const label = pin.friendlyName !== '' ? pin.friendlyName : pin.name
  // Exec pins named "execute"/"then" are drawn without a label in the editor
  return pin.category === 'exec' && (label === 'execute' || label === 'then')
    ? ''
    : label.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
}

/** Positions and sizes of a node, close to how the Blueprint editor lays them out */
export function layoutNode(node: IBlueprintNode): INodeLayout {
  if (node.isComment) {
    return {
      x: node.x,
      y: node.y,
      width: Math.max(node.width ?? 400, 80),
      height: Math.max(node.height ?? 200, 40),
      inputs: [],
      outputs: [],
      headerHeight: 0,
      reroute: false,
    }
  }

  if (node.className === 'K2Node_Knot') {
    const pins = node.pins.filter(p => !p.hidden)
    return {
      x: node.x,
      y: node.y,
      width: rerouteSize,
      height: rerouteSize,
      inputs: pins.filter(p => p.direction === 'input'),
      outputs: pins.filter(p => p.direction === 'output'),
      headerHeight: 0,
      reroute: true,
    }
  }

  const visible = node.pins.filter(p => !p.hidden)
  const inputs = visible.filter(p => p.direction === 'input')
  const outputs = visible.filter(p => p.direction === 'output')
  const rows = Math.max(inputs.length, outputs.length, 1)

  const header = headerHeight + (node.subtitle !== '' ? subtitleHeight : 0)
  const widest = (pins: ReadonlyArray<IBlueprintPin>) =>
    pins.reduce((w, p) => {
      const defaultWidth =
        p.defaultValue !== '' && p.links.length === 0 && p.category !== 'exec'
          ? Math.min(p.defaultValue.length, 14) * charWidth + 28
          : 0
      return Math.max(w, pinLabel(p).length * charWidth + 22 + defaultWidth)
    }, 0)

  const titleWidth = node.title.length * (charWidth + 0.8) + 36
  const width = Math.max(
    150,
    titleWidth,
    widest(inputs) + widest(outputs) + 24
  )

  return {
    x: node.x,
    y: node.y,
    width: Math.round(width),
    height: header + rows * rowHeight + bodyPadding,
    inputs,
    outputs,
    headerHeight: header,
    reroute: false,
  }
}

/** Centre of a pin's connector, in graph coordinates */
export function pinPosition(
  layout: INodeLayout,
  pin: IBlueprintPin
): { x: number; y: number } | null {
  const list = pin.direction === 'input' ? layout.inputs : layout.outputs
  const index = list.findIndex(p => p.id === pin.id || p.name === pin.name)
  if (index < 0) {
    return null
  }
  if (layout.reroute) {
    return { x: layout.x + layout.width / 2, y: layout.y + layout.height / 2 }
  }
  return {
    x: layout.x + (pin.direction === 'input' ? 0 : layout.width),
    y: layout.y + layout.headerHeight + index * rowHeight + rowHeight / 2 + 2,
  }
}

const pinColors: Record<string, string> = {
  exec: '#ffffff',
  bool: '#920000',
  byte: '#006f64',
  int: '#1ee3b4',
  int64: '#a9df8f',
  float: '#9dfe4b',
  real: '#9dfe4b',
  double: '#9dfe4b',
  string: '#fb00d4',
  name: '#c576ff',
  text: '#e1649f',
  object: '#00a8fa',
  softobject: '#98d7ff',
  class: '#5900bb',
  softclass: '#b78fe5',
  interface: '#eeffa3',
  delegate: '#ff3838',
  mcdelegate: '#ff3838',
  wildcard: '#808080',
  struct: '#0058c6',
}

/** Anything with a pin type: a pin or a variable */
export function pinColor(pin: {
  readonly category: string
  readonly subObject: string
}): string {
  if (pin.category === 'struct') {
    switch (pin.subObject) {
      case 'Vector':
      case 'Vector3f':
        return '#fdc61c'
      case 'Rotator':
        return '#9fb3ff'
      case 'Transform':
        return '#ff7000'
      case 'LinearColor':
      case 'Color':
        return '#0058c6'
    }
  }
  return pinColors[pin.category] ?? '#8a8a8a'
}

/**
 * Path of a wire the way the Blueprint editor draws it: a cubic spline that
 * leaves the output pin to the right and enters the input pin from the left.
 * The tangent grows with the horizontal distance, and wires that run backwards
 * loop out further so they stay readable.
 */
export function wirePath(
  a: { x: number; y: number },
  b: { x: number; y: number }
): string {
  const dx = b.x - a.x
  const dy = Math.abs(b.y - a.y)
  const tangent =
    dx >= 0
      ? Math.min(Math.max(dx * 0.75, 24), 260)
      : Math.min(Math.abs(dx) * 1.25 + dy * 0.25 + 60, 420)
  return `M ${a.x} ${a.y} C ${a.x + tangent} ${a.y}, ${b.x - tangent} ${b.y}, ${b.x} ${b.y}`
}

export function nodeHeaderColor(node: IBlueprintNode): string {
  switch (node.className) {
    case 'K2Node_Event':
    case 'K2Node_CustomEvent':
    case 'K2Node_FunctionEntry':
    case 'K2Node_FunctionResult':
    case 'K2Node_ComponentBoundEvent':
    case 'K2Node_InputAction':
    case 'K2Node_EnhancedInputAction':
      return '#8e1b1b'
    case 'K2Node_CallFunction':
    case 'K2Node_CallArrayFunction':
    case 'K2Node_CallParentFunction': {
      const hasExec = node.pins.some(p => p.category === 'exec')
      return hasExec ? '#2b6ea7' : '#3d8a4a'
    }
    case 'K2Node_VariableSet':
      return '#3a5f8a'
    case 'K2Node_VariableGet':
      return '#4a5a68'
    case 'K2Node_DynamicCast':
      return '#2a8a96'
    case 'K2Node_MacroInstance':
    case 'K2Node_IfThenElse':
    case 'K2Node_ExecutionSequence':
    case 'K2Node_Select':
    case 'K2Node_Timeline':
      return '#5b5b5b'
    default:
      return '#4a4a4a'
  }
}

export interface IBounds {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

export function boundsOf(layouts: ReadonlyArray<INodeLayout>): IBounds {
  if (layouts.length === 0) {
    return { minX: 0, minY: 0, maxX: 800, maxY: 600 }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const l of layouts) {
    minX = Math.min(minX, l.x)
    minY = Math.min(minY, l.y)
    maxX = Math.max(maxX, l.x + l.width)
    maxY = Math.max(maxY, l.y + l.height)
  }
  return { minX, minY, maxX, maxY }
}
