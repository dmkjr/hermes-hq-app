import fs from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, open, readdir, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { BackupReader, BackupWriter, check, HostBackupError } from './backupArchive'
import {
  directories,
  distinctRoots,
  type HostLocations,
  localPath,
  openRegular,
  readFiles,
  statIfPresent,
  writeFiles,
} from './backupFiles'
import {
  type HostBackupSchema,
  integrity,
  readHeader,
  readTables,
  sourceHeader,
  writeTables,
} from './backupStore'

export { HostBackupError } from './backupArchive'
export type { HostBackupSchema } from './backupStore'

export type HostBackupOptions = HostLocations & {
  /** Absolute file selected by the main process. An export never overwrites.
   * The output volume must support exclusive publication via a hard link. */
  file: string
  /** 12–4,096 characters. Whitespace is significant, including at either end. */
  password: string
  schema?: HostBackupSchema
  /** Export selection, resolved by the main process before the file dialog opens. */
  single?: { id: string; order: number }
  allowed?(): boolean
}

export type HostBackupInfo = {
  storeVersion: number
  createdAt: number
  bots: number
  chats: number
  messages: number
  schedules: number
  files: number
  /** Combined file sizes, excluding the database. */
  bytes: number
  /** Excluded private names, counting an excluded directory once. */
  skipped: number
  /** Bots using a custom folder. These get an empty managed folder on restore. */
  externalFolders: number
}

// Do not propagate OS paths, SQLite details, filenames or JSON excerpts to IPC or logs.
async function guarded(work: () => Promise<HostBackupInfo>) {
  try {
    return await work()
  } catch (error) {
    if (error instanceof HostBackupError) throw error
    throw new HostBackupError((error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'EXISTS' : 'STORAGE')
  }
}

const discard = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 3 })

async function writeArchive(path: string, options: HostBackupOptions, copy: DatabaseSync) {
  const { dir, folders, password, schema = {} } = options
  const { header, managed } = sourceHeader(copy, folders, schema, options.single)
  const handle = await open(path, 'wx', 0o600)
  try {
    const writer = await BackupWriter.start(handle, password)
    try {
      await writer.json(header)
      const files = await writeFiles(
        writer,
        { dir: localPath(dir), folders: localPath(folders) },
        header.ids,
        managed,
        !!options.single,
      )
      const rows = await writeTables(copy, writer, {
        dir,
        folders,
        header,
        schema,
        attachments: files.attachments,
        single: options.single,
      })
      await writer.finish()
      return {
        ...rows,
        ...files.summary(),
        createdAt: header.createdAt,
        storeVersion: header.storeVersion,
        externalFolders: header.externalFolders,
      }
    } finally {
      writer.clear()
    }
  } finally {
    await handle.close()
  }
}

async function snapshot(dir: string, path: string, options: HostBackupOptions & { db: DatabaseSync }) {
  // The only plaintext scratch file stays under HQ's private host directory.
  const scratch = await mkdtemp(join(dir, '.backup-'))
  try {
    const database = join(scratch, 'snapshot.db')
    await (await open(database, 'wx', 0o600)).close()
    await backup(options.db, database, { rate: 128 })
    const copy = new DatabaseSync(database, { readOnly: true })
    try {
      copy.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY')
      integrity(copy)
      return await writeArchive(path, options, copy)
    } finally {
      copy.close()
    }
  } finally {
    await discard(scratch)
  }
}

/** Hold the live store open for this call. Only the private SQLite copy is scanned. */
export function createHostBackup(options: HostBackupOptions & { db: DatabaseSync }): Promise<HostBackupInfo> {
  return guarded(async () => {
    distinctRoots(options)
    const dir = localPath(options.dir)
    const file = localPath(options.file)
    await directories(dir)
    await directories(dirname(file))
    check(!(await statIfPresent(file)), 'EXISTS')
    const location = options.db.location()
    check(location && localPath(location) === join(dir, 'host.db'), 'UNSAFE_PATH')
    const source = await lstat(join(dir, 'host.db'))
    check(source.isFile() && source.nlink === 1, 'UNSAFE_PATH')

    const output = await mkdtemp(join(dirname(file), '.hq-backup-'))
    try {
      const encrypted = join(output, 'archive')
      const info = await snapshot(dir, encrypted, options)
      // Atomic and exclusive, including when another save wins the race.
      check(options.allowed?.() !== false, 'CANCELLED')
      await link(encrypted, file)
      return info
    } finally {
      await discard(output)
    }
  })
}

type Stage = { root: string; parent: string; data: string; original: string; identity: fs.BigIntStats }

