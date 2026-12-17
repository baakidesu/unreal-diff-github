import { describe, it } from 'node:test'
import assert from 'node:assert'
import * as Path from 'path'
import * as os from 'os'
import { mkdtemp, mkdir, writeFile, readFile, lstat, readdir } from 'fs/promises'
import { mirrorFolder, mirrorFolderMulti, removeStage } from '../../src/lib/blueprint-diff/stage-tools'

describe('blueprint diff staging', () => {
  it('mirrors a project without copying, and cleans up without touching the original', async () => {
    const root = await mkdtemp(Path.join(os.tmpdir(), 'bpstage-'))
    const content = Path.join(root, 'real', 'Content')
    await mkdir(Path.join(content, 'Blueprints', 'Items'), { recursive: true })
    await mkdir(Path.join(content, 'Maps'), { recursive: true })
    await writeFile(Path.join(content, 'Blueprints', 'Items', 'BP_A.uasset'), 'new')
    await writeFile(Path.join(content, 'Blueprints', 'Items', 'BP_B.uasset'), 'b')
    await writeFile(Path.join(content, 'Blueprints', 'Other.uasset'), 'o')
    await writeFile(Path.join(content, 'Maps', 'M.umap'), 'm')

    const stage = Path.join(root, 'stage')
    await mirrorFolder(content, Path.join(stage, 'Content'), ['Blueprints', 'Items'], new Set(['bp_a.uasset']))

    // folders on the route are real, the rest are links
    assert.ok((await lstat(Path.join(stage, 'Content', 'Maps'))).isSymbolicLink())
    assert.ok((await lstat(Path.join(stage, 'Content', 'Blueprints'))).isDirectory())
    // the asset being replaced is left out so the older version can be written
    const items = await readdir(Path.join(stage, 'Content', 'Blueprints', 'Items'))
    assert.deepEqual(items.sort(), ['BP_B.uasset'])
    await writeFile(Path.join(stage, 'Content', 'Blueprints', 'Items', 'BP_A.uasset'), 'old')

    await removeStage(stage)

    assert.equal(await readFile(Path.join(content, 'Blueprints', 'Items', 'BP_A.uasset'), 'utf8'), 'new')
    assert.equal(await readFile(Path.join(content, 'Maps', 'M.umap'), 'utf8'), 'm')
    assert.equal(await readFile(Path.join(content, 'Blueprints', 'Other.uasset'), 'utf8'), 'o')
    await assert.rejects(lstat(stage))
  })

  it('mirrors several asset routes at once and keeps the real project intact', async () => {
    const root = await mkdtemp(Path.join(os.tmpdir(), 'bpstage-'))
    const content = Path.join(root, 'real', 'Content')
    await mkdir(Path.join(content, 'Blueprints', 'Items'), { recursive: true })
    await mkdir(Path.join(content, 'Maps'), { recursive: true })
    await writeFile(Path.join(content, 'Blueprints', 'Items', 'BP_A.uasset'), 'new')
    await writeFile(Path.join(content, 'Blueprints', 'Items', 'BP_B.uasset'), 'b')
    await writeFile(Path.join(content, 'Blueprints', 'Other.uasset'), 'o')
    await writeFile(Path.join(content, 'Maps', 'M.umap'), 'm')

    const stage = Path.join(root, 'stage')
    await mirrorFolderMulti(
      content,
      Path.join(stage, 'Content'),
      [['Blueprints', 'Items'], ['Blueprints', 'Items'], ['Maps']],
      new Set(['blueprints/items/bp_a.uasset'])
    )

    assert.ok((await lstat(Path.join(stage, 'Content', 'Maps'))).isDirectory())
    assert.deepEqual((await readdir(Path.join(stage, 'Content', 'Blueprints', 'Items'))).sort(), ['BP_B.uasset'])
    // files on the way are linked too, so references to neighbours resolve
    assert.ok((await readdir(Path.join(stage, 'Content', 'Blueprints'))).includes('Other.uasset'))
    await writeFile(Path.join(stage, 'Content', 'Blueprints', 'Items', 'BP_A__bpdiff0.uasset'), 'old')

    await removeStage(stage)
    assert.equal(await readFile(Path.join(content, 'Blueprints', 'Items', 'BP_A.uasset'), 'utf8'), 'new')
    assert.equal(await readFile(Path.join(content, 'Maps', 'M.umap'), 'utf8'), 'm')
    await assert.rejects(lstat(stage))
  })
})
