import * as React from 'react'

import {
  IDiffNode,
  IGraphDiff,
  ChangeStatus,
  nodeKey,
} from '../../../lib/blueprint-diff/graph-diff'
import {
  INodeLayout,
  boundsOf,
  layoutNode,
  nodeHeaderColor,
  pinColor,
  pinLabel,
  pinPosition,
  pinRadius,
  rowHeight,
  headerHeight,
  wirePath,
} from '../../../lib/blueprint-diff/layout'
import { IBlueprintNode, IBlueprintPin } from '../../../lib/blueprint-diff/t3d-parser'

export type GraphSide = 'unified' | 'before' | 'after'

export const statusColors: Record<ChangeStatus, string> = {
  added: '#2ea043',
  removed: '#f85149',
  modified: '#d29922',
  moved: '#6e9ad8',
  same: '#3a3a3a',
}

interface IGraphViewProps {
  readonly graph: IGraphDiff
  readonly side: GraphSide
  /** Node to select and bring into view */
  readonly focusKey: string | null
  readonly onSelect: (key: string | null) => void
  readonly selectedKey: string | null
  /** Camera shared with another view (Before | After), if any */
  readonly view?: ITransform | null
  readonly onViewChange?: (view: ITransform) => void
}

export interface ITransform {
  readonly x: number
  readonly y: number
  readonly k: number
}

interface IGraphViewState {
  readonly transform: ITransform
  readonly width: number
  readonly height: number
}

interface IVisibleNode {
  readonly key: string
  readonly node: IBlueprintNode
  readonly layout: INodeLayout
  readonly diff: IDiffNode
  readonly status: ChangeStatus
}

const minZoom = 0.08
const maxZoom = 2.5

/** Draws one graph of a Blueprint, in the style of the Blueprint editor */
export class GraphView extends React.Component<IGraphViewProps, IGraphViewState> {
  private container = React.createRef<HTMLDivElement>()
  private resizeObserver: ResizeObserver | null = null
  private dragging: { x: number; y: number } | null = null
  private moved = false

  private live: ITransform = { x: 0, y: 0, k: 1 }
  private cachedFor: { graph: IGraphDiff; side: GraphSide } | null = null
  private cachedNodes: ReadonlyArray<IVisibleNode> = []

  public constructor(props: IGraphViewProps) {
    super(props)
    this.state = { transform: { x: 0, y: 0, k: 1 }, width: 800, height: 600 }
  }

  public componentDidMount() {
    const el = this.container.current
    if (el === null) {
      return
    }
    el.addEventListener('wheel', this.onWheel, { passive: false })
    this.resizeObserver = new ResizeObserver(() => this.measure())
    this.resizeObserver.observe(el)
    this.measure()
    window.addEventListener('mousemove', this.onMouseMove)
    window.addEventListener('mouseup', this.onMouseUp)
  }

  public componentWillUnmount() {
    this.container.current?.removeEventListener('wheel', this.onWheel)
    this.resizeObserver?.disconnect()
    window.removeEventListener('mousemove', this.onMouseMove)
    window.removeEventListener('mouseup', this.onMouseUp)
  }

  public componentDidUpdate(prev: IGraphViewProps) {
    if (prev.graph !== this.props.graph) {
      this.fit(true)
    }
    if (
      this.props.focusKey !== null &&
      prev.focusKey !== this.props.focusKey
    ) {
      this.focusOn(this.props.focusKey)
    }
  }

  private currentTransform(): ITransform {
    return this.props.view ?? this.state.transform
  }

  private setTransform(next: ITransform) {
    this.live = next
    this.setState({ transform: next })
    this.props.onViewChange?.(next)
  }

  private measure() {
    const el = this.container.current
    if (el === null) {
      return
    }
    const first = this.state.width === 800 && this.state.height === 600
    this.setState(
      { width: el.clientWidth, height: el.clientHeight },
      first ? () => this.fit(true) : undefined
    )
  }

