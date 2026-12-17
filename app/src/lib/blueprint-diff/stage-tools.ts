import * as Path from 'path'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  rm,
  rmdir,
  symlink,
  unlink,
} from 'fs/promises'
import { Dirent } from 'fs'

/**
 * Makes `stageDir` look like `realDir`, without copying: sub folders become
 * junctions and files hard links. Only the folders on the way to the asset
 * being read are real folders, so that its own file can be placed in one.
 */
export async function mirrorFolder(
  realDir: string,
  stageDir: string,
  route: ReadonlyArray<string>,
  skipFiles: ReadonlySet<string>
): Promise<void> {
  await mkdir(stageDir, { recursive: true })
  let entries: Dirent[] = []
  try {
    entries = await readdir(realDir, { withFileTypes: true })
  } catch {
    // the folder may only exist in the older version
  }

  for (const entry of entries) {
    const from = Path.join(realDir, entry.name)
    const to = Path.join(stageDir, entry.name)
    if (entry.isDirectory()) {
      if (route.length > 0 && entry.name === route[0]) {
        await mirrorFolder(from, to, route.slice(1), skipFiles)
      } else {
        await symlink(from, to, 'junction')
      }
    } else if (route.length === 0 && !skipFiles.has(entry.name.toLowerCase())) {
      try {
        await link(from, to)
      } catch {
        await copyFile(from, to)
      }
    }
  }

  // The route can lead through folders that no longer exist in the working tree
  if (route.length > 0 && !entries.some(e => e.isDirectory() && e.name === route[0])) {
    await mirrorFolder(Path.join(realDir, route[0]), Path.join(stageDir, route[0]), route.slice(1), skipFiles)
  }
}

/**
 * Like mirrorFolder, but prepares several asset locations at once. `routes`
 * are folder paths (under the mirrored root) that must be real folders;
 * `skipFiles` holds lower case paths (relative to the root, with `/`) of
 * files that must not be linked because they will be written afterwards.
 */
export async function mirrorFolderMulti(
  realDir: string,
  stageDir: string,
  routes: ReadonlyArray<ReadonlyArray<string>>,
  skipFiles: ReadonlySet<string>,
  prefix: string = ''
): Promise<void> {
  await mkdir(stageDir, { recursive: true })
  let entries: Dirent[] = []
  try {
    entries = await readdir(realDir, { withFileTypes: true })
  } catch {
    // the folder may only exist in the older version
  }
  const names = new Set<string>()
  for (const entry of entries) {
    names.add(entry.name)
    const from = Path.join(realDir, entry.name)
    const to = Path.join(stageDir, entry.name)
    if (entry.isDirectory()) {
      const next = routes.filter(r => r.length > 0 && r[0] === entry.name)
      if (next.length > 0) {
        await mirrorFolderMulti(
          from,
          to,
          next.map(r => r.slice(1)),
          skipFiles,
          prefix + entry.name + '/'
        )
      } else {
        await symlink(from, to, 'junction')
      }
    } else if (!skipFiles.has((prefix + entry.name).toLowerCase())) {
      try {
        await link(from, to)
      } catch {
        await copyFile(from, to)
      }
    }
  }
  // Routes can lead through folders that no longer exist in the working tree
  for (const first of new Set(routes.filter(r => r.length > 0).map(r => r[0]))) {
    if (!names.has(first)) {
      await mirrorFolderMulti(
        Path.join(realDir, first),
        Path.join(stageDir, first),
        routes.filter(r => r[0] === first).map(r => r.slice(1)),
        skipFiles,
        prefix + first + '/'
      )
    }
  }
}

/** Removes a staged project without ever following a link into the real project */
export async function removeStage(dir: string): Promise<void> {
  const purge = async (current: string) => {
    let entries: string[] = []
    try {
      entries = await readdir(current)
    } catch {
      return
    }
    for (const name of entries) {
      const full = Path.join(current, name)
      const info = await lstat(full).catch(() => null)
      if (info === null) {
        continue
      }
      if (info.isSymbolicLink()) {
        await rmdir(full).catch(() => unlink(full).catch(() => {}))
      } else if (info.isDirectory()) {
        await purge(full)
      }
    }
  }
  await purge(dir)
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}