function verifyStage({ parent, identity }: Stage) {
  const current = fs.lstatSync(parent, { bigint: true })
  check(
    current.isDirectory() &&
      current.dev === identity.dev &&
      current.ino === identity.ino &&
      fs.realpathSync.native(parent).normalize('NFC') === parent.normalize('NFC'),
    'UNSAFE_PATH',
  )
}

async function fresh(root: string) {
  const stat = await statIfPresent(root)
  check(!stat || (stat.isDirectory() && !(await readdir(root)).length), 'EXISTS')
}

async function stageAt(root: string, parents: string[], stages: Stage[]) {
  await directories(dirname(root), parents)
  await fresh(root)
  const parent = await mkdtemp(join(dirname(root), '.hq-restore-'))
  const stage = {
    root,
    parent,
    data: join(parent, 'data'),
    original: join(parent, 'original'),
    identity: await lstat(parent, { bigint: true }),
  }
  stages.push(stage)
  verifyStage(stage)
  await mkdir(stage.data, { mode: 0o700 })
  return stage.data
}

// One rename per destination, on its own volume. Publish host.db last. No
// event-loop turn between the last checks, the renames and any necessary undo.
function publish(stages: Stage[]) {
  const undo: (() => void)[] = []
  try {
    for (const stage of stages) {
      verifyStage(stage)
      const { root, data, original } = stage
      check(fs.lstatSync(data).isDirectory(), 'UNSAFE_PATH')
      const before = fs.lstatSync(root, { throwIfNoEntry: false })
      if (before) {
        check(before.isDirectory() && !fs.readdirSync(root).length, 'EXISTS')
        fs.renameSync(root, original)
        undo.push(() => fs.renameSync(original, root))
        check(!fs.readdirSync(original).length, 'EXISTS')
      }
      fs.renameSync(data, root)
      undo.push(() => fs.renameSync(root, data))
    }
  } catch (error) {
    let failed = false
    for (const step of undo.reverse()) {
      try {
        step()
      } catch {
        failed = true
      }
    }
    // Keep the private stages for manual recovery if even a reverse rename failed.
    if (failed) throw new HostBackupError('ROLLBACK')
    throw error
  }
}

export type HostRestoreOptions = HostBackupOptions & {
  /** Create and close an empty local HostStore and HostJobs in this private
   * directory. Never start the host or its timers. No SQL is read from the backup. */
  initialize(stageDir: string): void | Promise<void>
}

/** Caller must exclude launch, store opens and writes for the entire operation.
 * Both destinations must be absent or empty, including any key or phone files. */
export function restoreHostBackup(options: HostRestoreOptions): Promise<HostBackupInfo> {
  return guarded(async () => {
    distinctRoots(options)
    const { password, schema = {} } = options
    const dir = localPath(options.dir)
    const folders = localPath(options.folders)
    const file = localPath(options.file)
    await directories(dirname(file))
    const handle = await openRegular(file, await lstat(file, { bigint: true }), false)
    const parents: string[] = []
    const stages: Stage[] = []
    let keep = false
    try {
      const reader = await BackupReader.start(handle, password)
      try {
        const header = await readHeader(reader, schema)
        const botStage = await stageAt(folders, parents, stages)
        const hostStage = await stageAt(dir, parents, stages)
        await options.initialize(hostStage)
        const path = join(hostStage, 'host.db')
        const info = await lstat(path)
        check(info.isFile() && info.nlink === 1 && (await readdir(hostStage)).length === 1, 'SCHEMA')
        await chmod(path, 0o600)
        const files = await readFiles(reader, { dir: hostStage, folders: botStage }, header.ids)
        const db = new DatabaseSync(path)
        let rows
        try {
          db.exec(
            'PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; BEGIN IMMEDIATE',
          )
          rows = await readTables(db, reader, {
            dir: options.dir,
            folders: options.folders,
            header,
            schema,
            attachments: files.attachments,
          })
          await reader.finish()
          integrity(db)
          db.exec('COMMIT')
        } finally {
          db.close() // Rolls back any unfinished transaction.
        }
        await directories(dirname(dir))
        await directories(dirname(folders))
        check(options.allowed?.() !== false, 'CANCELLED')
        publish(stages)
        return {
          ...rows,
          ...files.summary(),
          createdAt: header.createdAt,
          storeVersion: header.storeVersion,
          externalFolders: header.externalFolders,
        }
      } finally {
        reader.clear()
      }
    } catch (error) {
      keep = error instanceof HostBackupError && error.code === 'ROLLBACK'
      throw error
    } finally {
      try {
        await handle.close()
      } finally {
        if (!keep) {
          await Promise.all(
            stages.map(async (stage) => {
              verifyStage(stage)
              await discard(stage.parent)
            }),
          )
          // On failure remove only empty ancestor directories this call made.
          for (const parent of parents.reverse()) await rmdir(parent).catch(() => {})
        }
      }
    }
  })
}
