import winston from 'winston'
import path from 'path'

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.printf(({ level, message, timestamp, stack }) => {
    return `${timestamp} [${level.toUpperCase()}] ${message}${stack ? '\n' + stack : ''}`
  })
)

/*
 * Log files under ./logs only where there is a disk to keep them: on Render
 * and on a developer's machine. On Vercel the filesystem is read-only, and
 * creating the folder would crash the function before it answered anything;
 * there, whatever the console prints is kept in the project's Runtime Logs.
 * Vercel sets VERCEL=1 on every deployment.
 */
const fileTransports = process.env.VERCEL
  ? []
  : [
      new winston.transports.File({
        filename: path.join(process.cwd(), 'logs', 'error.log'),
        level: 'error',
      }),
      new winston.transports.File({
        filename: path.join(process.cwd(), 'logs', 'combined.log'),
      }),
    ]

export const logger = winston.createLogger({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  format: logFormat,
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        logFormat
      ),
    }),
    ...fileTransports,
  ],
})