  private visibleNodes(): ReadonlyArray<IVisibleNode> {
    const { graph, side } = this.props
    if (
      this.cachedFor !== null &&
      this.cachedFor.graph === graph &&
      this.cachedFor.side === side
    ) {
      return this.cachedNodes
    }

    const result: IVisibleNode[] = []
    for (const diff of graph.nodes) {
      if (side === 'before' && diff.status === 'added') {
        continue
      }
      if (side === 'after' && diff.status === 'removed') {
        continue
      }
      const node = side === 'before' ? diff.previous ?? diff.node : diff.node
      result.push({
        key: nodeKey(diff.node),
        node,
        layout: layoutNode(node),
        diff,
        status: diff.status,
      })
    }
    // Comment boxes go behind everything else
    result.sort((a, b) => Number(b.node.isComment) - Number(a.node.isComment))

    this.cachedFor = { graph, side }
    this.cachedNodes = result
    return result
  }

  private fitAll = () => this.fit(false)
  private fitChanges = () => this.fit(true)

  /** Frames the first change (or all the changes, if they fit), or every node */
  private fit(onlyChanges: boolean) {
    // Measured on both versions of every node, so Before and After agree
    const all: INodeLayout[] = []
    const changed: INodeLayout[] = []
    for (const d of this.props.graph.nodes) {
      const layouts = [layoutNode(d.node)]
      if (d.previous !== undefined) {
        layouts.push(layoutNode(d.previous))
      }
      all.push(...layouts)
      if (d.status !== 'same' && d.status !== 'moved') {
        changed.push(...layouts)
      }
    }
    const nodes = onlyChanges && changed.length > 0 ? changed : all
    const b = boundsOf(nodes)
    const { width, height } = this.state
    const margin = 60
    const bw = Math.max(b.maxX - b.minX, 1)
    const bh = Math.max(b.maxY - b.minY, 1)
    let k = Math.min(
      maxZoom,
      Math.max(
        minZoom,
        Math.min((width - margin * 2) / bw, (height - margin * 2) / bh, 1)
      )
    )
    let cx = (b.minX + b.maxX) / 2
    let cy = (b.minY + b.maxY) / 2
    if (onlyChanges && changed.length > 0 && k < 0.45) {
      // The changes are spread too far apart: start on the first one instead
      const first = [...changed].sort((l, r) => l.x - r.x || l.y - r.y)[0]
      k = 0.7
      cx = first.x + first.width / 2
      cy = first.y + first.height / 2
    }
    this.setTransform({ k, x: width / 2 - cx * k, y: height / 2 - cy * k })
  }

  private focusOn(key: string) {
    const target = this.visibleNodes().find(n => n.key === key)
    if (target === undefined) {
      return
    }
    const { width, height } = this.state
    const k = Math.max(this.currentTransform().k, 0.6)
    this.setTransform({
      k,
      x: width / 2 - (target.layout.x + target.layout.width / 2) * k,
      y: height / 2 - (target.layout.y + target.layout.height / 2) * k,
    })
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const el = this.container.current
    if (el === null) {
      return
    }
    const rect = el.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top
    const t = this.live
    const k = Math.min(maxZoom, Math.max(minZoom, t.k * Math.exp(-e.deltaY * 0.0015)))
    const ratio = k / t.k
    this.setTransform({ k, x: px - (px - t.x) * ratio, y: py - (py - t.y) * ratio })
  }

