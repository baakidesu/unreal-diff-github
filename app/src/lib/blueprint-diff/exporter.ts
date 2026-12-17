import * as Path from 'path'
import * as os from 'os'
import { createHash, randomBytes } from 'crypto'
import { spawn } from 'child_process'
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  stat,
  symlink,
  writeFile,
} from 'fs/promises'

import { Repository } from '../../models/repository'
import { IAssetRevision } from '../../models/diff'
import { git } from '../git/core'
import { exportScript } from './export-script'
import { mirrorFolderMulti, removeStage } from './stage-tools'

const cacheRoot = Path.join(os.tmpdir(), 'github-desktop-blueprint-diff')
const editorTimeoutMs = 10 * 60 * 1000

/** Where exported text, scratch projects and the log of the last run are kept */
export const blueprintDiffCacheDirectory = cacheRoot

const toPosix = (p: string) => p.split(Path.sep).join('/')

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

interface IUnrealProject {
  /** Absolute directory of the .uproject */
  readonly directory: string
  readonly fileName: string
}

/** Finds the .uproject that owns an asset by walking up towards the repository root */
async function findProject(
  repository: Repository,
  assetPath: string
): Promise<IUnrealProject> {
  let dir = Path.dirname(Path.join(repository.path, assetPath))
  const root = Path.resolve(repository.path)

  for (;;) {
    try {
      const entries = await readdir(dir)
      const uproject = entries.find(e => e.toLowerCase().endsWith('.uproject'))
      if (uproject !== undefined) {
        return { directory: dir, fileName: uproject }
      }
    } catch {
      // the folder may not exist in the working directory any more
    }
    if (Path.resolve(dir) === root) {
      break
    }
    const parent = Path.dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  throw new Error('Could not find the .uproject this asset belongs to.')
}

/** `Content/Blueprints/BP_X.uasset` -> `/Game/Blueprints/BP_X` */
function packageNameOf(project: IUnrealProject, repository: Repository, assetPath: string) {
  const relative = toPosix(
    Path.relative(project.directory, Path.join(repository.path, assetPath))
  )
  if (!relative.startsWith('Content/')) {
    throw new Error(
      'Only assets in the project Content folder are supported (not plugin content).'
    )
  }
  return '/Game/' + relative.substring('Content/'.length).replace(/\.(uasset|umap)$/i, '')
}

/** Reads the engine version out of the .uproject and looks for a launcher install of it */
async function guessEnginePath(project: IUnrealProject): Promise<string | null> {
  try {
    const json = JSON.parse(
      await readFile(Path.join(project.directory, project.fileName), 'utf8')
    )
    const version = String(json.EngineAssociation ?? '')
    if (/^\d+\.\d+$/.test(version)) {
      const candidates = [
        `C:\\Program Files\\Epic Games\\UE_${version}`,
        `D:\\Program Files\\Epic Games\\UE_${version}`,
        `/Users/Shared/Epic Games/UE_${version}`,
      ]
      for (const c of candidates) {
        if (await exists(c)) {
          return c
        }
      }
    }
  } catch {
    // fall through
  }
  return null
}

const editorExecutable = (enginePath: string) =>
  Path.join(
    enginePath,
    'Engine',
    'Binaries',
    process.platform === 'win32' ? 'Win64' : 'Mac',
    process.platform === 'win32' ? 'UnrealEditor-Cmd.exe' : 'UnrealEditor-Cmd'
  )

/**
 * Finds the engine folder to use: the user's saved choice first, then the
 * install matching the project's EngineAssociation.
 */
export async function resolveEnginePath(
  repository: Repository,
  assetPath: string,
  saved: string | null
): Promise<string | null> {
  if (saved !== null && saved !== '' && (await exists(editorExecutable(saved)))) {
    return saved
  }
  const project = await findProject(repository, assetPath)
  const guess = await guessEnginePath(project)
  if (guess !== null && (await exists(editorExecutable(guess)))) {
    return guess
  }
  return null
}

function run(
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  doneFile?: string
): Promise<{ code: number | null; log: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { env, windowsHide: true })
    let log = ''
    const append = (d: Buffer) => {
      log += d.toString('utf8')
      if (log.length > 400_000) {
        log = log.substring(log.length - 200_000)
      }
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('Unreal Editor took too long and was stopped.'))
    }, timeoutMs)
    child.on('error', e => {
      clearTimeout(timer)
      clearInterval(poll)
      reject(e)
    })
    // The editor spends a second or more shutting down after the script has
    // written its result. Nothing is needed from it by then, so stop it.
    let poll: NodeJS.Timeout | undefined
    if (doneFile !== undefined) {
      poll = setInterval(() => {
        readFile(doneFile, 'utf8')
          .then(content => {
            JSON.parse(content)
            clearInterval(poll)
            child.kill()
          })
          .catch(() => {})
      }, 100)
    }
    child.on('close', code => {
      clearTimeout(timer)
      clearInterval(poll)
      resolve({ code, log })
    })
  })
}

