import * as React from 'react'
import classNames from 'classnames'

import { Repository } from '../../../models/repository'
import { IAssetRevisions } from '../../../models/diff'
import { parseBlueprintText } from '../../../lib/blueprint-diff/t3d-parser'
import {
  ChangeStatus,
  IBlueprintDiff,
  IDiffNode,
  IGraphDiff,
  IVariableDiff,
  VariableStatus,
  diffBlueprints,
  nodeKey,
} from '../../../lib/blueprint-diff/graph-diff'
import {
  exportBlueprintText,
  resolveEnginePath,
} from '../../../lib/blueprint-diff/exporter'
import {
  isRepositoryTrusted,
  trustRepository,
} from '../../../lib/blueprint-diff/trust'
import { Button } from '../../lib/button'
import { pinColor } from '../../../lib/blueprint-diff/layout'
import { GraphView, ITransform, statusColors } from './graph-view'

const enginePathStorageKey = 'blueprint-diff-engine-path'

interface IBlueprintDiffProps {
  readonly repository: Repository
  readonly revisions: IAssetRevisions
}

type ViewMode = 'unified' | 'split'

interface IBlueprintDiffState {
  readonly phase: 'loading' | 'needs-trust' | 'needs-engine' | 'error' | 'ready'
  readonly progress: string
  readonly error: string
  readonly diff: IBlueprintDiff | null
  readonly graphName: string | null
  readonly mode: ViewMode
  readonly selectedKey: string | null
  readonly focusKey: string | null
  readonly enginePathInput: string
  /** Camera shared by the two panes of Before | After */
  readonly view: ITransform | null
  readonly showUnchangedVariables: boolean
}

function revisionsId(r: IAssetRevisions): string {
  return JSON.stringify(r)
}

const statusLabel: Record<ChangeStatus, string> = {
  added: 'Added',
  removed: 'Removed',
  modified: 'Changed',
  moved: 'Moved',
  same: 'Unchanged',
}

const statusOrder: ReadonlyArray<ChangeStatus> = [
  'removed',
  'added',
  'modified',
  'moved',
]

/**
 * Shows what changed in an Unreal Engine Blueprint (.uasset/.umap) between two
 * versions, drawn as the node graphs the Blueprint editor would show.
 */
export class BlueprintDiff extends React.Component<
  IBlueprintDiffProps,
  IBlueprintDiffState
