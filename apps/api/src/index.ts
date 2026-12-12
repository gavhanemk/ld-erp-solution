import { createServer } from 'http'
import { Server as SocketIO } from 'socket.io'

import app from './app'
import { logger } from './utils/logger'
import { keepAwake } from './lib/keepAwake'
import { startJobWorkAlerts } from './services/jobWork/alerts.service'
import { apiListenHost } from './lib/pilot'

/**
 * Starts the API as a long-running server: on Render and on a developer's
 * machine (`pnpm dev:api`). The app itself — middleware, routes, error
 * handler — is built in app.ts. On Vercel, api/index.js serves that same app
 * and this file is not used.
 */
const httpServer = createServer(app)

export const io = new SocketIO(httpServer, {
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    methods: ['GET', 'POST'],
    credentials: true,
  },
})

io.on('connection', (socket) => {
  logger.info(`WS connected: ${socket.id}`)
  socket.on('join', (room: string) => socket.join(room))
  socket.on('disconnect', () => logger.info(`WS disconnected: ${socket.id}`))
})

const PORT = process.env.PORT || 5000
httpServer.listen(Number(PORT), apiListenHost(), () => {
  logger.info(`🚀 LD ERP Solution API → http://localhost:${PORT}`)
  logger.info(`📡 Socket.io ready | 🌍 ${process.env.NODE_ENV}`)
  keepAwake()
  // Job work alerts to the store and production managers' bells, once a day each (docs/15 §17).
  startJobWorkAlerts(prisma, logger)
})

export default app
