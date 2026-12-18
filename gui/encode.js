// Keep the embed payload a single string. Numeric array literals make the
// browser parse millions of JavaScript expressions on each cache hit.
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const pairs = []
module.exports = function encode(bytes,start,end) {
  if (typeof bytes.toBase64 === "function") return bytes.slice(start,end).toBase64()
  if (!pairs.length) {
    for (let i=0;i<4096;i++) pairs.push(alphabet[i>>6]+alphabet[i&63])
  }
  let i = start
  const out = []
  while (i+2<end) {
    const n = (bytes[i]<<16) | (bytes[i+1]<<8) | bytes[i+2]
    out.push(pairs[n>>12],pairs[n&4095])
    i += 3
  }
  if (i<end) {
    const last = i+1<end ? bytes[i+1] : 0
    out.push(pairs[(bytes[i]<<4)|(last>>4)],i+1<end ? alphabet[(last&15)<<2]+"=" : "==")
  }
  return out.join("")
}