> {
  private loadToken = 0

  public constructor(props: IBlueprintDiffProps) {
    super(props)
    this.state = {
      phase: 'loading',
      progress: 'Starting…',
      error: '',
      diff: null,
      graphName: null,
      mode: 'unified',
      selectedKey: null,
      focusKey: null,
      enginePathInput: localStorage.getItem(enginePathStorageKey) ?? '',
      view: null,
      showUnchangedVariables: false,
    }
  }

  public componentDidMount() {
    this.load()
  }

  public componentDidUpdate(prev: IBlueprintDiffProps) {
    if (
      prev.repository.path !== this.props.repository.path ||
      revisionsId(prev.revisions) !== revisionsId(this.props.revisions)
    ) {
      this.load()
    }
  }

  public componentWillUnmount() {
    this.loadToken++
  }

  private get assetPath(): string {
    const { current, previous } = this.props.revisions
    return (current ?? previous)?.path ?? ''
  }

  private async load() {
    const token = ++this.loadToken
    const alive = () => token === this.loadToken
    const { repository, revisions } = this.props

    this.setState({
      phase: 'loading',
      progress: 'Looking for Unreal Engine…',
      diff: null,
      graphName: null,
      selectedKey: null,
      focusKey: null,
      view: null,
    })

    if (!isRepositoryTrusted(repository.path)) {
      this.setState({ phase: 'needs-trust' })
      return
    }

    try {
      const enginePath = await resolveEnginePath(
        repository,
        this.assetPath,
        localStorage.getItem(enginePathStorageKey)
      )
      if (!alive()) {
        return
      }
      if (enginePath === null) {
        this.setState({ phase: 'needs-engine' })
        return
      }

      const read = async (revision: IAssetRevisions['previous']) => {
        if (revision === null) {
          return undefined
        }
        const exported = await exportBlueprintText(
          repository,
          revision,
          enginePath
        )
        return parseBlueprintText(exported.text)
      }

      // Both versions are read at the same time: each needs its own Unreal run
      this.setState({ progress: 'Reading both versions with Unreal Engine…' })
      const [before, after] = await Promise.all([
        read(revisions.previous),
        read(revisions.current),
      ])
      if (!alive()) {
        return
      }

      const diff = diffBlueprints(before, after)
      // Open on the first graph with a real change, not just moved nodes
      const firstChanged =
        diff.graphs.find(g => g.counts.added + g.counts.removed + g.counts.modified > 0) ??
        diff.graphs.find(g => g.status !== 'same')
      this.setState({
        phase: 'ready',
        diff,
        graphName: (firstChanged ?? diff.graphs[0])?.name ?? null,
      })
    } catch (e) {
      if (alive()) {
        this.setState({
          phase: 'error',
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }

  private onEnginePathChanged = (e: React.ChangeEvent<HTMLInputElement>) => {
    this.setState({ enginePathInput: e.currentTarget.value })
  }

  private onSaveEnginePath = () => {
    localStorage.setItem(enginePathStorageKey, this.state.enginePathInput.trim())
    this.load()
  }

  private onTrustRepository = () => {
    trustRepository(this.props.repository.path)
    this.load()
  }

  private selectGraph(name: string) {
    this.setState({ graphName: name, selectedKey: null, focusKey: null, view: null })
  }

  private onViewChange = (view: ITransform) => {
    this.setState({ view })
  }

  private onToggleUnchangedVariables = () => {
    this.setState(s => ({ showUnchangedVariables: !s.showUnchangedVariables }))
  }

  private onSetUnified = () => this.setState({ mode: 'unified', view: null })
  private onSetSplit = () => this.setState({ mode: 'split', view: null })

  private onSelect = (key: string | null) => {
    this.setState({ selectedKey: key })
  }

  private focus(key: string) {
    this.setState({ selectedKey: key, focusKey: key })
  }

  public render() {
    return (
      <div className="panel blueprint-diff" id="diff">
        {this.renderBody()}
      </div>
    )
  }

  private renderBody() {
    const { phase } = this.state

    if (phase === 'loading') {
      return (
        <div className="blueprint-diff-message">
          <div className="blueprint-diff-spinner" />
          <div>{this.state.progress}</div>
          <div className="blueprint-diff-hint">
            The first time a version is opened, Unreal Engine runs in the
            background to read it. This can take a minute. After that it is
            instant.
          </div>
        </div>
      )
    }

    if (phase === 'needs-trust') {
      return (
        <div className="blueprint-diff-message">
          <div>
            To show this Blueprint, Unreal Engine opens the project in this
            repository in the background. That runs the project's own code
            (startup scripts, plugins and game modules), just like opening it
            in the Unreal Editor.
          </div>
          <div className="blueprint-diff-hint">
            Only continue if you trust where this repository came from.
          </div>
          <div className="blueprint-diff-engine-row">
            <Button onClick={this.onTrustRepository}>
              Trust this repository
            </Button>
          </div>
        </div>
      )
    }

    if (phase === 'needs-engine') {
      return (
        <div className="blueprint-diff-message">
          <div>
            Blueprint diffs are read with Unreal Engine itself. Choose the
            engine folder (the one that contains <code>Engine</code>).
          </div>
          <div className="blueprint-diff-engine-row">
            <input
              type="text"
              value={this.state.enginePathInput}
              placeholder="C:\Program Files\Epic Games\UE_5.8"
              onChange={this.onEnginePathChanged}
            />
            <Button onClick={this.onSaveEnginePath}>Use this engine</Button>
          </div>
        </div>
      )
    }

    if (phase === 'error') {
      return (
        <div className="blueprint-diff-message">
          <div>Could not read this Blueprint.</div>
          <pre className="blueprint-diff-error">{this.state.error}</pre>
          <div className="blueprint-diff-engine-row">
            <input
              type="text"
              value={this.state.enginePathInput}
              placeholder="Unreal Engine folder"
              onChange={this.onEnginePathChanged}
            />
            <Button onClick={this.onSaveEnginePath}>Retry</Button>
          </div>
        </div>
      )
    }

    return this.renderDiff()
  }

  private renderDiff() {
    const { diff, graphName, mode, selectedKey, focusKey, view } = this.state
    const { revisions } = this.props
    if (diff === null || diff.graphs.length === 0) {
      return (
        <div className="blueprint-diff-message">
          No Blueprint graphs were found in this asset.
        </div>
      )
    }
    const graph = diff.graphs.find(g => g.name === graphName) ?? diff.graphs[0]
    const hasLogicChange = diff.graphs.some(
      g => g.counts.added + g.counts.removed + g.counts.modified > 0
    )
    const hasMoves = diff.graphs.some(g => g.counts.moved > 0)

    return (
      <div className="blueprint-diff-layout">
        {!hasLogicChange && (
          <div className="blueprint-diff-notice">
            {hasMoves
              ? 'No logic changes: nodes were only moved. '
              : 'No changes in the Blueprint graphs. '}
            The file changed in data that is not drawn here (variable
            defaults, components, class settings, the saved editor view, or a
            resave after a Blueprint it uses was recompiled).
          </div>
        )}
        <div className="blueprint-diff-toolbar">
          <div className="blueprint-diff-tabs">
            {diff.graphs.map(g => (
              <button
                key={g.name}
                className={classNames('blueprint-diff-tab', {
                  selected: g.name === graph.name,
                })}
                onClick={() => this.selectGraph(g.name)}
              >
                <span
                  className="blueprint-diff-dot"
                  style={{ background: statusColors[g.status] }}
                />
                {g.name}
                {g.counts.added + g.counts.removed + g.counts.modified > 0 && (
                  <span className="blueprint-diff-tab-count">
                    {g.counts.added + g.counts.removed + g.counts.modified}
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="blueprint-diff-modes">
            <button
              className={classNames({ selected: mode === 'unified' })}
              onClick={this.onSetUnified}
            >
              Changes
            </button>
            <button
              className={classNames({ selected: mode === 'split' })}
              onClick={this.onSetSplit}
            >
              Before | After
            </button>
          </div>
        </div>

        <div className="blueprint-diff-main">
          {this.renderLeftPanel(diff, graph)}
          <div className="blueprint-diff-canvas">
            {mode === 'unified' ? (
              <GraphView
                graph={graph}
                side="unified"
                focusKey={focusKey}
                selectedKey={selectedKey}
                onSelect={this.onSelect}
              />
            ) : (
              <div className="blueprint-diff-split">
                <div className="blueprint-diff-pane">
                  <div className="blueprint-diff-pane-title before">
                    Before
                    <span>
                      {revisions.previous === null
                        ? ' (did not exist)'
                        : revisions.current?.commitish === null
                        ? ' (last commit)'
                        : ' (previous commit)'}
                    </span>
                  </div>
                  <GraphView
                    graph={graph}
                    side="before"
                    focusKey={focusKey}
                    selectedKey={selectedKey}
                    onSelect={this.onSelect}
                    view={view}
                    onViewChange={this.onViewChange}
                  />
                </div>
                <div className="blueprint-diff-pane">
                  <div className="blueprint-diff-pane-title after">
                    After
                    <span>
                      {revisions.current === null
                        ? ' (deleted)'
                        : revisions.current.commitish === null
                        ? ' (working copy)'
                        : ''}
                    </span>
                  </div>
                  <GraphView
                    graph={graph}
                    side="after"
                    focusKey={focusKey}
                    selectedKey={selectedKey}
                    onSelect={this.onSelect}
                    view={view}
                    onViewChange={this.onViewChange}
                  />
                </div>
              </div>
            )}
          </div>
          {this.renderChangeList(graph)}
        </div>
      </div>
    )
  }

  private renderLeftPanel(diff: IBlueprintDiff, graph: IGraphDiff) {
    const { showUnchangedVariables } = this.state
    const changed = diff.variables.filter(v => v.status !== 'same')
    const unchanged = diff.variables.filter(v => v.status === 'same')
    const counts = (s: VariableStatus) =>
      changed.filter(v => v.status === s).length

    return (
      <div className="blueprint-diff-left">
        <div className="blueprint-diff-panel-title">
          Variables
          <span className="blueprint-diff-panel-counts">
            {counts('added') > 0 && (
              <span style={{ color: statusColors.added }}>+{counts('added')}</span>
            )}
            {counts('removed') > 0 && (
              <span style={{ color: statusColors.removed }}>−{counts('removed')}</span>
            )}
            {counts('modified') + counts('renamed') > 0 && (
              <span style={{ color: statusColors.modified }}>
                ~{counts('modified') + counts('renamed')}
              </span>
            )}
          </span>
        </div>
        {diff.variables.length === 0 && (
          <div className="blueprint-diff-none">No variables.</div>
        )}
        {changed.map(v => this.renderVariable(v))}
        {unchanged.length > 0 && (
          <button
            className="blueprint-diff-toggle"
            onClick={this.onToggleUnchangedVariables}
          >
            {showUnchangedVariables ? '▾' : '▸'} Unchanged ({unchanged.length})
          </button>
        )}
        {showUnchangedVariables && unchanged.map(v => this.renderVariable(v))}

        <div className="blueprint-diff-panel-title">Graphs</div>
        {diff.graphs.map(g => (
          <button
            key={g.name}
            className={classNames('blueprint-diff-graph-row', {
              selected: g.name === graph.name,
            })}
            onClick={() => this.selectGraph(g.name)}
          >
            <span
              className="blueprint-diff-dot"
              style={{ background: statusColors[g.status] }}
            />
            <span className="blueprint-diff-graph-name">{g.name}</span>
          </button>
        ))}
      </div>
    )
  }

  private renderVariable(v: IVariableDiff) {
    const marks: Record<VariableStatus, { text: string; color: string }> = {
      added: { text: '+', color: statusColors.added },
      removed: { text: '−', color: statusColors.removed },
      modified: { text: '~', color: statusColors.modified },
      renamed: { text: 'Aa', color: statusColors.modified },
      same: { text: '', color: 'transparent' },
    }
    const mark = marks[v.status]
    const name =
      v.status === 'renamed' && v.previous !== undefined
        ? `${v.previous.name} → ${v.variable.name}`
        : v.variable.name
    return (
      <div
        key={v.variable.guid + v.variable.name}
        className={classNames('blueprint-diff-var', v.status)}
        style={{ borderLeftColor: mark.color }}
      >
        <div className="blueprint-diff-var-head">
          <span
            className="blueprint-diff-var-type"
            style={{ background: pinColor(v.variable) }}
          />
          <span className="blueprint-diff-var-name" title={v.variable.friendlyName}>
            {name}
          </span>
          {mark.text !== '' && (
            <span className="blueprint-diff-var-mark" style={{ background: mark.color }}>
              {mark.text}
            </span>
          )}
        </div>
        <div className="blueprint-diff-var-sub">
          {v.variable.typeName}
          {v.variable.group !== '' && ` · ${v.variable.group}`}
        </div>
        {v.changes
          .filter(c => !c.startsWith('Renamed:'))
          .map((c, i) => (
            <div key={i} className="blueprint-diff-item-change">
              {c}
            </div>
          ))}
      </div>
    )
  }

  private renderChangeList(graph: IGraphDiff) {
    const changed = graph.nodes.filter(n => n.status !== 'same')
    const { selectedKey } = this.state
    const { counts } = graph

    return (
      <div className="blueprint-diff-sidebar">
        <div className="blueprint-diff-summary">
          <span style={{ color: statusColors.added }}>+{counts.added}</span>
          <span style={{ color: statusColors.removed }}>−{counts.removed}</span>
          <span style={{ color: statusColors.modified }}>~{counts.modified}</span>
          <span style={{ color: statusColors.moved }}>↔{counts.moved}</span>
        </div>
        {changed.length === 0 && (
          <div className="blueprint-diff-none">No changes in this graph.</div>
        )}
        {statusOrder.map(status => {
          const items = changed.filter(n => n.status === status)
          if (items.length === 0) {
            return null
          }
          return (
            <div key={status} className="blueprint-diff-group">
              <div
                className="blueprint-diff-group-title"
                style={{ color: statusColors[status] }}
              >
                {statusLabel[status]} ({items.length})
              </div>
              {items.map(n => this.renderChangeItem(n, selectedKey))}
            </div>
          )
        })}
      </div>
    )
  }

  private renderChangeItem(n: IDiffNode, selectedKey: string | null) {
    const key = nodeKey(n.node)
    const title =
      n.node.isComment
        ? `Comment: ${n.node.comment}`
        : n.node.title || n.node.className
    return (
      <button
        key={key}
        className={classNames('blueprint-diff-item', {
          selected: key === selectedKey,
        })}
        onClick={() => this.focus(key)}
      >
        <div className="blueprint-diff-item-title">{title}</div>
        {n.status !== 'moved' &&
          n.changes.slice(0, 6).map((c, i) => (
            <div key={i} className="blueprint-diff-item-change">
              {c}
            </div>
          ))}
        {n.changes.length > 6 && (
          <div className="blueprint-diff-item-change">
            +{n.changes.length - 6} more
          </div>
        )}
      </button>
    )
  }
}
