import { createServer } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import { noop } from '../src/noop.js'

/** A server that accepts connections and does what `onConnect` says, by default nothing at all. */
export const server = async (onConnect: (socket: Socket) => void = noop) => {
  const sockets: Socket[] = []

  const listener = createServer((socket) => {
    sockets.push(socket)
    socket.on('error', noop)
    // Read and discard, so a close from the client is noticed.
    socket.resume()
    onConnect(socket)
  })

  await new Promise<void>((resolve) => {
    listener.listen(0, '127.0.0.1', resolve)
  })

  return {
    sockets,
    url: `postgres://user:secret@127.0.0.1:${(listener.address() as AddressInfo).port}/none`,
    async close() {
      for (const socket of sockets) {
        socket.destroy()
      }

      await new Promise((resolve) => {
        listener.close(resolve)
      })
    },
  }
}

const message = (type: string, body: Buffer) => {
  const length = Buffer.alloc(4)

  length.writeInt32BE(body.length + 4)

  return Buffer.concat([Buffer.from(type), length, body])
}

const READY = message('Z', Buffer.from('I'))
const LISTENING = message('C', Buffer.from('LISTEN\0'))

export const notification = (channel: string, payload = '') =>
  message('A', Buffer.concat([Buffer.alloc(4), Buffer.from(`${channel}\0${payload}\0`)]))

/** Speaks just enough of the Postgres protocol to accept a login and a LISTEN. */
export const postgres =
  (statements: string[], logins: string[][] = []) =>
  (socket: Socket) => {
    let started = false

    socket.on('data', (chunk) => {
      if (!started) {
        started = true
        // Its length and the protocol version, then names and values.
        logins.push(chunk.toString('utf-8', 8).split('\0'))
        socket.write(Buffer.concat([message('R', Buffer.alloc(4)), READY]))
      } else if (chunk.toString('latin1', 0, 1) === 'Q') {
        statements.push(chunk.toString('utf-8', 5, chunk.length - 1))
        socket.write(Buffer.concat([LISTENING, READY]))
      }
    })
  }
