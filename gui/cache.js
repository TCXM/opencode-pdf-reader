// The index is shared across windows. Never overwrite another entry's bytes:
// an in-flight reader must see either its original revision or a cache miss.
module.exports = function createCache(app, store) {
  const index = store.Value("cacheIndex", [])
  const limit = 60 * 1024 * 1024
  let writes = Promise.resolve(true)
  function entries() {
    return index.Get().filter(e => /^pdf-[a-z0-9-]+\.bin$/.test(e.file))
  }
  function enqueue(fn) {
    writes = writes.then(fn).catch(() => false)
    return writes
  }
  async function remove(entry) {
    await app.DeleteDataFileAsync(entry.file)
    index.Set(entries().filter(e => e.file !== entry.file))
    return true
  }
  async function read(key) {
    try {
      const entry = entries().find(e => e.key === key)
      if (!entry) return
      const bytes = await app.ReadDataBytesAsync(entry.file)
      if (!bytes || bytes.length !== entry.size) {
        await enqueue(() => remove(entry))
        return
      }
      const list = entries()
      if (list.some(e => e.file === entry.file))
        index.Set([entry,...list.filter(e => e.file !== entry.file)])
      return {bytes, revision:entry.revision}
    } catch { return }
  }
  function save(key, revision, bytes) {
    return enqueue(async () => {
      const list = entries()
      const old = list.find(e => e.key === key)
      if (old) await remove(old)
      const rest = list.filter(e => e.key !== key)
      let size = rest.reduce((n,e) => n+e.size,bytes.length)
      while (size > limit && rest.length) {
        const victim = rest.pop()
        size -= victim.size
        await remove(victim)
      }
      if (size > limit) return false
      const file = "pdf-"+Date.now()+"-"+Math.floor(Math.random()*1e12)+".bin"
      const result = await app.WriteDataFileAsync(file,bytes)
      if (!result.ok) return false
      const current = entries()
      if (current.some(e => e.key === key)) {
        await app.DeleteDataFileAsync(file)
        return false
      }
      index.Set([{key,file,revision,size:bytes.length},...current])
      return true
    })
  }
  function clear() {
    return enqueue(async () => {
      for (const entry of entries()) await remove(entry)
      return true
    })
  }
  return {read,save,clear}
}
