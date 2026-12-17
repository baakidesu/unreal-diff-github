import * as React from 'react'

import { Repository } from '../../models/repository'
import { IAssetRevisions } from '../../models/diff'
import { BlueprintDiff } from './blueprint-diff/blueprint-diff'
import { revealInFileManager } from '../../lib/app-shell'

import { LinkButton } from '../lib/link-button'
import { RevealInFileManagerLabel } from '../lib/context-menu'

interface IBinaryFileProps {
  readonly repository: Repository
  readonly path: string
  readonly disabled?: boolean

  /** Set for Unreal assets (.uasset/.umap), which get a Blueprint viewer */
  readonly unrealAsset?: IAssetRevisions
}

/** represents the default view for a file that we cannot render a diff for */
export class BinaryFile extends React.Component<IBinaryFileProps, {}> {
  private reveal = () => {
    revealInFileManager(this.props.repository, this.props.path)
  }

  public render() {
    if (this.props.unrealAsset !== undefined) {
      return (
        <BlueprintDiff
          repository={this.props.repository}
          revisions={this.props.unrealAsset}
        />
      )
    }

    return (
      <div className="panel binary" id="diff">
        <div className="image-header">This binary file has changed.</div>
        <div className="image-header">
          <LinkButton onClick={this.reveal} disabled={this.props.disabled}>
            {RevealInFileManagerLabel}
          </LinkButton>
        </div>
      </div>
    )
  }
}