/** Resolves a revision to the id of the blob it contains, used as the cache key */
async function blobIdOf(repository: Repository, revision: IAssetRevision) {
  if (revision.commitish === null) {
    // Only used to recognise a file we have already exported
    const full = Path.join(repository.path, revision.path)
    const info = await stat(full)
    return `worktree-${createHash('sha1')
      .update(`${full}|${info.size}|${info.mtimeMs}`)
      .digest('hex')}`
  }
  const r = await git(
    ['rev-parse', '--verify', `${revision.commitish}:${revision.path}`],
    repository.path,
    'blueprintDiffBlob'
  )
  return r.stdout.trim()
}

/** One revision of one asset that has to be exported in a run */
interface IBatchItem {
  readonly revision: IAssetRevision
  readonly cachedFile: string
  /** Appended to the asset's name inside the staged project so that several revisions can live side by side */
  readonly suffix: string
  readonly resolve: (value: IExportedBlueprint) => void
  readonly reject: (reason: Error) => void
}

const assetExtension = /\.(uasset|umap)$/i

/** Folders under Content, and the file name without extension, of an asset */
function locate(project: IUnrealProject, repository: Repository, assetPath: string) {
  const underContent = Path.relative(
    Path.join(project.directory, 'Content'),
    Path.join(repository.path, assetPath)
  )
  return {
    underContent,
    route: Path.dirname(underContent)
      .split(Path.sep)
      .filter(p => p !== '' && p !== '.'),
    stem: Path.basename(underContent).replace(assetExtension, ''),
  }
}

/**
 * Builds a throwaway project that contains the given revisions of assets
 * exactly as they were. Everything else it needs comes from the project on
 * disk. Each revision is stored under its own name (`Name__bpdiffN`).
 */