  private onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 && e.button !== 1) {
      return
    }
    this.dragging = { x: e.clientX, y: e.clientY }
    this.moved = false
  }

  private onMouseMove = (e: MouseEvent) => {
    if (this.dragging === null) {
      return
    }
    const dx = e.clientX - this.dragging.x
    const dy = e.clientY - this.dragging.y
    if (Math.abs(dx) + Math.abs(dy) > 2) {
      this.moved = true
    }
    this.dragging = { x: e.clientX, y: e.clientY }
    const t = this.live
    this.setTransform({ ...t, x: t.x + dx, y: t.y + dy })
  }

  private onMouseUp = () => {
    this.dragging = null
  }

  private onBackgroundClick = () => {
    if (!this.moved) {
      this.props.onSelect(null)
    }
  }

  private zoomBy(factor: number) {
    const { width, height } = this.state
    const t = this.live
    const k = Math.min(maxZoom, Math.max(minZoom, t.k * factor))
    const ratio = k / t.k
    this.setTransform({
      k,
      x: width / 2 - (width / 2 - t.x) * ratio,
      y: height / 2 - (height / 2 - t.y) * ratio,
    })
  }

  public render() {
    const nodes = this.visibleNodes()
    const byKey = new Map(nodes.map(n => [n.key, n]))
    const { width, height } = this.state
    const transform = this.currentTransform()
    this.live = transform
    const { side, selectedKey } = this.props
    const changedNodes = new Set(
      nodes.filter(n => n.status !== 'same' && n.status !== 'moved').map(n => n.key)
    )

    const edges = this.props.graph.edges.filter(e =>
      side === 'before'
        ? e.status !== 'added'
        : side === 'after'
        ? e.status !== 'removed'
        : true
    )

    return (
      <div className="blueprint-graph" ref={this.container}>
        <svg
          width={width}
          height={height}
          onMouseDown={this.onMouseDown}
          onClick={this.onBackgroundClick}
        >
          <defs>
            <pattern
              id={`bp-grid-${side}`}
              x={transform.x}
              y={transform.y}
              width={16 * transform.k}
              height={16 * transform.k}
              patternUnits="userSpaceOnUse"
            >
              <path
                d={`M ${16 * transform.k} 0 L 0 0 0 ${16 * transform.k}`}
                fill="none"
                stroke="#242424"
                strokeWidth="1"
              />
            </pattern>
            <pattern
              id={`bp-grid-major-${side}`}
              x={transform.x}
              y={transform.y}
              width={128 * transform.k}
              height={128 * transform.k}
              patternUnits="userSpaceOnUse"
            >
              <path
                d={`M ${128 * transform.k} 0 L 0 0 0 ${128 * transform.k}`}
                fill="none"
                stroke="#2e2e2e"
                strokeWidth="1.2"
              />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="#181818" />
          {transform.k > 0.25 && (
            <rect width="100%" height="100%" fill={`url(#bp-grid-${side})`} />
          )}
          <rect width="100%" height="100%" fill={`url(#bp-grid-major-${side})`} />
          <g transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}>
            {nodes.filter(n => n.node.isComment).map(n => this.renderComment(n, n.key === selectedKey))}
            {edges.map((e, i) => this.renderEdge(e, byKey, i, changedNodes, selectedKey))}
            {nodes.filter(n => !n.node.isComment).map(n => this.renderNode(n, n.key === selectedKey))}
          </g>
        </svg>
        <div className="blueprint-graph-controls">
          <button onClick={() => this.zoomBy(1.25)} title="Zoom in">+</button>
          <button onClick={() => this.zoomBy(0.8)} title="Zoom out">−</button>
          <button onClick={this.fitChanges} title="Show the changed nodes">Changes</button>
          <button onClick={this.fitAll} title="Fit whole graph to window">Fit all</button>
        </div>
        {nodes.length === 0 && (
          <div className="blueprint-graph-empty">Nothing to show on this side</div>
        )}
      </div>
    )
  }

  private renderEdge(
    edge: IGraphDiff['edges'][number],
    byKey: ReadonlyMap<string, IVisibleNode>,
    index: number,
    changedNodes: ReadonlySet<string>,
    selectedKey: string | null
  ) {
    const from = byKey.get(edge.fromNode)
    const to = byKey.get(edge.toNode)
    if (from === undefined || to === undefined) {
      return null
    }
    const fromPin = from.node.pins.find(
      p => p.direction === 'output' && p.name === edge.fromPin
    )
    const toPin = to.node.pins.find(
      p => p.direction === 'input' && p.name === edge.toPin
    )
    if (fromPin === undefined || toPin === undefined) {
      return null
    }
    const a = pinPosition(from.layout, fromPin)
    const b = pinPosition(to.layout, toPin)
    if (a === null || b === null) {
      return null
    }

    const changed = edge.status !== 'same'
    const related =
      changed ||
      changedNodes.has(edge.fromNode) ||
      changedNodes.has(edge.toNode) ||
      edge.fromNode === selectedKey ||
      edge.toNode === selectedKey
    // A reroute dot has the type of whatever is plugged into it
    const typePin =
      fromPin.category === 'wildcard' && toPin.category !== 'wildcard'
        ? toPin
        : fromPin
    const exec = typePin.category === 'exec'
    const color =
      edge.status === 'added'
        ? statusColors.added
        : edge.status === 'removed'
        ? statusColors.removed
        : pinColor(typePin)

    return (
      <path
        key={`e${index}`}
        d={wirePath(a, b)}
        fill="none"
        stroke={color}
        strokeWidth={(exec ? 3 : 2) + (changed ? 1 : 0)}
        strokeLinecap="round"
        strokeDasharray={edge.status === 'removed' ? '8 5' : undefined}
        opacity={related ? 1 : 0.4}
      />
    )
  }

  private renderComment(n: IVisibleNode, selected: boolean) {
    const { layout, node } = n
    const color = statusColors[n.status]
    return (
      <g
        key={n.key}
        transform={`translate(${layout.x} ${layout.y})`}
        onClick={e => this.selectNode(e, n.key)}
      >
        <rect
          width={layout.width}
          height={layout.height}
          rx={4}
          fill={node.commentColor ?? '#fff'}
          fillOpacity={0.12}
          stroke={n.status === 'same' ? node.commentColor ?? '#777' : color}
          strokeWidth={selected ? 3 : 1.5}
        />
        <text x={10} y={18} className="blueprint-comment-text">
          {node.comment}
        </text>
      </g>
    )
  }

  private selectNode(e: React.MouseEvent, key: string) {
    e.stopPropagation()
    if (!this.moved) {
      this.props.onSelect(key)
    }
  }

  private renderNode(n: IVisibleNode, selected: boolean) {
    const { layout, node } = n
    const color = statusColors[n.status]
    const header = nodeHeaderColor(node)
    const dimmed = n.status === 'same' || n.status === 'moved'
    const tooltip =
      n.diff.changes.length > 0
        ? `${node.title}\n${n.diff.changes.join('\n')}`
        : node.title

    if (layout.reroute) {
      return this.renderReroute(n, selected, dimmed)
    }

    const badge: Record<ChangeStatus, string> = {
      added: '+',
      removed: '−',
      modified: '~',
      moved: '↔',
      same: '',
    }

    return (
      <g
        key={n.key}
        transform={`translate(${layout.x} ${layout.y})`}
        opacity={dimmed ? 0.5 : 1}
        onClick={e => this.selectNode(e, n.key)}
        className="blueprint-node"
      >
        <title>{tooltip}</title>
        <rect
          width={layout.width}
          height={layout.height}
          rx={6}
          fill="#222"
          fillOpacity={0.96}
          stroke={selected ? '#ffffff' : color}
          strokeWidth={n.status === 'same' ? 1.5 : 3}
          strokeDasharray={n.status === 'removed' ? '8 5' : undefined}
        />
        <rect width={layout.width} height={layout.headerHeight} rx={6} fill={header} />
        <rect y={layout.headerHeight - 8} width={layout.width} height={8} fill={header} />
        <text x={10} y={17} className="blueprint-node-title">
          {node.title}
        </text>
        {node.subtitle !== '' && (
          <text x={10} y={headerHeight + 6} className="blueprint-node-subtitle">
            {node.subtitle}
          </text>
        )}
        {n.status !== 'same' && (
          <g transform={`translate(${layout.width - 20} 4)`}>
            <rect width={16} height={16} rx={8} fill={color} />
            <text x={8} y={12} textAnchor="middle" className="blueprint-node-badge">
              {badge[n.status]}
            </text>
          </g>
        )}
        {layout.inputs.map((p, i) => this.renderPin(p, i, layout, true))}
        {layout.outputs.map((p, i) => this.renderPin(p, i, layout, false))}
      </g>
    )
  }

  /** A reroute node is just a dot on the wire, where the user left it */
  private renderReroute(n: IVisibleNode, selected: boolean, dimmed: boolean) {
    const { layout, node } = n
    const pin = node.pins.find(p => p.direction === 'input') ?? node.pins[0]
    const color = pin !== undefined ? pinColor(pin) : '#8a8a8a'
    const cx = layout.x + layout.width / 2
    const cy = layout.y + layout.height / 2
    return (
      <g
        key={n.key}
        opacity={dimmed ? 0.6 : 1}
        onClick={e => this.selectNode(e, n.key)}
        className="blueprint-node"
      >
        <title>{`Reroute${n.diff.changes.length > 0 ? '\n' + n.diff.changes.join('\n') : ''}`}</title>
        {(n.status !== 'same' || selected) && (
          <circle
            cx={cx}
            cy={cy}
            r={10}
            fill="none"
            stroke={selected ? '#ffffff' : statusColors[n.status]}
            strokeWidth={2.5}
            strokeDasharray={n.status === 'removed' ? '4 3' : undefined}
          />
        )}
        <circle cx={cx} cy={cy} r={6} fill={color} stroke="#111" strokeWidth={1.5} />
      </g>
    )
  }

  private renderPin(
    pin: IBlueprintPin,
    index: number,
    layout: INodeLayout,
    isInput: boolean
  ) {
    const y = layout.headerHeight + index * rowHeight + rowHeight / 2 + 2
    const x = isInput ? 0 : layout.width
    const color = pinColor(pin)
    const connected = pin.links.length > 0
    const label = pinLabel(pin)
    const showDefault =
      isInput && !connected && pin.category !== 'exec' && pin.defaultValue !== ''

    const shape =
      pin.category === 'exec' ? (
        <polygon
          points={`${x - 5},${y - 6} ${x + 3},${y - 6} ${x + 7},${y} ${x + 3},${y + 6} ${x - 5},${y + 6}`}
          fill={connected ? color : 'none'}
          stroke={color}
          strokeWidth={1.8}
        />
      ) : (
        <circle
          cx={x}
          cy={y}
          r={pinRadius}
          fill={connected ? color : '#222'}
          stroke={color}
          strokeWidth={1.8}
        />
      )

    return (
      <g key={`${isInput ? 'i' : 'o'}${pin.id}${index}`}>
        {shape}
        {label !== '' && (
          <text
            x={isInput ? 12 : x - 12}
            y={y + 4}
            textAnchor={isInput ? 'start' : 'end'}
            className="blueprint-pin-label"
          >
            {label}
          </text>
        )}
        {showDefault && (
          <g transform={`translate(${12 + label.length * 6.6 + 8} ${y - 8})`}>
            <rect
              width={Math.min(pin.defaultValue.length, 14) * 6.6 + 10}
              height={16}
              rx={3}
              fill="#0e0e0e"
              stroke="#444"
            />
            <text x={5} y={12} className="blueprint-pin-default">
              {pin.defaultValue.length > 14
                ? pin.defaultValue.substring(0, 13) + '…'
                : pin.defaultValue}
            </text>
          </g>
        )}
      </g>
    )
  }
}
