import { Plugin } from '@opencode/plugin'
import { Rpc } from '@opencode/plugin/rpc'
import { inspectPdf } from './read.js'

const string = { type: 'string' }
const integer = { type: 'integer' }
const rpc = Rpc.define({
  id: 'pdf-reader',
  methods: {
    inspect: {
      input: {
        type: 'object', additionalProperties: false, required: ['path'],
        properties: { path: string }
      },
      output: {
        type: 'object', required: ['size', 'revision'],
        properties: { size: integer, revision: string }
      }
    }
  },
  events: {}
})

export default Plugin.define({
  id: 'opencode-pdf-reader',
  async setup(ctx) {
    await ctx.rpc.register(rpc, { inspect: input => inspectPdf(ctx.location.directory, input) })
  }
})