async function buildStage(
  repository: Repository,
  project: IUnrealProject,
  items: ReadonlyArray<IBatchItem>,
  stageDir: string
): Promise<string> {
  const stageProject = Path.join(stageDir, 'project')
  await mkdir(stageProject, { recursive: true })

  const routes: string[][] = []
  const skipFiles = new Set<string>()
  for (const item of items) {
    const { underContent, route, stem } = locate(project, repository, item.revision.path)
    routes.push(route)
    for (const e of ['.uasset', '.umap', '.uexp', '.ubulk', '.uptnl']) {
      skipFiles.add([...route, stem + e].join('/').toLowerCase())
    }
    void underContent
  }

  await mirrorFolderMulti(
    Path.join(project.directory, 'Content'),
    Path.join(stageProject, 'Content'),
    routes,
    skipFiles
  )

  // The assets themselves, as they were in the revisions being read
  await Promise.all(
    items.map(async item => {
      const { underContent } = locate(project, repository, item.revision.path)
      const revision = item.revision
      const target = Path.join(stageProject, 'Content', underContent).replace(
        assetExtension,
        item.suffix + '$&'
      )
      await mkdir(Path.dirname(target), { recursive: true })
      for (const e of ['.uasset', '.umap', '.uexp']) {
        const original = revision.path.replace(assetExtension, e)
        const destination = target.replace(assetExtension, e)
        try {
          if (revision.commitish === null) {
            await copyFile(Path.join(repository.path, original), destination)
          } else {
            // --filters also fetches the real file for assets stored with Git LFS
            const blob = await git(
              ['cat-file', '--filters', `${revision.commitish}:${original}`],
              repository.path,
              'blueprintDiffAsset',
              { encoding: 'buffer' }
            )
            await writeFile(destination, blob.stdout)
          }
        } catch (err) {
          if (original === revision.path) {
            throw err
          }
          // a missing .uexp is normal
        }
      }
    })
  )

  // Settings, compiled code and plugins come from the project on disk
  const config = Path.join(project.directory, 'Config')
  if (await exists(config)) {
    await cp(config, Path.join(stageProject, 'Config'), { recursive: true })
  }
  for (const folder of ['Binaries', 'Plugins']) {
    const source = Path.join(project.directory, folder)
    if (await exists(source)) {
      try {
        await symlink(source, Path.join(stageProject, folder), 'junction')
      } catch {
        // best effort
      }
    }
  }

  // Make sure the commandlet can run python without the editor UI
  const uprojectPath = Path.join(stageProject, project.fileName)
  const uproject = JSON.parse(
    await readFile(Path.join(project.directory, project.fileName), 'utf8')
  )
  const plugins: Array<{ Name: string; Enabled: boolean }> = uproject.Plugins ?? []
  for (const name of ['PythonScriptPlugin', 'EditorScriptingUtilities']) {
    const existing = plugins.find(p => p.Name === name)
    if (existing) {
      existing.Enabled = true
    } else {
      plugins.push({ Name: name, Enabled: true })
    }
  }
  uproject.Plugins = plugins
  await writeFile(uprojectPath, JSON.stringify(uproject, null, 2))

  return uprojectPath
}

export interface IExportedBlueprint {
  readonly text: string
  readonly fromCache: boolean
}

/** Runs the editor once for all items, which share a project and engine */
async function runBatch(
  repository: Repository,
  project: IUnrealProject,
  enginePath: string,
  items: ReadonlyArray<IBatchItem>
): Promise<void> {
  const editor = editorExecutable(enginePath)
  if (!(await exists(editor))) {
    throw new Error(`UnrealEditor-Cmd was not found in ${enginePath}`)
  }

  // Next to the project so that files can be hard linked instead of copied
  const stageDir = Path.join(
    project.directory,
    'Intermediate',
    'BlueprintDiff',
    randomBytes(6).toString('hex')
  )
  try {
    const uproject = await buildStage(repository, project, items, stageDir)

    const resultFile = Path.join(stageDir, 'result.json')
    const jobFile = Path.join(stageDir, 'job.json')
    const scriptFile = Path.join(stageDir, 'export_blueprint.py')
    const outFiles = items.map((_, i) => Path.join(stageDir, 'out', `asset${i}.t3d`))
    await mkdir(Path.join(stageDir, 'out'), { recursive: true })
    await writeFile(
      jobFile,
      JSON.stringify({
        assets: items.map((item, i) => {
          const base = packageNameOf(project, repository, item.revision.path)
          return {
            package: base + item.suffix,
            // the object inside keeps the asset's real name
            object: `${base}${item.suffix}.${base.substring(base.lastIndexOf('/') + 1)}`,
            out: outFiles[i],
          }
        }),
        result: resultFile,
      })
    )
    await writeFile(scriptFile, exportScript)

    const { log } = await run(
      editor,
      [
        uproject,
        '-run=pythonscript',
        `-script=${scriptFile}`,
        '-unattended',
        '-nullrhi',
        '-nosplash',
        '-nosound',
        '-stdout',
        '-FullStdOutLogOutput',
        // no Zen server start-up (about 2.5 s), the plain file cache is enough
        '-DDC=NoZenLocalFallback',
        '-nop4',
        '-NoShaderCompile',
      ],
      { ...process.env, BPDIFF_JOB: jobFile },
      editorTimeoutMs,
      resultFile
    )

    await mkdir(cacheRoot, { recursive: true })
    await writeFile(Path.join(cacheRoot, 'last-unreal-log.txt'), log)

    let results: Array<{ ok?: boolean; error?: string }> = []
    try {
      results = JSON.parse(await readFile(resultFile, 'utf8'))
    } catch {
      // reported below
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      let failure = ''
      if (results.length === 0) {
        failure = 'Unreal Editor did not report a result.'
      } else if (!results[i]?.ok) {
        failure = results[i]?.error ?? 'Unknown error'
      }
      if (failure === '' && !(await exists(outFiles[i]))) {
        failure = 'No output was written.'
      }
      if (failure !== '') {
        item.reject(
          new Error(
            `${failure}\n\nLast lines of the Unreal log:\n${log
              .split(/\r?\n/)
              .slice(-25)
              .join('\n')}`
          )
        )
        continue
      }
      try {
        // Show the asset under its real name again
        const text = (await readFile(outFiles[i], 'utf8')).split(item.suffix).join('')
        await mkdir(Path.dirname(item.cachedFile), { recursive: true })
        await writeFile(item.cachedFile, text)
        item.resolve({ text, fromCache: false })
      } catch (e) {
        item.reject(e instanceof Error ? e : new Error(String(e)))
      }
    }
  } finally {
    await removeStage(stageDir)
  }
}

