import { Repository } from '../../models/repository'
import { CommittedFileChange } from '../../models/status'
import { IAssetRevision } from '../../models/diff'
import { getUnrealAssetRevisions } from '../git/diff'
import { prefetchBlueprintTexts, resolveEnginePath } from './exporter'
import { isRepositoryTrusted } from './trust'

/** Where the user's choice of engine folder is kept (shared with the diff view) */
export const enginePathStorageKey = 'blueprint-diff-engine-path'

/** More than this many assets in one commit are left to be read when opened */
const maxPrefetchedAssets = 8

/**
 * Starts reading the Blueprints changed in the selected commit(s) in the
 * background, so the diff is ready by the time one is clicked. Never throws.
 *
 * @param shas the selected commits, oldest first
 */
export async function prefetchCommitBlueprints(
  repository: Repository,
  files: ReadonlyArray<CommittedFileChange>,
  shas: ReadonlyArray<string>
): Promise<void> {
  try {
    // Unreal runs the project's own code: never without the user's say-so
    if (shas.length === 0 || !isRepositoryTrusted(repository.path)) {
      return
    }
    const assets = files
      .filter(f => /\.uasset$/i.test(f.path))
      .slice(0, maxPrefetchedAssets)
    if (assets.length === 0) {
      return
    }

    const enginePath = await resolveEnginePath(
      repository,
      assets[0].path,
      localStorage.getItem(enginePathStorageKey)
    )
    if (enginePath === null) {
      // The diff view asks for the engine folder when it is opened
      return
    }

    const newest = shas[shas.length - 1]
    const oldest = shas[0]
    const revisions: IAssetRevision[] = []
    for (const file of assets) {
      const { previous, current } = getUnrealAssetRevisions(file, newest, oldest)
      if (previous !== null && current !== null) {
        revisions.push(previous, current)
      }
    }
    await prefetchBlueprintTexts(repository, revisions, enginePath)
  } catch {
    // Only a head start: opening the diff reads the asset again if needed
  }
}
