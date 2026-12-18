import fs from 'node:fs';
import path from 'node:path';
import winston from 'winston';
import { NODE_ENVS, LOG_LEVELS, LOG_COLORS, LOG_FILES } from '../constants/index.js';

const { combine, timestamp, printf, colorize, errors } = winston.format;

winston.addColors(LOG_COLORS);

const LEVEL_COLUMN_WIDTH = 10;

export const formatLine = (info) => {
  const { timestamp: time, level, message, stack, ...meta } = info;
  const rawLevel = info[Symbol.for('level')] ?? level;
  const padding = ' '.repeat(Math.max(1, LEVEL_COLUMN_WIDTH - rawLevel.length - 2));
  const extra = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
  const trace = stack ? `\n${stack}` : '';
  return `${time} [${level}]${padding}${message}${extra}${trace}`;
};

const baseFormat = [errors({ stack: true }), timestamp({ format: 'YYYY-MM-DD HH:mm:ss' })];
const fileFormat = combine(...baseFormat, printf(formatLine));
const consoleFormat = (useColors) =>
  useColors ? combine(...baseFormat, colorize(), printf(formatLine)) : fileFormat;

export const resolveLevel = (nodeEnv) =>
  nodeEnv === NODE_ENVS.PRODUCTION ? 'info' : 'debug';

export const resolveConsole = (nodeEnv, override) => {
  if (nodeEnv === NODE_ENVS.TEST) return false;
  return override ?? nodeEnv === NODE_ENVS.DEVELOPMENT;
};

const buildTransports = (nodeEnv, useConsole) => {
  const isTest = nodeEnv === NODE_ENVS.TEST;

  const transports = [
    new winston.transports.Console({
      format: consoleFormat(nodeEnv === NODE_ENVS.DEVELOPMENT),
      silent: !useConsole,
    }),
  ];

  if (isTest) return transports;

  fs.mkdirSync(LOG_FILES.DIR, { recursive: true });

  transports.push(
    new winston.transports.File({
      filename: path.join(LOG_FILES.DIR, LOG_FILES.ERROR_FILE),
      level: 'error',
      format: fileFormat,
      maxsize: LOG_FILES.ERROR_MAX_SIZE_BYTES,
      maxFiles: LOG_FILES.ERROR_MAX_FILES,
      tailable: true,
    }),
    new winston.transports.File({
      filename: path.join(LOG_FILES.DIR, LOG_FILES.COMBINED_FILE),
      format: fileFormat,
      maxsize: LOG_FILES.COMBINED_MAX_SIZE_BYTES,
      maxFiles: LOG_FILES.COMBINED_MAX_FILES,
      tailable: true,
    })
  );

  return transports;
};

const logger = winston.createLogger({
  levels: LOG_LEVELS,
  level: 'debug',
  transports: [new winston.transports.Console({ format: consoleFormat(true) })],
  exitOnError: false,
});

let configuredKey = null;

export const configureLogger = (nodeEnv, { level, console: consoleOverride } = {}) => {
  const useConsole = resolveConsole(nodeEnv, consoleOverride);
  const key = `${nodeEnv}:${useConsole}`;
  logger.level = level ?? resolveLevel(nodeEnv);
  if (configuredKey === key) return logger;
  configuredKey = key;
  logger.clear();
  buildTransports(nodeEnv, useConsole).forEach((transport) => logger.add(transport));
  return logger;
};

const FLUSH_DELAY_MS = 500;
let exiting = false;

export const flushAndExit = (code = 1) => {
  if (exiting) return;
  exiting = true;
  setTimeout(() => process.exit(code), FLUSH_DELAY_MS);
};

export default logger;