interface IPendingBatch {
  readonly repository: Repository
  readonly project: IUnrealProject
  readonly enginePath: string
  readonly items: IBatchItem[]
}

/** Requests made within this time of each other share one editor run */
const batchWindowMs = 40
const pendingBatches = new Map<string, IPendingBatch>()
const inFlight = new Map<string, Promise<IExportedBlueprint>>()

function flush(key: string) {
  const batch = pendingBatches.get(key)
  pendingBatches.delete(key)
  if (batch === undefined) {
    return
  }
  runBatch(batch.repository, batch.project, batch.enginePath, batch.items).catch(
    e => {
      // anything not already settled fails with the run
      for (const item of batch.items) {
        item.reject(e instanceof Error ? e : new Error(String(e)))
      }
    }
  )
}

/**
 * Returns the text export of a Blueprint at one revision. The first time a
 * given version is seen Unreal Editor is run in the background (this takes a
 * while), after that the text is read back from the cache. Revisions asked
 * for at about the same time (e.g. both sides of a diff) are exported by a
 * single editor run, which is much faster than one run each.
 */
export async function exportBlueprintText(
  repository: Repository,
  revision: IAssetRevision,
  enginePath: string
): Promise<IExportedBlueprint> {
  const blob = await blobIdOf(repository, revision)
  const cacheKey = createHash('sha1')
    .update(`${blob}|${enginePath}`)
    .digest('hex')
  const cachedFile = Path.join(cacheRoot, 'text', `${cacheKey}.t3d`)

  try {
    return { text: await readFile(cachedFile, 'utf8'), fromCache: true }
  } catch {
    // not exported yet
  }

  const running = inFlight.get(cacheKey)
  if (running !== undefined) {
    return running
  }

  const project = await findProject(repository, revision.path)
  const promise = new Promise<IExportedBlueprint>((resolve, reject) => {
    const key = `${project.directory}|${enginePath}`
    let batch = pendingBatches.get(key)
    if (batch === undefined) {
      batch = { repository, project, enginePath, items: [] }
      pendingBatches.set(key, batch)
      setTimeout(() => flush(key), batchWindowMs)
    }
    batch.items.push({
      revision,
      cachedFile,
      suffix: `__bpdiff${batch.items.length}`,
      resolve,
      reject,
    })
  })
  inFlight.set(cacheKey, promise)
  const done = () => inFlight.delete(cacheKey)
  promise.then(done, done)
  return promise
}

/**
 * Starts exporting revisions in the background so that they are in the cache
 * (or at least being worked on) by the time they are opened. Never rejects.
 */
export function prefetchBlueprintTexts(
  repository: Repository,
  revisions: ReadonlyArray<IAssetRevision>,
  enginePath: string
): Promise<void> {
  return Promise.all(
    revisions.map(r => exportBlueprintText(repository, r, enginePath).catch(() => {}))
  ).then(() => {})
}
