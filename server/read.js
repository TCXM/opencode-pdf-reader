import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'

const maxSize = 32 * 1024 * 1024

export async function inspectPdf(directory, { path }) {
  if (!directory || isAbsolute(path) || path.includes('\\') || path.split('/').includes('..'))
    throw new Error('Invalid PDF request')
  const root = await realpath(directory)
  const file = await realpath(resolve(directory, path))
  const name = relative(root, file)
  if (isAbsolute(name) || name.startsWith('..' + sep) || extname(file).toLowerCase() !== '.pdf')
    throw new Error('Only workspace PDFs are allowed')
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat({ bigint: true })
    const size = Number(stat.size)
    if (!stat.isFile() || size > maxSize || !size) throw new Error('Invalid or oversized PDF')
    const bytes = Buffer.alloc(Math.min(1024, size))
    await handle.read(bytes, 0, bytes.length, 0)
    if (!bytes.includes('%PDF-')) throw new Error('Invalid PDF')
    return { size, revision: `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${size}` }
  } finally {
    await handle.close()
  }
}
